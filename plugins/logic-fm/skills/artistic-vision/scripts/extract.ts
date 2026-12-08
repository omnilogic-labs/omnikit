/**
 * Imagen extract subcommand: AI-guided subject extraction / background removal.
 *
 * Simpler interface than crafting edit prompts manually.
 * Always outputs PNG to preserve transparency.
 *
 * Two routes. With a model that renders transparency itself (Nano Banana 3),
 * the model is asked to keep only the subject with a transparent background.
 * In a live comparison on 2026-12-08 this beat the chroma-key route: it kept
 * the subject's edges and semi-transparent parts such as steam, which keying
 * erased. With any other model, or when --key is given, the subject is
 * rendered onto a solid key color and keyed out locally.
 */

import { extname } from "path";
import { Command } from "commander";
import sharp from "sharp";
import {
  Background,
  getGoogleAI,
  getImageAI,
  extractImageFromResponse,
  type ImageConfig,
  type Part,
} from "./google";
import { keyToAlpha, type KeyColor } from "./key";
import { log } from "./log";
import { alphaStats, EMPTY_ALPHA, loadImageAsBase64, writeImageBuffer } from "./util";
import { describeImage } from "./describe";
import { resolveImageModel, requireEditModel } from "./models";

const KEY_HEX: Record<KeyColor, string> = {
  green: "#00FF00",
  magenta: "#FF00FF",
};

export function registerExtract(program: Command): void {
  program
    .command("extract")
    .description("Extract subject from image (remove background)")
    .argument("<input>", "Source image file path")
    .argument("<output>", "Output file path (should be .png for transparency)")
    .option("--subject <description>", "What to keep (default: the main subject)")
    .option(
      "--key <color>",
      "Use the chroma-key route with this color: green or magenta (default route for models without native transparency, with green)"
    )
    .option("--model <model>", "Image model id or nickname (see `art models`)")
    .option("--inspect [question]", "Auto-describe the result")
    .action(
      async (
        input: string,
        output: string,
        opts: {
          subject?: string;
          key?: string;
          inspect?: string | true;
          model?: string;
        }
      ) => {
        const imageModel = resolveImageModel(opts.model);
        requireEditModel(imageModel, "extract");
        const model = imageModel.id;
        const subject = opts.subject ?? "the main subject";
        const keyColor = (opts.key ?? "green") as KeyColor;
        const native = imageModel.transparentBackground && opts.key === undefined;
        if (keyColor !== "green" && keyColor !== "magenta") {
          log.error(`Unsupported key color: ${opts.key} (use green or magenta)`);
          process.exit(1);
        }

        if (extname(output).toLowerCase() !== ".png") {
          log.warn("Output should be .png to preserve transparency.");
        }

        log.dim(`Using ${model}`);
        log.info(
          `Extracting: "${subject}" (${native ? "native transparency" : `${keyColor} key`})`
        );

        const { base64, mimeType } = loadImageAsBase64(input);

        if (native) {
          await extractNative(model, base64, mimeType, subject, output);
          await inspect(output, opts.inspect);
          return;
        }

        const ai = getGoogleAI();

        // This command does not request model-side alpha (a prompt asking for
        // transparency can yield a painted checkerboard), so render onto a solid key color and key it
        // out locally afterwards.
        const parts: Part[] = [
          { inlineData: { data: base64, mimeType } },
          {
            text:
              `Keep only ${subject} from this image, exactly as it appears: identical pixels, detail, lighting and scale. ` +
              `Replace everything else with one flat, solid, pure ${keyColor} (${KEY_HEX[keyColor]}). ` +
              `The background must be a single uniform ${keyColor} with no gradients, no shadows, no texture, and absolutely no checkerboard pattern.`,
          },
        ];

        const response = await ai.models.generateContent({
          model,
          contents: [{ role: "user", parts }],
          config: {
            responseModalities: ["IMAGE", "TEXT"],
          },
        });

        const buffer = extractImageFromResponse(response);
        if (!buffer) {
          log.error("No image in response.");
          const text = response.candidates?.[0]?.content?.parts
            ?.filter((p: { text?: string }) => p.text)
            .map((p: { text?: string }) => p.text)
            .join("\n");
          if (text) {
            log.warn("Model returned text instead:");
            console.log(text);
          }
          process.exit(1);
        }

        const { png, keyedFraction } = await keyToAlpha(buffer, keyColor);
        if (keyedFraction < 0.03) {
          log.warn(
            `Only ${(keyedFraction * 100).toFixed(1)}% of pixels keyed out. The model likely ignored the ${keyColor} background request; inspect the result.`
          );
        }
        writeImageBuffer(output, png);
        await inspect(output, opts.inspect);
      }
    );
}

/**
 * Ask the model for the subject alone on a transparent background. The prompt
 * names no background color and no checkerboard: either cue can be painted in.
 */
async function extractNative(
  model: string,
  base64: string,
  mimeType: string,
  subject: string,
  output: string
): Promise<void> {
  const imageConfig: ImageConfig = { background: Background.TRANSPARENT };
  const response = await getImageAI(imageConfig).models.generateContent({
    model,
    contents: [
      {
        role: "user",
        parts: [
          { inlineData: { data: base64, mimeType } },
          {
            text:
              `Keep only ${subject} from this image, exactly as it appears: identical pixels, detail, lighting and scale. ` +
              "Remove everything else.",
          },
        ],
      },
    ],
    config: { responseModalities: ["IMAGE", "TEXT"], imageConfig },
  });

  const buffer = extractImageFromResponse(response);
  if (!buffer) {
    log.error("No image in response.");
    const text = response.candidates?.[0]?.content?.parts
      ?.filter((p: { text?: string }) => p.text)
      .map((p: { text?: string }) => p.text)
      .join("\n");
    if (text) {
      log.warn("Model returned text instead:");
      console.log(text);
    }
    process.exit(1);
  }

  const png =
    (await sharp(buffer).metadata()).format === "png"
      ? buffer
      : await sharp(buffer).png().toBuffer();
  const { min, emptyFraction } = await alphaStats(png);
  if (min >= EMPTY_ALPHA) {
    log.warn(
      `No transparent pixels (min alpha ${min}). The model returned an opaque image; re-run, or use --key green (or magenta) for the chroma-key route.`
    );
  } else if (emptyFraction < 0.03) {
    log.warn(
      `Only ${(emptyFraction * 100).toFixed(1)}% of pixels transparent. The model may have kept the background; inspect the result.`
    );
  }
  writeImageBuffer(output, png);
}

async function inspect(output: string, ask: string | true | undefined): Promise<void> {
  if (ask === undefined) return;
  const question =
    typeof ask === "string" && ask !== ""
      ? ask
      : "Describe the extracted subject. Was the background fully removed? Any quality issues?";
  log.dim("\n--- Inspect ---");
  try {
    const description = await describeImage(output, question);
    console.log(description);
  } catch (e) {
    log.warn(`Inspect failed: ${(e as Error).message}`);
  }
}
