/**
 * The table of image models `art` can use, and the lookups over it.
 *
 * generate, edit and extract take their default model and their flag
 * validation from here. To switch the default, change DEFAULT_IMAGE_MODEL. To
 * add a model, add one entry. To track a new capability, add one field to
 * ImageModel and fill it in for every entry.
 */

import { Command } from "commander";

export const EDIT_THINKING_LEVELS = ["minimal", "medium", "high"] as const;
export type EditThinkingLevel = (typeof EDIT_THINKING_LEVELS)[number];

export interface ImageModel {
  /** API model id, sent as `model`. */
  id: string;
  /** Short name accepted by --model alongside the id. */
  nickname: string;
  /** Accepted ImageConfig.imageSize values. Uppercase K is required. */
  sizes: readonly string[];
  /** Accepted ImageConfig.aspectRatio values. */
  aspectRatios: readonly string[];
  /** Accepts an input image, so `edit` and `extract` work. */
  edit: boolean;
  /**
   * Can render a real alpha channel itself (imageConfig.background), so
   * `--transparent` on generate and edit, and extract's native route, work.
   */
  transparentBackground: boolean;
  /** Accepts native base image and binary mask annotations. */
  hardMask: boolean;
  /** Thinking levels exposed by `art edit`. */
  editThinkingLevels: readonly EditThinkingLevel[];
  /** Where the capabilities above came from. */
  sources: readonly string[];
}

// Taken from the API's own rejection message, not the SDK's ImageConfig
// typedoc, which omits several of them.
const ASPECTS_14 = [
  "1:1",
  "1:4",
  "1:8",
  "4:1",
  "8:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9",
] as const;

export const IMAGE_MODELS: readonly ImageModel[] = [
  {
    id: "gemini-nano-banana-3",
    nickname: "nano-banana-3",
    // The API also lists 512, but this model rejects it. 8K was confirmed live.
    sizes: ["1K", "2K", "4K", "8K"],
    aspectRatios: ASPECTS_14,
    edit: true,
    // Confirmed live 2026-12-08: imageConfig.background TRANSPARENT on v1beta
    // returned RGBA PNGs with alpha 0 to 255, for both generate and edit.
    transparentBackground: true,
    hardMask: true,
    editThinkingLevels: EDIT_THINKING_LEVELS,
    sources: [
      "https://aistudio.google.com/docs/models/gemini-nano-banana-3",
      "https://aistudio.google.com/docs/image-generation",
    ],
  },
  {
    id: "gemini-nano-banana-2.1",
    nickname: "nano-banana-2.1",
    // Rejects 512 as well. Values are those art used before it moved to Nano Banana 3.
    sizes: ["1K", "2K", "4K"],
    aspectRatios: ASPECTS_14,
    edit: true,
    transparentBackground: false,
    hardMask: false,
    editThinkingLevels: [],
    sources: [
      "https://aistudio.google.com/docs/models",
      "https://aistudio.google.com/docs/image-generation",
    ],
  },
];

/** The entry generate, edit and extract use when --model is not given. */
export const DEFAULT_IMAGE_MODEL = "gemini-nano-banana-3";

/** Find a model by id or nickname. */
export function findImageModel(idOrNickname: string): ImageModel | undefined {
  return IMAGE_MODELS.find((m) => m.id === idOrNickname || m.nickname === idOrNickname);
}

/** Message for an unknown --model value, listing what is known. */
export function unknownModelMessage(input: string): string {
  const known = IMAGE_MODELS.map((m) => `${m.id} (${m.nickname})`).join(", ");
  return `Unknown image model "${input}". Known models: ${known}`;
}

/** The chosen model, or the default. Exits 1 when the name is not in the table. */
export function resolveImageModel(input?: string): ImageModel {
  const model = findImageModel(input ?? DEFAULT_IMAGE_MODEL);
  if (!model) {
    console.error(unknownModelMessage(input ?? DEFAULT_IMAGE_MODEL));
    process.exit(1);
  }
  return model;
}

/** Exits 1 when the model cannot take an input image. */
export function requireEditModel(model: ImageModel, command: string): void {
  if (!model.edit) {
    console.error(`Model ${model.id} does not accept an input image, so it cannot run ${command}.`);
    process.exit(1);
  }
}

/** Exits 1 when the model cannot render a transparent background itself. */
export function requireTransparentModel(model: ImageModel, command: string): void {
  if (!model.transparentBackground) {
    console.error(
      `Model ${model.id} cannot render a transparent background, so ${command} --transparent is not available with it. ` +
        "Use `art extract` on its output, or prompt onto solid green and run `art key`."
    );
    process.exit(1);
  }
}

/** Error text for a --aspect or --size the model does not support, or null if fine. */
export function imageShapeError(
  model: ImageModel,
  opts: { aspect?: string; size?: string }
): string | null {
  if (opts.aspect !== undefined && !model.aspectRatios.includes(opts.aspect)) {
    return `Model ${model.id} does not support --aspect "${opts.aspect}". Supported: ${model.aspectRatios.join(", ")}`;
  }
  if (opts.size !== undefined && !model.sizes.includes(opts.size)) {
    return `Model ${model.id} does not support --size "${opts.size}". Supported: ${model.sizes.join(", ")}`;
  }
  return null;
}

export function registerModels(program: Command): void {
  program
    .command("models")
    .description("List the image models generate, edit and extract can use (no API call)")
    .option("--json", "Print the table as JSON")
    .action((opts: { json?: boolean }) => {
      if (opts.json) {
        const rows = IMAGE_MODELS.map((m) => ({ ...m, default: m.id === DEFAULT_IMAGE_MODEL }));
        console.log(JSON.stringify(rows, null, 2));
        return;
      }
      for (const m of IMAGE_MODELS) {
        const mark = m.id === DEFAULT_IMAGE_MODEL ? " (default)" : "";
        console.log(`${m.id}${mark}`);
        console.log(`  nickname:    ${m.nickname}`);
        console.log(`  sizes:       ${m.sizes.join(" ")}`);
        console.log(`  aspects:     ${m.aspectRatios.join(" ")}`);
        console.log(`  edit:        ${m.edit ? "yes" : "no"}`);
        console.log(`  transparent: ${m.transparentBackground ? "yes" : "no"}`);
        console.log(`  hard mask:   ${m.hardMask ? "yes" : "no"}`);
        console.log(`  edit thinking: ${m.editThinkingLevels.join(", ") || "model default"}`);
      }
    });
}
