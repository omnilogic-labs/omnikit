/**
 * Imagen edit subcommand: edit an image with natural language using Gemini.
 *
 * Supports --inspect for auto-description, and --attempts/--judge for
 * multi-attempt editing with AI quality judging.
 */

import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { resolve, extname, join } from "path";
import { Command, Option } from "commander";
import {
  getImageAI,
  extractImageFromResponse,
  judgeImage,
  buildImageConfig,
  type ImageConfig,
  type Part,
} from "./google";
import { log } from "./log";
import { loadImageAsBase64, requirePngOutput, warnIfOpaque, writeGeneratedImage } from "./util";
import { describeImage } from "./describe";
import {
  EDIT_THINKING_LEVELS,
  resolveImageModel,
  requireEditModel,
  requireTransparentModel,
  type EditThinkingLevel,
} from "./models";
import { readEditRequest, type EditPlan } from "./edit-request";
import {
  readEditSession,
  sessionLockPath,
  withEditSession,
  writeEditSession,
  type EditSession,
} from "./edit-session";
import {
  createImageInteraction,
  interactionImage,
  tagImage,
  type ImageInput,
} from "./image-interactions";
import { maskBaseDimensions, readHardMask, requireMaskAlignment } from "./mask";
import { sameFilePath } from "./files";

interface EditOpts {
  inspect?: string | true;
  attempts?: string;
  judge?: string;
  ref?: string[];
  aspect?: string;
  size?: string;
  model?: string;
  transparent?: boolean;
  mask?: string;
  request?: string;
  session?: string;
  status?: boolean;
  json?: boolean;
  out?: string;
  prompt?: string;
  thinking?: EditThinkingLevel;
}

function makePlan(
  input: string | undefined,
  output: string | undefined,
  instructionParts: string[],
  opts: EditOpts,
  session?: EditSession
): EditPlan {
  if (opts.request) {
    if (input || output || instructionParts.length || opts.mask || opts.prompt) {
      throw new Error("Use --request <json> [--out <output>] for the image, mask and prompt.");
    }
    const plan = readEditRequest(opts.request, opts.out);
    if (session && !sameFilePath(plan.input!, session.output)) {
      throw new Error(`The edit request must use the session's latest output: ${session.output}`);
    }
    return plan;
  }
  if (session) {
    if (input || output || instructionParts.length || !opts.out || !opts.prompt?.trim()) {
      throw new Error("Continue with --session <file> --out <output> --prompt <instruction>.");
    }
    return { output: opts.out, regions: [{ mask: opts.mask, prompt: opts.prompt }] };
  }
  if (!input || !output || !instructionParts.join(" ").trim() || opts.out || opts.prompt) {
    if (opts.session)
      throw new Error("Start a session with edit <input> <output> <instruction> --session <file>.");
    throw new Error("Use edit <input> <output> <instruction> or edit --request <json>.");
  }
  return { input, output, regions: [{ mask: opts.mask, prompt: instructionParts.join(" ") }] };
}

async function prepareInteractionEdit(
  plan: EditPlan,
  opts: EditOpts,
  model: string,
  imageConfig: ImageConfig | undefined,
  session?: EditSession
): Promise<(output: string) => Promise<boolean>> {
  const basePath = plan.input ?? (opts.mask ? session?.output : undefined);
  const base = basePath ? interactionImage(basePath) : undefined;
  const hasMask = plan.regions.some((region) => region.mask);
  const dimensions = hasMask
    ? await maskBaseDimensions(Buffer.from(base!.data!, "base64"))
    : undefined;
  const masks = await Promise.all(
    plan.regions.map(({ mask }) => (mask ? readHardMask(mask, dimensions!) : undefined))
  );
  const refs = (opts.ref ?? []).map(interactionImage);

  return async (output) => {
    let lastImage = base;
    let previousId = session?.interactionId;
    for (const [i, { prompt }] of plan.regions.entries()) {
      const mask = masks[i];
      const parts: ImageInput = [];
      if (mask) {
        parts.push(tagImage(lastImage!, "base_image"));
        parts.push(
          tagImage({ type: "image", mime_type: "image/png", data: mask.toString("base64") }, "mask")
        );
      } else if (!previousId && lastImage) {
        parts.push(lastImage);
      }
      parts.push(...refs, { type: "text", text: prompt });
      if (plan.regions.length > 1) log.step(i + 1, plan.regions.length, `Editing: "${prompt}"`);

      const result = await createImageInteraction({
        model,
        input: parts.length === 1 ? prompt : parts,
        previous_interaction_id: previousId,
        store: Boolean(opts.session),
        response_format: {
          type: "image",
          mime_type: "image/png",
          aspect_ratio: imageConfig?.aspectRatio,
          image_size: imageConfig?.imageSize,
          background: opts.transparent ? "transparent" : undefined,
        },
        generation_config: opts.thinking ? { thinking_level: opts.thinking } : undefined,
      });
      lastImage = result.image;
      if (mask) await requireMaskAlignment(Buffer.from(result.image.data, "base64"), dimensions!);
      if (opts.session) previousId = result.id;
    }

    await writeGeneratedImage(output, Buffer.from(lastImage!.data!, "base64"), { atomic: true });
    if (opts.session) {
      writeEditSession(opts.session, {
        version: 1,
        model,
        interactionId: previousId!,
        turn: (session?.turn ?? 0) + plan.regions.length,
        output: resolve(output),
      });
    }
    return true;
  };
}

async function editOnce(
  input: string,
  output: string,
  instruction: string,
  model: string,
  refs: string[] = [],
  imageConfig?: ImageConfig
): Promise<boolean> {
  const ai = getImageAI(imageConfig);

  // Primary image first, then any reference images, then the instruction. With
  // multiple images the instruction should say what each is for (e.g. "recreate
  // the first image, re-themed to match the colours of the second").
  const parts: Part[] = [];
  for (const img of [input, ...refs]) {
    const { base64, mimeType } = loadImageAsBase64(img);
    parts.push({ inlineData: { data: base64, mimeType } });
  }
  parts.push({ text: instruction });

  const response = await ai.models.generateContent({
    model,
    contents: [{ role: "user", parts }],
    config: {
      responseModalities: ["IMAGE", "TEXT"],
      ...(imageConfig ? { imageConfig } : {}),
    },
  });

  const buffer = extractImageFromResponse(response);
  if (!buffer) {
    const text = response.candidates?.[0]?.content?.parts
      ?.filter((p: { text?: string }) => p.text)
      .map((p: { text?: string }) => p.text)
      .join("\n");
    if (text) {
      log.warn("Model returned text instead:");
      console.log(text);
    }
    return false;
  }

  await writeGeneratedImage(output, buffer);
  return true;
}

export function registerEdit(program: Command): void {
  program
    .command("edit")
    .description("Edit an image with a natural language instruction")
    .argument("[input]", "Source image file path")
    .argument("[output]", "Output file path")
    .argument("[instruction...]", "Editing instruction")
    .option(
      "--ref <path>",
      "Additional reference image, sent alongside the input (repeatable)",
      (value: string, previous: string[]) => previous.concat(value),
      [] as string[]
    )
    .option("--aspect <ratio>", "Aspect ratio, per model (e.g. 1:1, 16:9); see `art models`")
    .option("--size <size>", "Image size, per model (default 1K); see `art models`")
    .option("--model <model>", "Image model id or nickname (see `art models`)")
    .option(
      "--transparent",
      "Ask the model for a transparent background (PNG output only; see `art models`)"
    )
    .option("--inspect [question]", "Auto-describe the result after editing")
    .option("--attempts <n>", "Edit N times and keep the best")
    .option("--judge <criteria>", "AI judging criteria (requires --attempts)")
    .option("--mask <png>", "Binary PNG mask (white edits, black preserves)")
    .option("--request <json>", "Apply the image, mask and prompt from a request file")
    .option("--session <file>", "Start or continue a stored Gemini interaction")
    .option("--status", "Print the specified session's current state without calling Gemini")
    .option("--json", "Print session status as JSON")
    .option("--out <path>", "Output file when continuing a session or applying a request")
    .option("--prompt <instruction>", "Instruction when continuing a session")
    .addOption(
      new Option("--thinking <level>", "Nano Banana 3 edit thinking level").choices(
        EDIT_THINKING_LEVELS
      )
    )
    .action(
      async (
        input: string | undefined,
        output: string | undefined,
        instructionParts: string[],
        opts: EditOpts
      ) => {
        if (opts.status) {
          if (!opts.session || input || opts.out || opts.prompt || opts.request || opts.mask) {
            throw new Error("Use edit --session <file> --status [--json].");
          }
          const session = readEditSession(opts.session);
          if (!session) throw new Error(`No edit session found: ${opts.session}`);
          if (opts.json) console.log(JSON.stringify(session, null, 2));
          else
            console.log(
              `Turn ${session.turn} (${session.model})\nOutput: ${session.output}\nInteraction: ${session.interactionId}`
            );
          return;
        }
        if (opts.json) throw new Error("--json is only available with --status.");
        const run = () => runEdit(input, output, instructionParts, opts);
        if (opts.session) await withEditSession(opts.session, run);
        else await run();
      }
    );
}

async function runEdit(
  input: string | undefined,
  outputArg: string | undefined,
  instructionParts: string[],
  opts: EditOpts
): Promise<void> {
  const session = opts.session ? readEditSession(opts.session) : undefined;
  const plan = makePlan(input, outputArg, instructionParts, opts, session);
  const { output, regions } = plan;
  const imageModel = resolveImageModel(opts.model ?? session?.model);
  if (session && session.model !== imageModel.id) {
    throw new Error(`This session uses ${session.model}. Start a new session to change models.`);
  }
  requireEditModel(imageModel, "edit");
  if (opts.transparent) {
    requireTransparentModel(imageModel, "edit");
    requirePngOutput(output, "edit");
  }
  const model = imageModel.id;
  const instruction = regions[0].prompt;
  const attempts = opts.attempts ? parseInt(opts.attempts, 10) : 1;
  const refs = opts.ref ?? [];
  const imageConfig = buildImageConfig(opts, imageModel);
  const hasMask = regions.some((region) => region.mask);
  if (hasMask) {
    if (!imageModel.hardMask) throw new Error(`Model ${model} does not support --mask.`);
    if (extname(output).toLowerCase() !== ".png" || opts.aspect || opts.size || opts.transparent) {
      throw new Error(
        "Masked edits preserve the base dimensions and write an opaque PNG. Use a .png output and omit --aspect, --size and --transparent."
      );
    }
  }
  if (opts.thinking && !imageModel.editThinkingLevels.includes(opts.thinking)) {
    throw new Error(`Model ${model} does not support edit --thinking.`);
  }
  if ((opts.session || regions.length > 1) && (opts.attempts || opts.judge)) {
    throw new Error(
      "--attempts and --judge are unavailable for sessions and multi-region requests."
    );
  }
  if (opts.session || hasMask) {
    const protectedPaths = [
      opts.session,
      opts.session && sessionLockPath(opts.session),
      session?.output,
      plan.input,
      opts.request,
      plan.requestMask,
      ...regions.map((region) => region.mask),
      ...refs,
    ];
    if (protectedPaths.some((path) => path && sameFilePath(path, output))) {
      throw new Error(
        "Give the edit output a different path from its inputs, session, session lock and previous output."
      );
    }
  }
  const render =
    opts.session || hasMask || opts.thinking
      ? await prepareInteractionEdit(plan, opts, model, imageConfig, session)
      : (destination: string) =>
          editOnce(plan.input!, destination, instruction, model, refs, imageConfig);

  log.dim(`Using ${model}`);
  if (refs.length) log.dim(`+${refs.length} reference image(s)`);
  if (imageConfig?.aspectRatio || imageConfig?.imageSize)
    log.dim(`Shape: ${[imageConfig.aspectRatio, imageConfig.imageSize].filter(Boolean).join(" ")}`);
  if (opts.transparent) log.dim("Background: transparent");
  if (regions.length === 1) log.info(`Editing: "${instruction}"`);

  if (attempts > 1 && opts.judge) {
    let bestScore = -1;
    let bestFile = "";
    let firstFile = "";
    let judgeError = "";
    const directory = mkdtempSync(join(tmpdir(), "art-edit-attempts-"));
    try {
      for (let i = 1; i <= attempts; i++) {
        const tempPath = join(directory, `attempt-${i}.png`);
        log.step(i, attempts, `Editing attempt ${i}...`);

        const ok = await render(tempPath);
        if (!ok) {
          log.warn(`Attempt ${i} failed to produce an image.`);
          continue;
        }
        if (!firstFile) firstFile = tempPath;

        // A judge that will not answer must not cost the user renders they
        // have already paid for: keep going and fall back to attempt one.
        try {
          const result = await judgeImage(tempPath, opts.judge, loadImageAsBase64);
          log.info(`  Score: ${result.score}/10. ${result.reasoning}`);

          if (result.score > bestScore) {
            bestScore = result.score;
            bestFile = tempPath;
          }
        } catch (e) {
          judgeError = (e as Error).message;
          log.warn(`  Judging attempt ${i} failed: ${judgeError}`);
        }
      }
      if (!bestFile) bestFile = firstFile;
      if (!bestFile) throw new Error("All attempts failed to produce an image.");
      await writeGeneratedImage(output, readFileSync(bestFile), { atomic: hasMask });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    if (bestScore >= 0) {
      log.success(`Best score: ${bestScore}/10`);
    } else {
      log.warn(`Judging unavailable (${judgeError}). Kept the first attempt unjudged.`);
    }
  } else {
    const ok = await render(output);
    if (!ok) throw new Error("No image in response.");
  }

  if (opts.transparent) await warnIfOpaque(output);

  // Auto-inspect if requested
  if (opts.inspect !== undefined) {
    const question =
      typeof opts.inspect === "string" && opts.inspect !== ""
        ? opts.inspect
        : "Describe what was edited. Note any quality issues, artifacts, or problems.";
    log.dim("\n--- Inspect ---");
    try {
      const description = await describeImage(output, question);
      console.log(description);
    } catch (e) {
      log.warn(`Inspect failed: ${(e as Error).message}`);
    }
  }
}
