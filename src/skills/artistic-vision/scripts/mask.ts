import { readFileSync } from "fs";
import { extname } from "path";
import { Command } from "commander";
import sharp from "sharp";
import { createImageInteraction, interactionImage } from "./image-interactions";
import { DEFAULT_IMAGE_MODEL } from "./models";
import { writeImageBuffer } from "./util";
import { sameFilePath } from "./files";

type Dimensions = { width: number; height: number };

export async function maskBaseDimensions(input: string | Buffer): Promise<Dimensions> {
  const base = sharp(input);
  const metadata = await base.metadata();
  const { width, height } = metadata.autoOrient;
  if ((metadata.pages ?? 1) > 1) throw new Error("A mask needs a single-frame base image.");
  if (width * height < 512 ** 2 || width * height > 2048 ** 2) {
    throw new Error(`A mask needs a base between 512² and 2048² pixels (got ${width}×${height}).`);
  }
  if (Math.max(width / height, height / width) > 8) {
    throw new Error(`A mask needs a base aspect ratio at most 8:1 (got ${width}×${height}).`);
  }
  if (metadata.hasAlpha && !(await base.stats()).isOpaque) {
    throw new Error("A mask needs an opaque base image. Flatten the base before masking it.");
  }
  return { width, height };
}

export async function readHardMask(path: string, base: Dimensions): Promise<Buffer> {
  const bytes = readFileSync(path);
  const mask = sharp(bytes);
  const { format, width, height, channels, hasAlpha, depth, orientation, pages } = await mask
    .metadata()
    .catch(() => {
      throw new Error(`Mask ${path} must be a readable, lossless PNG.`);
    });
  if (format !== "png" || (pages ?? 1) > 1) {
    throw new Error(`Mask ${path} must be a single-frame, lossless PNG.`);
  }
  if (
    hasAlpha ||
    (channels !== 1 && channels !== 3) ||
    depth !== "uchar" ||
    (orientation ?? 1) !== 1
  ) {
    throw new Error(`Mask ${path} must be an upright, 8-bit grayscale or RGB PNG without alpha.`);
  }
  if (width !== base.width || height !== base.height) {
    throw new Error(
      `Mask ${path} is ${width}×${height}; the upright base is ${base.width}×${base.height}.`
    );
  }

  const { data, info } = await mask.raw().toBuffer({ resolveWithObject: true });
  let hasWhite = false;
  for (let i = 0; i < data.length; i += info.channels) {
    const value = data[i];
    if (
      (value !== 0 && value !== 255) ||
      (info.channels === 3 && (data[i + 1] !== value || data[i + 2] !== value))
    ) {
      throw new Error(`Mask ${path} must contain only black (0) and white (255) pixels.`);
    }
    if (value === 255) hasWhite = true;
  }
  if (!hasWhite) throw new Error(`Mask ${path} has no white pixels to edit.`);
  return bytes;
}

export async function requireMaskAlignment(buffer: Buffer, base: Dimensions): Promise<void> {
  const { width, height } = (await sharp(buffer).metadata()).autoOrient;
  if (width !== base.width || height !== base.height) {
    throw new Error(
      `Gemini returned a ${width}×${height} masked edit for a ${base.width}×${base.height} base.`
    );
  }
}

export function registerMask(program: Command): void {
  program
    .command("mask")
    .description("Create a binary PNG mask for a region described in words")
    .argument("<image>", "Opaque source image")
    .argument("<output>", "Binary PNG mask to write")
    .argument("<region...>", "What to select in the image")
    .action(async (input: string, output: string, region: string[]) => {
      if (extname(output).toLowerCase() !== ".png")
        throw new Error("Mask output must end in .png.");
      if (sameFilePath(input, output))
        throw new Error("Give the mask a different path from the base image.");
      const target = region.join(" ").trim();
      if (!target) throw new Error("Describe the region to mask.");
      const dimensions = await maskBaseDimensions(input);
      const { image } = await createImageInteraction({
        model: DEFAULT_IMAGE_MODEL,
        input: [
          interactionImage(input),
          {
            type: "text",
            text: `Segment exactly this region: ${target}\nKeep the full original canvas, preserving each selected pixel's original position and scale. Make everything outside the selected region fully transparent. Do not crop, re-center, or redraw the subject.`,
          },
        ],
        response_format: { type: "image", background: "transparent", mime_type: "image/png" },
        store: false,
      });
      const cutout = sharp(Buffer.from(image.data, "base64"));
      if (!(await cutout.metadata()).hasAlpha)
        throw new Error("Gemini's cutout has no alpha channel.");
      const alpha = await cutout
        .autoOrient()
        .resize(dimensions.width, dimensions.height, { fit: "fill" })
        .extractChannel("alpha")
        .raw()
        .toBuffer();
      if (!alpha.some((value) => value > 127) || !alpha.some((value) => value <= 127)) {
        throw new Error("Gemini's cutout did not isolate a region. Describe a more specific area.");
      }
      const bytes = await sharp(alpha, { raw: { ...dimensions, channels: 1 } })
        .threshold(128)
        .toColourspace("b-w")
        .png()
        .toBuffer();
      writeImageBuffer(output, bytes, { atomic: true });
    });
}
