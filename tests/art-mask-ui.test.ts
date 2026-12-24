import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { readEditRequest } from "../plugins/logic-fm/skills/artistic-vision/scripts/edit-request";
import { maskBaseDimensions, readHardMask } from "../plugins/logic-fm/skills/artistic-vision/scripts/mask";
import {
  countWhitePixels,
  decodeMaskPngToBinary,
  dilateBinaryMask,
  encodeBinaryMaskPng,
  thresholdToBinary,
  unionBinaryMasks,
} from "../plugins/logic-fm/skills/artistic-vision/scripts/mask-codec";
import {
  defaultOutputPaths,
  regionMaskPath,
  startMaskUiServer,
  type MaskUiServerHandle,
} from "../plugins/logic-fm/skills/artistic-vision/scripts/mask-ui";

const ENTRY = join(import.meta.dir, "../plugins/logic-fm/skills/artistic-vision/scripts/index.ts");

const tempDirs: string[] = [];
const handles: MaskUiServerHandle[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "art-mask-ui-test-"));
  tempDirs.push(dir);
  return dir;
}

async function makeSampleImage(path: string, width = 64, height = 48): Promise<void> {
  const buf = await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 42, g: 98, b: 140 },
    },
  })
    .png()
    .toBuffer();
  writeFileSync(path, buf);
}

/** Make a transparent RGBA canvas-style PNG with a solid white rectangle. */
async function makeCanvasRectPng(
  width: number,
  height: number,
  rect: { x: number; y: number; w: number; h: number }
): Promise<Buffer> {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      if (x >= 0 && x < width && y >= 0 && y < height) {
        const o = (y * width + x) * 4;
        rgba[o] = 255;
        rgba[o + 1] = 255;
        rgba[o + 2] = 255;
        rgba[o + 3] = 255;
      }
    }
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
}

async function readBinaryMaskFile(path: string): Promise<{
  format: string | undefined;
  width: number;
  height: number;
  channels: number | undefined;
  hasAlpha: boolean | undefined;
  pixels: Uint8Array;
  uniqueValues: number[];
}> {
  const buf = readFileSync(path);
  const meta = await sharp(buf).metadata();
  const { data } = await sharp(buf)
    .toColourspace("b-w")
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixels = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const uniqueValues = [...new Set(pixels)].sort((a, b) => a - b);
  return {
    format: meta.format,
    width: meta.width!,
    height: meta.height!,
    channels: meta.channels,
    hasAlpha: meta.hasAlpha,
    pixels,
    uniqueValues,
  };
}

afterEach(() => {
  for (const h of handles.splice(0)) h.stop();
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("mask-codec", () => {
  test("thresholdToBinary maps values cleanly to 0 or 255", () => {
    const out = thresholdToBinary(new Uint8Array([0, 1, 127, 128, 200, 255]));
    expect([...out]).toEqual([0, 0, 0, 255, 255, 255]);
  });

  test("dilateBinaryMask performs exact Euclidean circular dilation", () => {
    const w = 11;
    const h = 11;
    const seed = new Uint8Array(w * h);
    seed[5 * w + 5] = 255;

    const dilated = dilateBinaryMask(seed, w, h, 3);
    // Cardinal distance 3: included (3^2 = 9 <= 9)
    expect(dilated[5 * w + 8]).toBe(255);
    expect(dilated[2 * w + 5]).toBe(255);
    // Diagonal (2, 2): distance^2 = 8 <= 9 -> included
    expect(dilated[7 * w + 7]).toBe(255);
    // (3, 1): distance^2 = 10 > 9 -> excluded
    expect(dilated[6 * w + 8]).toBe(0);
    // All-black stays black
    const empty = dilateBinaryMask(new Uint8Array(w * h), w, h, 5);
    expect(countWhitePixels(empty)).toBe(0);
  });

  test("decodes grayscale, RGB, and canvas RGBA masks and encodes lossless 1-channel binary PNG", async () => {
    const w = 16;
    const h = 12;
    const rgbaPng = await makeCanvasRectPng(w, h, { x: 2, y: 3, w: 5, h: 4 });
    const binFromRgba = await decodeMaskPngToBinary(rgbaPng, w, h);
    expect(countWhitePixels(binFromRgba)).toBe(20);

    const encoded = await encodeBinaryMaskPng(binFromRgba, w, h);
    const meta = await sharp(encoded).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(w);
    expect(meta.height).toBe(h);
    expect(meta.channels).toBe(1);
    expect(meta.hasAlpha).toBe(false);

    // Roundtrip from 1-channel PNG
    const binFromGray = await decodeMaskPngToBinary(encoded, w, h);
    expect([...binFromGray]).toEqual([...binFromRgba]);

    // Roundtrip from 3-channel RGB PNG
    const rgbBuf = await sharp(encoded).toColourspace("srgb").png().toBuffer();
    const binFromRgb = await decodeMaskPngToBinary(rgbBuf, w, h);
    expect([...binFromRgb]).toEqual([...binFromRgba]);
  });

  test("decodeMaskPngToBinary rejects mismatched dimensions", async () => {
    const png = await makeCanvasRectPng(10, 10, { x: 1, y: 1, w: 3, h: 3 });
    await expect(decodeMaskPngToBinary(png, 16, 12)).rejects.toThrow(/do not match/i);
  });

  test("unionBinaryMasks combines regions pixel-wise", () => {
    const a = new Uint8Array([255, 0, 0, 255]);
    const b = new Uint8Array([0, 255, 0, 255]);
    expect([...unionBinaryMasks([a, b])]).toEqual([255, 255, 0, 255]);
  });
});

describe("mask-ui server", () => {
  test.each([6, 2])(
    "aligns the preview and submitted mask for EXIF orientation %i",
    async (orientation) => {
      const dir = makeTempDir();
      const imagePath = join(dir, "photo.jpg");
      // Both transforms move the top left square to the top right. Only 6 swaps the axes.
      const image = await makeCanvasRectPng(640, 512, { x: 0, y: 0, w: 64, h: 64 });
      await sharp(image)
        .flatten({ background: "black" })
        .withMetadata({ orientation })
        .jpeg()
        .toFile(imagePath);
      const { width, height } = await maskBaseDimensions(imagePath);
      const selected = 32 * width + width - 32;
      const modelMask = new Uint8Array(width * height);
      modelMask[selected] = 255;
      const initialMaskPath = join(dir, "model-mask.png");
      writeFileSync(initialMaskPath, await encodeBinaryMaskPng(modelMask, width, height));
      const handle = await startMaskUiServer({ imagePath, initialMaskPath });
      handles.push(handle);
      const meta = await (await fetch(handle.url + "api/meta")).json();
      expect(meta).toMatchObject({ width, height, hasInitialMask: true });

      const imageResponse = await fetch(handle.url + "api/image");
      const { data, info } = await sharp(Buffer.from(await imageResponse.arrayBuffer()))
        .greyscale()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(info).toMatchObject({ width, height });
      expect(data[selected]).toBeGreaterThan(245);
      expect(data[32 * width + 32]).toBeLessThan(10);

      const overlay = Buffer.from(
        await (await fetch(handle.url + "api/initial-mask")).arrayBuffer()
      );
      expect((await decodeMaskPngToBinary(overlay, width, height))[selected]).toBe(255);
      const res = await fetch(handle.url + "api/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Mask-UI-Token": handle.token },
        body: JSON.stringify({
          regions: [{ prompt: "Tint the square", maskPngBase64: overlay.toString("base64") }],
        }),
      });
      expect(res.status).toBe(200);
      const plan = readEditRequest(handle.outRequestPath);
      expect(plan.input).toBe(imagePath);
      const output = await readHardMask(plan.regions[0].mask!, { width, height });
      expect((await decodeMaskPngToBinary(output, width, height))[selected]).toBe(255);
    }
  );

  test("protects the base and rejects colliding mask and request outputs", async () => {
    const dir = makeTempDir();
    const imagePath = join(dir, "photo.png");
    await makeSampleImage(imagePath);
    const alias = join(dir, "also-photo.png");
    linkSync(imagePath, alias);
    const realDir = join(dir, "real");
    const linkedDir = join(dir, "linked");
    mkdirSync(realDir);
    symlinkSync(realDir, linkedDir, process.platform === "win32" ? "junction" : "dir");
    const output = join(realDir, "new", "shared-output");
    for (const paths of [
      { outMaskPath: imagePath },
      { outRequestPath: alias },
      { outMaskPath: output, outRequestPath: output },
      { outMaskPath: output, outRequestPath: join(linkedDir, "new", "shared-output") },
    ]) {
      await expect(startMaskUiServer({ imagePath, ...paths })).rejects.toThrow(/distinct/i);
    }
  });

  test("rejects derived region path collisions before publishing any output", async () => {
    const dir = makeTempDir();
    const primary = join(dir, "selection.png");
    const region = regionMaskPath(primary, 2);
    const rect = await makeCanvasRectPng(64, 48, { x: 1, y: 2, w: 8, h: 9 });
    const data = { prompt: "Recolor", maskPngBase64: rect.toString("base64") };
    for (const collidingInput of [false, true]) {
      const imagePath = collidingInput ? region : join(dir, "scene.png");
      const outRequestPath = collidingInput ? join(dir, "request.json") : region;
      await makeSampleImage(imagePath);
      const before = readFileSync(imagePath);
      const handle = await startMaskUiServer({ imagePath, outMaskPath: primary, outRequestPath });
      handles.push(handle);
      const res = await fetch(handle.url + "api/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Mask-UI-Token": handle.token },
        body: JSON.stringify({ regions: [data, data] }),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/distinct/i);
      expect(readFileSync(imagePath)).toEqual(before);
      expect(existsSync(primary)).toBe(false);
      expect(existsSync(regionMaskPath(primary, 1))).toBe(false);
      expect(existsSync(outRequestPath)).toBe(false);
    }
  });

  test("serves local-only assets with strict CSP and rejects unauthorized POSTs", async () => {
    const dir = makeTempDir();
    const imgPath = join(dir, "scene.png");
    await makeSampleImage(imgPath, 40, 30);

    const handle = await startMaskUiServer({ imagePath: imgPath });
    handles.push(handle);
    expect(handle.url.startsWith("http://127.0.0.1:")).toBe(true);

    const htmlRes = await fetch(handle.url);
    expect(htmlRes.status).toBe(200);
    const csp = htmlRes.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    const html = await htmlRes.text();
    expect(html).toContain(handle.token);

    const metaRes = await fetch(`${handle.url}api/meta`);
    const meta = (await metaRes.json()) as Record<string, unknown>;
    expect(meta.width).toBe(40);
    expect(meta.height).toBe(30);
    expect(meta.hasInitialMask).toBe(false);

    // Missing token -> 403
    const noTok = await fetch(`${handle.url}api/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ regions: [] }),
    });
    expect(noTok.status).toBe(403);

    // Cross-origin -> 403
    const badOrigin = await fetch(`${handle.url}api/submit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Mask-UI-Token": handle.token,
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ regions: [] }),
    });
    expect(badOrigin.status).toBe(403);
  });

  test("validates and rejects empty mask or missing prompt without writing files", async () => {
    const dir = makeTempDir();
    const imgPath = join(dir, "scene.png");
    await makeSampleImage(imgPath, 32, 24);
    const handle = await startMaskUiServer({ imagePath: imgPath });
    handles.push(handle);

    const emptyPng = await makeCanvasRectPng(32, 24, { x: 0, y: 0, w: 0, h: 0 });
    const rectPng = await makeCanvasRectPng(32, 24, { x: 4, y: 4, w: 8, h: 8 });

    // Empty mask -> 400
    const resEmpty = await fetch(`${handle.url}api/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Mask-UI-Token": handle.token },
      body: JSON.stringify({
        regions: [{ prompt: "add a hat", maskPngBase64: emptyPng.toString("base64") }],
      }),
    });
    expect(resEmpty.status).toBe(400);

    // Blank prompt -> 400
    const resBlank = await fetch(`${handle.url}api/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Mask-UI-Token": handle.token },
      body: JSON.stringify({
        regions: [{ prompt: "   ", maskPngBase64: rectPng.toString("base64") }],
      }),
    });
    expect(resBlank.status).toBe(400);

    const { maskPath, requestPath } = defaultOutputPaths(imgPath);
    expect(existsSync(maskPath)).toBe(false);
    expect(existsSync(requestPath)).toBe(false);
  });

  test("writes binary PNG mask and contract request JSON on single-region submit", async () => {
    const dir = makeTempDir();
    const imgPath = join(dir, "mug.png");
    await makeSampleImage(imgPath, 40, 30);
    const handle = await startMaskUiServer({ imagePath: imgPath });
    handles.push(handle);

    const rectPng = await makeCanvasRectPng(40, 30, { x: 10, y: 8, w: 12, h: 10 });
    const res = await fetch(`${handle.url}api/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Mask-UI-Token": handle.token },
      body: JSON.stringify({
        regions: [
          {
            prompt: "replace the mug with a brass teapot",
            expandPx: 2,
            maskPngBase64: `data:image/png;base64,${rectPng.toString("base64")}`,
          },
        ],
      }),
    });
    expect(res.status).toBe(200);

    const result = await handle.waitForResult();
    expect(result.status).toBe("submitted");
    if (result.status !== "submitted") return;

    const { maskPath, requestPath } = defaultOutputPaths(imgPath);
    expect(result.mask).toBe(maskPath);
    expect(result.request).toBe(requestPath);
    expect(existsSync(maskPath)).toBe(true);
    expect(existsSync(requestPath)).toBe(true);

    const maskInfo = await readBinaryMaskFile(maskPath);
    expect(maskInfo.format).toBe("png");
    expect(maskInfo.width).toBe(40);
    expect(maskInfo.height).toBe(30);
    expect(maskInfo.channels).toBe(1);
    expect(maskInfo.hasAlpha).toBe(false);
    expect(maskInfo.uniqueValues).toEqual([0, 255]);
    // Inside original rect -> white; dilated 2px neighbor -> white; corner -> black
    expect(maskInfo.pixels[10 * 40 + 15]).toBe(255);
    expect(maskInfo.pixels[6 * 40 + 15]).toBe(255);
    expect(maskInfo.pixels[0]).toBe(0);

    const reqJson = JSON.parse(readFileSync(requestPath, "utf8"));
    expect(reqJson).toEqual({
      image: imgPath,
      mask: maskPath,
      prompt: "replace the mug with a brass teapot",
    });
  });

  test("writes union mask, per-region masks, and regions array on multi-region submit", async () => {
    const dir = makeTempDir();
    const imgPath = join(dir, "desk.png");
    await makeSampleImage(imgPath, 50, 40);
    const handle = await startMaskUiServer({ imagePath: imgPath });
    handles.push(handle);

    const r1Png = await makeCanvasRectPng(50, 40, { x: 4, y: 4, w: 10, h: 10 });
    const r2Png = await makeCanvasRectPng(50, 40, { x: 30, y: 20, w: 12, h: 10 });

    const res = await fetch(`${handle.url}api/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Mask-UI-Token": handle.token },
      body: JSON.stringify({
        regions: [
          { prompt: "make the mug ceramic blue", maskPngBase64: r1Png.toString("base64") },
          { prompt: "turn the plant into a cactus", maskPngBase64: r2Png.toString("base64") },
        ],
      }),
    });
    expect(res.status).toBe(200);

    const result = await handle.waitForResult();
    expect(result.status).toBe("submitted");
    if (result.status !== "submitted") return;

    const { maskPath, requestPath } = defaultOutputPaths(imgPath);
    const r1Path = regionMaskPath(maskPath, 1);
    const r2Path = regionMaskPath(maskPath, 2);

    const unionInfo = await readBinaryMaskFile(maskPath);
    const r1Info = await readBinaryMaskFile(r1Path);
    const r2Info = await readBinaryMaskFile(r2Path);

    expect(countWhitePixels(r1Info.pixels)).toBe(100);
    expect(countWhitePixels(r2Info.pixels)).toBe(120);
    expect(countWhitePixels(unionInfo.pixels)).toBe(220);
    expect(unionInfo.pixels[6 * 50 + 6]).toBe(255);
    expect(unionInfo.pixels[24 * 50 + 34]).toBe(255);
    expect(unionInfo.pixels[0]).toBe(0);

    const reqJson = JSON.parse(readFileSync(requestPath, "utf8"));
    expect(reqJson.image).toBe(imgPath);
    expect(reqJson.mask).toBe(maskPath);
    expect(reqJson.prompt).toContain("make the mug ceramic blue");
    expect(reqJson.prompt).toContain("turn the plant into a cactus");
    expect(reqJson.regions).toEqual([
      { mask: r1Path, prompt: "make the mug ceramic blue" },
      { mask: r2Path, prompt: "turn the plant into a cactus" },
    ]);
  });

  test("loads existing --mask overlay and safely updates it in place", async () => {
    const dir = makeTempDir();
    const imgPath = join(dir, "item.png");
    await makeSampleImage(imgPath, 32, 32);

    // Pre-existing model-generated mask right at the default output path
    const { maskPath } = defaultOutputPaths(imgPath);
    const initialBin = new Uint8Array(32 * 32);
    for (let y = 4; y < 12; y++) {
      for (let x = 4; x < 12; x++) initialBin[y * 32 + x] = 255;
    }
    writeFileSync(maskPath, await encodeBinaryMaskPng(initialBin, 32, 32));

    const handle = await startMaskUiServer({ imagePath: imgPath, initialMaskPath: maskPath });
    handles.push(handle);

    const meta = (await (await fetch(`${handle.url}api/meta`)).json()) as Record<string, unknown>;
    expect(meta.hasInitialMask).toBe(true);
    expect(meta.initialMaskName).toBe("item.mask.png");

    const overlayRes = await fetch(`${handle.url}api/initial-mask`);
    expect(overlayRes.status).toBe(200);
    const overlayBuf = Buffer.from(await overlayRes.arrayBuffer());
    const overlayBin = await decodeMaskPngToBinary(overlayBuf, 32, 32);
    expect(countWhitePixels(overlayBin)).toBe(64);
    expect(overlayBin[6 * 32 + 6]).toBe(255);
    expect(overlayBin[20 * 32 + 20]).toBe(0);

    // Submit adjusted mask overwriting the same maskPath
    const adjustedPng = await makeCanvasRectPng(32, 32, { x: 16, y: 16, w: 10, h: 10 });
    const submitRes = await fetch(`${handle.url}api/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Mask-UI-Token": handle.token },
      body: JSON.stringify({
        regions: [
          {
            prompt: "darken the bottom right corner",
            maskPngBase64: adjustedPng.toString("base64"),
          },
        ],
      }),
    });
    expect(submitRes.status).toBe(200);

    const updated = await readBinaryMaskFile(maskPath);
    expect(countWhitePixels(updated.pixels)).toBe(100);
    expect(updated.pixels[20 * 32 + 20]).toBe(255);
    expect(updated.pixels[6 * 32 + 6]).toBe(0);
  });

  test("cancel resolves without writing any files", async () => {
    const dir = makeTempDir();
    const imgPath = join(dir, "cancel.png");
    await makeSampleImage(imgPath, 24, 24);
    const handle = await startMaskUiServer({ imagePath: imgPath });
    handles.push(handle);

    const res = await fetch(`${handle.url}api/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Mask-UI-Token": handle.token },
      body: "{}",
    });
    expect(res.status).toBe(200);
    const result = await handle.waitForResult();
    expect(result.status).toBe("cancelled");

    const { maskPath, requestPath } = defaultOutputPaths(imgPath);
    expect(existsSync(maskPath)).toBe(false);
    expect(existsSync(requestPath)).toBe(false);
  });
});

describe("art mask-ui CLI", () => {
  test("fails cleanly on missing image or mismatched --mask", async () => {
    const dir = makeTempDir();
    const missing = Bun.spawnSync(["bun", ENTRY, "mask-ui", join(dir, "nope.png"), "--no-open"]);
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stderr.toString()).toContain("not found");

    const imgPath = join(dir, "a.png");
    const badMaskPath = join(dir, "bad-mask.png");
    await makeSampleImage(imgPath, 32, 32);
    await makeSampleImage(badMaskPath, 16, 16);

    const mismatch = Bun.spawnSync([
      "bun",
      ENTRY,
      "mask-ui",
      imgPath,
      "--mask",
      badMaskPath,
      "--no-open",
    ]);
    expect(mismatch.exitCode).not.toBe(0);
    expect(mismatch.stderr.toString()).toContain("do not match");
  });

  test("runs end-to-end with --no-open --json, writes files, and exits 0 on submit", async () => {
    const dir = makeTempDir();
    const imgPath = join(dir, "cli-test.png");
    await makeSampleImage(imgPath, 36, 28);

    const proc = Bun.spawn(["bun", ENTRY, "mask-ui", imgPath, "--no-open", "--json"], {
      stdout: "pipe",
      stderr: "pipe",
    });

    // Read stderr until the URL line arrives
    const reader = proc.stderr.getReader();
    const decoder = new TextDecoder();
    let stderrBuf = "";
    let url = "";
    while (!url) {
      const { value, done } = await reader.read();
      if (done) break;
      stderrBuf += decoder.decode(value, { stream: true });
      const m = stderrBuf.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) url = m[0];
    }
    reader.releaseLock();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);

    const html = await (await fetch(url)).text();
    const tokMatch = html.match(/name="mask-ui-token"\s+content="([^"]+)"/);
    expect(tokMatch).not.toBeNull();
    const token = tokMatch![1];

    const rectPng = await makeCanvasRectPng(36, 28, { x: 6, y: 6, w: 10, h: 8 });
    const submitRes = await fetch(`${url}api/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Mask-UI-Token": token },
      body: JSON.stringify({
        regions: [{ prompt: "make this square golden", maskPngBase64: rectPng.toString("base64") }],
      }),
    });
    expect(submitRes.status).toBe(200);

    const exitCode = await proc.exited;
    const stdout = await new Response(proc.stdout).text();
    expect(exitCode).toBe(0);

    const out = JSON.parse(stdout);
    expect(out.image).toBe(imgPath);
    expect(out.prompt).toBe("make this square golden");
    expect(existsSync(out.mask)).toBe(true);
    expect(existsSync(out.request)).toBe(true);

    const maskInfo = await readBinaryMaskFile(out.mask);
    expect(maskInfo.width).toBe(36);
    expect(maskInfo.height).toBe(28);
    expect(maskInfo.channels).toBe(1);
    expect(maskInfo.uniqueValues).toEqual([0, 255]);
    expect(countWhitePixels(maskInfo.pixels)).toBe(80);
  });

  test("exits non-zero when --timeout expires", async () => {
    const dir = makeTempDir();
    const imgPath = join(dir, "timeout.png");
    await makeSampleImage(imgPath, 16, 16);

    const r = Bun.spawnSync(["bun", ENTRY, "mask-ui", imgPath, "--no-open", "--timeout", "0.2"]);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr.toString()).toContain("Timed out");
  });
});
