/**
 * Local browser mask editor for `art mask-ui <image>`.
 *
 * Serves a self-contained, loopback-only HTML/Canvas editor on 127.0.0.1 so
 * the owner can paint or adjust a mask (brush, erase, box, lasso, undo/redo,
 * brush size, edge expand, multi-region instructions) and submit a lossless
 * binary PNG mask plus an edit request JSON for `art edit --request <json>`.
 */

import { existsSync, readFileSync } from "fs";
import { basename, dirname, extname, join, resolve } from "path";
import { Command } from "commander";
import sharp from "sharp";
import { sameFilePath, writeFileAtomically } from "./files";
import { log } from "./log";
import {
  countWhitePixels,
  decodeBase64Png,
  decodeMaskPngToBinary,
  dilateBinaryMask,
  encodeBinaryMaskPng,
  encodeOverlayRgbaPng,
  unionBinaryMasks,
} from "./mask-codec";

export interface MaskUiRegionEntry {
  mask: string;
  prompt: string;
}

/** Contract shared with `art edit --request <json>`. */
export interface MaskUiRequestFile {
  image: string;
  mask: string;
  prompt: string;
  regions?: MaskUiRegionEntry[];
}

export interface MaskUiServerOptions {
  imagePath: string;
  initialMaskPath?: string;
  initialPrompt?: string;
  outMaskPath?: string;
  outRequestPath?: string;
  port?: number;
}

export interface MaskUiSubmittedResult {
  status: "submitted";
  image: string;
  mask: string;
  request: string;
  prompt: string;
  regions?: MaskUiRegionEntry[];
  width: number;
  height: number;
  maskedPixels: number;
}

export interface MaskUiCancelledResult {
  status: "cancelled";
}

export type MaskUiResult = MaskUiSubmittedResult | MaskUiCancelledResult;

export interface MaskUiServerHandle {
  url: string;
  port: number;
  token: string;
  imageWidth: number;
  imageHeight: number;
  outMaskPath: string;
  outRequestPath: string;
  waitForResult: () => Promise<MaskUiResult>;
  stop: () => void;
}

interface SubmitRegionPayload {
  prompt?: unknown;
  maskPngBase64?: unknown;
  expandPx?: unknown;
}

interface SubmitPayload {
  regions?: unknown;
  overallPrompt?: unknown;
}

const MAX_REGIONS = 20;
const MAX_EXPAND_PX = 64;
const MAX_BODY_BYTES = 50 * 1024 * 1024; // 50 MB guard for multi-region 4K/8K masks

const WEB_NATIVE_FORMATS: Record<string, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

/** Compute default mask and request paths next to the base image. */
export function defaultOutputPaths(imagePath: string): {
  maskPath: string;
  requestPath: string;
} {
  const abs = resolve(imagePath);
  const dir = dirname(abs);
  const stem = basename(abs, extname(abs));
  return {
    maskPath: join(dir, `${stem}.mask.png`),
    requestPath: join(dir, `${stem}.edit-request.json`),
  };
}

/** Compute per-region mask path derived from the primary mask path. */
export function regionMaskPath(baseMaskPath: string, index1Based: number): string {
  const abs = resolve(baseMaskPath);
  const dir = dirname(abs);
  const ext = extname(abs) || ".png";
  const stem = basename(abs, ext);
  return join(dir, `${stem}-region-${index1Based}${ext}`);
}

function pathConflict(paths: string[]): string | undefined {
  for (const [index, path] of paths.entries()) {
    const other = paths.slice(0, index).find((prior) => sameFilePath(prior, path));
    if (other) return `Image, mask and request paths must be distinct: ${other} and ${path}.`;
  }
}

function isWsl(): boolean {
  if (process.platform !== "linux") return false;
  try {
    return readFileSync("/proc/version", "utf8").toLowerCase().includes("microsoft");
  } catch {
    return false;
  }
}

/** Open a local URL in the user's default browser without blocking. */
export function openInBrowser(url: string): boolean {
  try {
    let cmd: string[] | null = null;
    if (process.platform === "win32") {
      cmd = ["cmd", "/c", "start", "", url];
    } else if (process.platform === "darwin") {
      cmd = ["open", url];
    } else if (isWsl()) {
      cmd = Bun.which("wslview") ? ["wslview", url] : ["cmd.exe", "/c", "start", "", url];
    } else {
      const opener =
        Bun.which("xdg-open") ?? Bun.which("sensible-browser") ?? Bun.which("x-www-browser");
      if (opener) cmd = [opener, url];
    }
    if (!cmd) return false;
    const proc = Bun.spawn(cmd, {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    proc.unref();
    return true;
  } catch {
    return false;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function isAllowedOrigin(req: Request, port: number): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

function requireAuthorizedPost(req: Request, token: string, port: number): Response | null {
  if (!isAllowedOrigin(req, port)) {
    return jsonResponse({ error: "Cross-origin requests are not allowed." }, 403);
  }
  if (req.headers.get("x-mask-ui-token") !== token) {
    return jsonResponse({ error: "Invalid or missing session token." }, 403);
  }
  return null;
}

/**
 * Start the loopback-only mask editor server.
 * Validates the input image (and optional initial mask) before binding a port.
 */
export async function startMaskUiServer(opts: MaskUiServerOptions): Promise<MaskUiServerHandle> {
  const imagePath = resolve(opts.imagePath);
  if (!existsSync(imagePath)) {
    throw new Error(`Image file not found: ${imagePath}`);
  }

  const imageBytes = readFileSync(imagePath);
  const meta = await sharp(imageBytes).metadata();
  const { width: imageWidth, height: imageHeight } = meta.autoOrient;
  if (!imageWidth || !imageHeight) {
    throw new Error(`Could not read image dimensions from: ${imagePath}`);
  }
  // The preview and every mask share the upright coordinate system used by art edit.
  let serveImageBytes: Buffer = imageBytes;
  let serveImageMime = WEB_NATIVE_FORMATS[meta.format ?? ""] ?? "";
  if (!serveImageMime || (meta.orientation ?? 1) > 1) {
    serveImageBytes = await sharp(imageBytes).autoOrient().png().toBuffer();
    serveImageMime = "image/png";
  }

  // Read any pre-loaded mask into memory before binding so overwriting the
  // same path on submit is always safe.
  let initialMaskOverlayPng: Buffer | null = null;
  let initialMaskName: string | null = null;
  if (opts.initialMaskPath) {
    const absMask = resolve(opts.initialMaskPath);
    if (!existsSync(absMask)) {
      throw new Error(`Mask file not found: ${absMask}`);
    }
    const rawMaskBuf = readFileSync(absMask);
    const binary = await decodeMaskPngToBinary(rawMaskBuf, imageWidth, imageHeight);
    initialMaskOverlayPng = await encodeOverlayRgbaPng(binary, imageWidth, imageHeight);
    initialMaskName = basename(absMask);
  }

  const defaults = defaultOutputPaths(imagePath);
  const outMaskPath = resolve(opts.outMaskPath ?? defaults.maskPath);
  const outRequestPath = resolve(opts.outRequestPath ?? defaults.requestPath);
  const paths = [imagePath, outMaskPath, outRequestPath];
  const conflict = pathConflict(paths);
  if (conflict) throw new Error(conflict);
  const initialPrompt = (opts.initialPrompt ?? "").trim();

  const uiDir = import.meta.dir;
  const htmlTemplate = readFileSync(join(uiDir, "mask-ui-page.html"), "utf8");
  const cssAsset = readFileSync(join(uiDir, "mask-ui-style.css"), "utf8");
  const jsAsset = readFileSync(join(uiDir, "mask-ui-client.js"), "utf8");

  const token = crypto.randomUUID();
  const htmlAsset = htmlTemplate.replace("__MASK_UI_TOKEN__", token);

  let finalized = false;
  let resolveResult!: (value: MaskUiResult) => void;
  const resultPromise = new Promise<MaskUiResult>((res) => {
    resolveResult = res;
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: opts.port ?? 0,
    maxRequestBodySize: MAX_BODY_BYTES,
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;

      if (req.method === "GET" && (path === "/" || path === "/index.html")) {
        return new Response(htmlAsset, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy":
              "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self';",
          },
        });
      }

      if (req.method === "GET" && path === "/style.css") {
        return new Response(cssAsset, {
          status: 200,
          headers: {
            "Content-Type": "text/css; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }

      if (req.method === "GET" && path === "/app.js") {
        return new Response(jsAsset, {
          status: 200,
          headers: {
            "Content-Type": "application/javascript; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }

      if (req.method === "GET" && path === "/api/meta") {
        return jsonResponse({
          imageName: basename(imagePath),
          imagePath,
          width: imageWidth,
          height: imageHeight,
          format: meta.format ?? "unknown",
          hasAlpha: Boolean(meta.hasAlpha),
          exceeds2k: Math.max(imageWidth, imageHeight) > 2048,
          hasInitialMask: initialMaskOverlayPng !== null,
          initialMaskName,
          initialPrompt,
          outMaskName: basename(outMaskPath),
          outRequestName: basename(outRequestPath),
        });
      }

      if (req.method === "GET" && path === "/api/image") {
        return new Response(serveImageBytes, {
          status: 200,
          headers: {
            "Content-Type": serveImageMime,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }

      if (req.method === "GET" && path === "/api/initial-mask") {
        if (!initialMaskOverlayPng) {
          return jsonResponse({ error: "No initial mask loaded." }, 404);
        }
        return new Response(initialMaskOverlayPng, {
          status: 200,
          headers: {
            "Content-Type": "image/png",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }

      if (req.method === "POST" && path === "/api/cancel") {
        const denied = requireAuthorizedPost(req, token, server.port);
        if (denied) return denied;
        if (finalized) {
          return jsonResponse({ error: "Session already completed." }, 409);
        }
        finalized = true;
        resolveResult({ status: "cancelled" });
        return jsonResponse({ ok: true, status: "cancelled" });
      }

      if (req.method === "POST" && path === "/api/submit") {
        const denied = requireAuthorizedPost(req, token, server.port);
        if (denied) return denied;
        if (finalized) {
          return jsonResponse({ error: "Session already completed." }, 409);
        }

        let payload: SubmitPayload;
        try {
          payload = (await req.json()) as SubmitPayload;
        } catch {
          return jsonResponse({ error: "Request body must be valid JSON." }, 400);
        }

        if (!Array.isArray(payload.regions) || payload.regions.length === 0) {
          return jsonResponse({ error: "At least one masked region is required." }, 400);
        }
        if (payload.regions.length > MAX_REGIONS) {
          return jsonResponse({ error: `At most ${MAX_REGIONS} regions are supported.` }, 400);
        }

        const prepared: Array<{ prompt: string; binary: Uint8Array; whitePixels: number }> = [];
        for (let i = 0; i < payload.regions.length; i++) {
          const raw = payload.regions[i] as SubmitRegionPayload;
          const label = `Region ${i + 1}`;
          const prompt = typeof raw?.prompt === "string" ? raw.prompt.trim() : "";
          if (!prompt) {
            return jsonResponse(
              { error: `${label} is missing edit instructions. Describe what to change.` },
              400
            );
          }
          if (typeof raw?.maskPngBase64 !== "string" || !raw.maskPngBase64.trim()) {
            return jsonResponse({ error: `${label} is missing mask image data.` }, 400);
          }

          const expandRaw =
            typeof raw.expandPx === "number" && Number.isFinite(raw.expandPx) ? raw.expandPx : 0;
          const expandPx = Math.max(0, Math.min(MAX_EXPAND_PX, Math.round(expandRaw)));

          let binary: Uint8Array;
          try {
            const pngBuf = decodeBase64Png(raw.maskPngBase64);
            binary = await decodeMaskPngToBinary(pngBuf, imageWidth, imageHeight);
          } catch (e) {
            return jsonResponse({ error: `${label}: ${(e as Error).message}` }, 400);
          }

          if (expandPx > 0) {
            binary = dilateBinaryMask(binary, imageWidth, imageHeight, expandPx);
          }

          const whitePixels = countWhitePixels(binary);
          if (whitePixels === 0) {
            return jsonResponse(
              { error: `${label} has no painted pixels. Paint a mask before submitting.` },
              400
            );
          }
          prepared.push({ prompt, binary, whitePixels });
        }

        // All regions validated; encode PNGs before writing anything to disk.
        const overallPrompt =
          typeof payload.overallPrompt === "string" ? payload.overallPrompt.trim() : "";

        let primaryMaskBuffer: Buffer;
        let combinedWhitePixels: number;
        let topPrompt: string;
        let regionOutputs: Array<{ path: string; prompt: string; buffer: Buffer }> = [];

        if (prepared.length === 1) {
          primaryMaskBuffer = await encodeBinaryMaskPng(
            prepared[0].binary,
            imageWidth,
            imageHeight
          );
          combinedWhitePixels = prepared[0].whitePixels;
          topPrompt = overallPrompt
            ? `${overallPrompt}\n${prepared[0].prompt}`
            : prepared[0].prompt;
        } else {
          const union = unionBinaryMasks(prepared.map((r) => r.binary));
          primaryMaskBuffer = await encodeBinaryMaskPng(union, imageWidth, imageHeight);
          combinedWhitePixels = countWhitePixels(union);
          regionOutputs = await Promise.all(
            prepared.map(async (r, i) => ({
              path: regionMaskPath(outMaskPath, i + 1),
              prompt: r.prompt,
              buffer: await encodeBinaryMaskPng(r.binary, imageWidth, imageHeight),
            }))
          );
          const summary = prepared.map((r, i) => `Region ${i + 1}: ${r.prompt}`).join("\n");
          topPrompt = overallPrompt ? `${overallPrompt}\n${summary}` : summary;
        }

        const requestJson: MaskUiRequestFile = {
          image: imagePath,
          mask: outMaskPath,
          prompt: topPrompt,
          ...(regionOutputs.length > 0
            ? {
                regions: regionOutputs.map((r) => ({
                  mask: r.path,
                  prompt: r.prompt,
                })),
              }
            : {}),
        };

        const conflict = pathConflict([...paths, ...regionOutputs.map((r) => r.path)]);
        if (conflict) return jsonResponse({ error: conflict }, 400);
        writeFileAtomically(outMaskPath, primaryMaskBuffer);
        for (const r of regionOutputs) {
          writeFileAtomically(r.path, r.buffer);
        }
        writeFileAtomically(outRequestPath, JSON.stringify(requestJson, null, 2) + "\n");

        finalized = true;
        const result: MaskUiSubmittedResult = {
          status: "submitted",
          image: imagePath,
          mask: outMaskPath,
          request: outRequestPath,
          prompt: topPrompt,
          ...(requestJson.regions ? { regions: requestJson.regions } : {}),
          width: imageWidth,
          height: imageHeight,
          maskedPixels: combinedWhitePixels,
        };
        resolveResult(result);
        return jsonResponse({ ok: true, ...result });
      }

      return jsonResponse({ error: "Not found." }, 404);
    },
  });

  const url = `http://127.0.0.1:${server.port}/`;

  return {
    url,
    port: server.port,
    token,
    imageWidth,
    imageHeight,
    outMaskPath,
    outRequestPath,
    waitForResult: () => resultPromise,
    stop: () => {
      server.stop(true);
    },
  };
}

interface MaskUiCliOpts {
  mask?: string;
  prompt?: string;
  outMask?: string;
  outRequest?: string;
  port?: string;
  open?: boolean;
  json?: boolean;
  timeout?: string;
}

export function registerMaskUi(program: Command): void {
  program
    .command("mask-ui")
    .description("Open a local browser UI to paint or adjust a mask and save an edit request")
    .argument("<image>", "Source image file path")
    .option("--mask <path>", "Existing mask PNG to load as an editable overlay")
    .option("--prompt <text>", "Initial edit instruction to prefill")
    .option("--out-mask <path>", "Output mask PNG path (default: <image-stem>.mask.png)")
    .option(
      "--out-request <path>",
      "Output request JSON path (default: <image-stem>.edit-request.json)"
    )
    .option("--port <number>", "Local port on 127.0.0.1 (default: 0 for random free port)", "0")
    .option("--no-open", "Do not launch the browser automatically")
    .option("--json", "Print the saved paths as JSON on stdout")
    .option("--timeout <seconds>", "Abort if not submitted within N seconds (0 = wait)", "0")
    .action(async (image: string, opts: MaskUiCliOpts) => {
      // Keep stdout clean for the final paths / JSON output.
      log.toStderr();

      const port = parseInt(opts.port ?? "0", 10);
      if (Number.isNaN(port) || port < 0 || port > 65535) {
        log.error(`Invalid --port value: ${opts.port}. Must be an integer from 0 to 65535.`);
        process.exit(1);
      }

      const timeoutSec = Number(opts.timeout ?? "0");
      if (Number.isNaN(timeoutSec) || timeoutSec < 0) {
        log.error(`Invalid --timeout value: ${opts.timeout}. Must be a non-negative number.`);
        process.exit(1);
      }

      let handle: MaskUiServerHandle;
      try {
        handle = await startMaskUiServer({
          imagePath: image,
          initialMaskPath: opts.mask,
          initialPrompt: opts.prompt,
          outMaskPath: opts.outMask,
          outRequestPath: opts.outRequest,
          port,
        });
      } catch (e) {
        log.error((e as Error).message);
        process.exit(1);
      }

      log.info(`Mask UI listening at ${handle.url}`);
      log.dim(
        `Image: ${resolve(image)} (${handle.imageWidth}x${handle.imageHeight})` +
          (opts.mask ? ` | Pre-loaded mask: ${resolve(opts.mask)}` : "")
      );

      if (opts.open !== false) {
        const opened = openInBrowser(handle.url);
        if (!opened) {
          log.warn(`Could not open browser automatically. Open ${handle.url} manually.`);
        }
      } else {
        log.dim("Browser auto-open disabled (--no-open). Waiting for submit...");
      }

      const cleanupAndExit = (code: number, msg: string): never => {
        log.warn(msg);
        handle.stop();
        process.exit(code);
      };

      const onSigInt = () => cleanupAndExit(130, "Interrupted (SIGINT). No files were written.");
      const onSigTerm = () => cleanupAndExit(143, "Terminated (SIGTERM). No files were written.");
      process.on("SIGINT", onSigInt);
      process.on("SIGTERM", onSigTerm);

      let timer: ReturnType<typeof setTimeout> | undefined;
      const waitPromise = handle.waitForResult();
      const raced =
        timeoutSec > 0
          ? Promise.race([
              waitPromise,
              new Promise<null>((res) => {
                timer = setTimeout(() => res(null), timeoutSec * 1000);
              }),
            ])
          : waitPromise;

      const result = await raced;
      if (timer) clearTimeout(timer);
      process.off("SIGINT", onSigInt);
      process.off("SIGTERM", onSigTerm);

      if (result === null) {
        handle.stop();
        log.error(`Timed out after ${timeoutSec}s waiting for mask submission.`);
        process.exit(1);
      }

      // Give the browser response a moment to flush cleanly before closing the socket.
      await Bun.sleep(150);
      handle.stop();

      if (result.status === "cancelled") {
        log.warn("Mask editing cancelled. No files were written.");
        process.exit(1);
      }

      const pct = ((result.maskedPixels / (result.width * result.height)) * 100).toFixed(1);
      log.success(
        `Saved mask (${result.width}x${result.height}, ${pct}% masked) and edit request.`
      );

      if (opts.json) {
        const out = {
          image: result.image,
          mask: result.mask,
          request: result.request,
          prompt: result.prompt,
          ...(result.regions ? { regions: result.regions } : {}),
        };
        console.log(JSON.stringify(out, null, 2));
        return;
      }

      console.log(`Request: ${result.request}`);
      console.log(`Mask:    ${result.mask}`);
      console.log(`Image:   ${result.image}`);
      if (result.regions) {
        for (let i = 0; i < result.regions.length; i++) {
          console.log(`Region ${i + 1}: ${result.regions[i].mask}`);
          console.log(`  Prompt: ${result.regions[i].prompt}`);
        }
      } else {
        console.log(`Prompt:  ${result.prompt}`);
      }
    });
}
