/**
 * Imagen generate subcommand: generate an image from a text prompt using Gemini.
 */

import { Command } from "commander";
import {
  getImageAI,
  extractImageFromResponse,
  buildImageConfig,
  type ImageConfig,
  type Part,
} from "./google";
import { log } from "./log";
import { loadImageAsBase64, requirePngOutput, warnIfOpaque, writeGeneratedImage } from "./util";
import { describeImage } from "./describe";
import { requireTransparentModel, resolveImageModel } from "./models";

interface GenerateOpts {
  inspect?: string | true;
  ref?: string[];
  aspect?: string;
  size?: string;
  model?: string;
  transparent?: boolean;
}

async function generateOnce(
  prompt: string,
  output: string,
  model: string,
  refs: string[] = [],
  imageConfig?: ImageConfig
): Promise<boolean> {
  const ai = getImageAI(imageConfig);

  const parts: Part[] = [];
  for (const img of refs) {
    const { base64, mimeType } = loadImageAsBase64(img);
    parts.push({ inlineData: { data: base64, mimeType } });
  }
  parts.push({ text: prompt });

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

export function registerGenerate(program: Command): void {
  program
    .command("generate")
    .description("Generate an image from a text prompt")
    .argument("<output>", "Output file path (e.g., /tmp/image.png)")
    .argument("<prompt...>", "Text prompt describing the desired image")
    .option(
      "--ref <path>",
      "Reference image to generate from (repeatable)",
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
    .option("--inspect [question]", "Describe the result, or answer a question about it")
    .action(async (output: string, promptParts: string[], opts: GenerateOpts) => {
      const imageModel = resolveImageModel(opts.model);
      if (opts.transparent) {
        requireTransparentModel(imageModel, "generate");
        requirePngOutput(output, "generate");
      }
      const model = imageModel.id;
      const prompt = promptParts.join(" ");
      const refs = opts.ref ?? [];
      const imageConfig = buildImageConfig(opts, imageModel);

      log.dim(`Using ${model}`);
      if (refs.length) log.dim(`+${refs.length} reference image(s)`);
      if (imageConfig?.aspectRatio || imageConfig?.imageSize)
        log.dim(
          `Shape: ${[imageConfig.aspectRatio, imageConfig.imageSize].filter(Boolean).join(" ")}`
        );
      if (opts.transparent) log.dim("Background: transparent");
      log.info(`Generating: "${prompt}"`);

      if (!(await generateOnce(prompt, output, model, refs, imageConfig))) {
        log.error("No image in response.");
        process.exit(1);
      }

      if (opts.transparent) await warnIfOpaque(output);

      // Auto-inspect if requested
      if (opts.inspect !== undefined) {
        log.dim("\n--- Inspect ---");
        try {
          const description = await describeImage(output, opts.inspect === true ? undefined : opts.inspect);
          console.log(description);
        } catch (e) {
          log.warn(`Inspect failed: ${(e as Error).message}`);
        }
      }
    });
}
