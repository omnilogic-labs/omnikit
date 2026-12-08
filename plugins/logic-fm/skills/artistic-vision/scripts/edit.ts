/**
 * Imagen edit subcommand: edit an image with natural language using Gemini.
 *
 * Supports --inspect for auto-description, and --attempts/--judge for
 * multi-attempt editing with AI quality judging.
 */

import { existsSync, readFileSync, unlinkSync } from "fs";
import { Command } from "commander";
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
import { resolveImageModel, requireEditModel, requireTransparentModel } from "./models";

interface EditOpts {
  inspect?: string | true;
  attempts?: string;
  judge?: string;
  ref?: string[];
  aspect?: string;
  size?: string;
  model?: string;
  transparent?: boolean;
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
    .argument("<input>", "Source image file path")
    .argument("<output>", "Output file path")
    .argument("<instruction...>", "Editing instruction")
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
    .action(async (input: string, output: string, instructionParts: string[], opts: EditOpts) => {
      const imageModel = resolveImageModel(opts.model);
      requireEditModel(imageModel, "edit");
      if (opts.transparent) {
        requireTransparentModel(imageModel, "edit");
        requirePngOutput(output, "edit");
      }
      const model = imageModel.id;
      const instruction = instructionParts.join(" ");
      const attempts = opts.attempts ? parseInt(opts.attempts, 10) : 1;
      const refs = opts.ref ?? [];
      const imageConfig = buildImageConfig(opts, imageModel);

      log.dim(`Using ${model}`);
      if (refs.length) log.dim(`+${refs.length} reference image(s)`);
      if (imageConfig?.aspectRatio || imageConfig?.imageSize)
        log.dim(
          `Shape: ${[imageConfig.aspectRatio, imageConfig.imageSize].filter(Boolean).join(" ")}`
        );
      if (opts.transparent) log.dim("Background: transparent");
      log.info(`Editing: "${instruction}"`);

      if (attempts > 1 && opts.judge) {
        let bestScore = -1;
        let bestFile = "";
        let firstFile = "";
        let judgeError = "";
        const tempFiles: string[] = [];

        for (let i = 1; i <= attempts; i++) {
          const tempPath = `${output}.attempt${i}.png`;
          tempFiles.push(tempPath);
          log.step(i, attempts, `Editing attempt ${i}...`);

          const ok = await editOnce(input, tempPath, instruction, model, refs, imageConfig);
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
        if (!bestFile) {
          log.error("All attempts failed to produce an image.");
          process.exit(1);
        }

        await writeGeneratedImage(output, readFileSync(bestFile));
        for (const f of tempFiles) {
          if (existsSync(f)) unlinkSync(f);
        }
        if (bestScore >= 0) {
          log.success(`Best score: ${bestScore}/10`);
        } else {
          log.warn(`Judging unavailable (${judgeError}). Kept the first attempt unjudged.`);
        }
      } else {
        const ok = await editOnce(input, output, instruction, model, refs, imageConfig);
        if (!ok) {
          log.error("No image in response.");
          process.exit(1);
        }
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
    });
}
