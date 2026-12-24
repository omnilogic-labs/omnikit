/**
 * Imagen diff subcommand: how much two images differ, measured with sharp, and
 * a list of what changed, from Gemini.
 */

import { Command } from "commander";
import sharp from "sharp";
import { VISION_MODEL, generateStructuredContent, type Part } from "./google";
import { log } from "./log";
import { loadImageAsBase64 } from "./util";

interface DiffChange {
  category: "layout" | "color" | "content" | "style" | "size";
  description: string;
}

interface AIDiff {
  changes: DiffChange[];
  summary: string;
}

const DIFF_SCHEMA = {
  type: "object",
  properties: {
    changes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          category: {
            type: "string",
            enum: ["layout", "color", "content", "style", "size"],
          },
          description: { type: "string" },
        },
        required: ["category", "description"],
      },
    },
    summary: { type: "string", description: "One-sentence summary of changes" },
  },
  required: ["changes", "summary"],
};

async function pixelDiff(image1: string, image2: string): Promise<number> {
  // Resize both to same dimensions for comparison
  const size = 256;
  const buf1 = await sharp(image1).resize(size, size, { fit: "fill" }).raw().toBuffer();
  const buf2 = await sharp(image2).resize(size, size, { fit: "fill" }).raw().toBuffer();

  const len = Math.min(buf1.length, buf2.length);
  let diffPixels = 0;
  const totalPixels = size * size;
  const threshold = 30; // Ignore minor color differences

  for (let i = 0; i < len; i += 3) {
    const dr = Math.abs(buf1[i] - buf2[i]);
    const dg = Math.abs(buf1[i + 1] - buf2[i + 1]);
    const db = Math.abs(buf1[i + 2] - buf2[i + 2]);
    if (dr + dg + db > threshold) {
      diffPixels++;
    }
  }

  return Math.round((diffPixels / totalPixels) * 10000) / 100;
}

export function registerDiff(program: Command): void {
  program
    .command("diff")
    .description("Measure how many pixels differ, and list what changed")
    .argument("<image1>", "First image (before)")
    .argument("<image2>", "Second image (after)")
    .option("--model <model>", "Gemini model override")
    .option("--json", "Output structured JSON")
    .action(async (image1: string, image2: string, opts: { model?: string; json?: boolean }) => {
      if (opts.json) log.toStderr();

      const model = opts.model ?? VISION_MODEL;
      log.dim(`Using ${model}`);

      // Local pixel diff
      const pixelDiffPercent = await pixelDiff(image1, image2);

      // AI semantic diff
      const img1 = loadImageAsBase64(image1);
      const img2 = loadImageAsBase64(image2);

      const parts: Part[] = [
        { inlineData: { data: img1.base64, mimeType: img1.mimeType } },
        { inlineData: { data: img2.base64, mimeType: img2.mimeType } },
        {
          text: "Compare these two images (first is 'before', second is 'after'). List every difference between them.",
        },
      ];

      const ai = await generateStructuredContent<AIDiff>(model, parts, DIFF_SCHEMA);

      const result = { ...ai, pixelDiffPercent };

      if (opts.json) {
        console.log(JSON.stringify(result));
        return;
      }

      // Human-readable output
      console.log(`Pixel diff: ${result.pixelDiffPercent}%`);
      console.log(`Summary: ${result.summary}`);

      if (result.changes.length > 0) {
        console.log("\nChanges:");
        for (const c of result.changes) {
          console.log(`  [${c.category}] ${c.description}`);
        }
      }
    });
}
