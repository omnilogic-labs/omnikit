/**
 * Google GenAI client setup for imagen CLI.
 *
 * Self-contained wrapper around @google/genai with env validation,
 * shared model constants, and structured output helpers.
 */

import { Background, GoogleGenAI, type ImageConfig, type Part } from "@google/genai";
import { log } from "./log";
import { IMAGE_MODELS, imageShapeError, type ImageModel } from "./models";

export { Background, type ImageConfig, type Part };

export function getGoogleAI(apiVersion?: string, timeout?: number): GoogleGenAI {
  // GEMINI_API_KEY is the current name; GOOGLE_API_KEY kept as a fallback.
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    console.error("Missing required environment variable: GEMINI_API_KEY");
    process.exit(1);
  }
  return new GoogleGenAI(
    apiVersion ? { apiKey, httpOptions: { apiVersion, timeout } } : { apiKey }
  );
}

/**
 * Native transparent backgrounds.
 *
 * Route that works (probed live 2026-12-08 on @google/genai 3.8.0, which types
 * the field): generateContent with config.imageConfig.background =
 * Background.TRANSPARENT, sent to the v1beta API. The SDK's default API
 * version rejects the field ("Unknown name \"background\" at
 * 'generation_config.image_config'"); v1beta returns an RGBA PNG with alpha 0
 * at the corners and 255 on the subject, for text-only prompts and for edits
 * of an input image. The Interactions API (response_format.background) was not
 * needed.
 *
 * Sources:
 * https://aistudio.google.com/docs/models/gemini-nano-banana-3
 * https://aistudio.google.com/docs/image-generation
 */
export const TRANSPARENT_API_VERSION = "v1beta";

/** Client for an image call: v1beta when the config asks for a background. */
export function getImageAI(imageConfig?: ImageConfig): GoogleGenAI {
  return getGoogleAI(imageConfig?.background ? TRANSPARENT_API_VERSION : undefined);
}

/**
 * Gemini 3.8 Flash, the text model behind anything that has to answer in words
 * or JSON.
 *
 * The image models cannot do it. They accept responseMimeType and
 * responseSchema without complaint, then reply with a single inlineData image
 * part and no text at all, which is what used to abort a judged run.
 */
export const VISION_MODEL = "gemini-3.8-flash";

/**
 * Image-only models, which answer with a picture whatever the config asks for:
 * every entry in the image model table, plus any "-image" or "nano-banana" id.
 */
export function isImageOnlyModel(model: string): boolean {
  return (
    IMAGE_MODELS.some((m) => m.id === model) ||
    model.includes("-image") ||
    model.includes("nano-banana")
  );
}

export interface ImageShapeOpts {
  aspect?: string;
  size?: string;
  /** Ask for a transparent background; callers gate it on the model first. */
  transparent?: boolean;
}

/**
 * Build the `imageConfig` block for a generateContent image call.
 *
 * Returns undefined when no flag is set, so the model's own defaults are left
 * alone (background "auto" included). Values the chosen model does not support
 * exit rather than fall through: a typo'd aspect ratio would otherwise be
 * silently ignored and hand back a 1K square.
 */
export function buildImageConfig(opts: ImageShapeOpts, model: ImageModel): ImageConfig | undefined {
  const error = imageShapeError(model, opts);
  if (error) {
    console.error(error);
    process.exit(1);
  }
  const config: ImageConfig = {};
  if (opts.aspect !== undefined) config.aspectRatio = opts.aspect;
  if (opts.size !== undefined) config.imageSize = opts.size;
  if (opts.transparent) config.background = Background.TRANSPARENT;
  return Object.keys(config).length ? config : undefined;
}

/**
 * Extract the first image part from a Gemini response as a base64 buffer.
 * Returns null if the response contains no image data.
 */
export function extractImageFromResponse(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  response: any
): Buffer | null {
  const parts = response?.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    if (part?.inlineData?.data) {
      return Buffer.from(part.inlineData.data, "base64");
    }
  }
  return null;
}

/**
 * Extract text from a Gemini response.
 * Returns null if no text content found.
 */
export function extractTextFromResponse(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  response: any
): string | null {
  const text = response.candidates?.[0]?.content?.parts
    ?.filter((p: Part) => p.text)
    .map((p: Part) => p.text)
    .join("\n");
  return text || null;
}

/**
 * Generate structured JSON output from Gemini using a JSON schema.
 * Guarantees the response conforms to the provided schema.
 */
export async function generateStructuredContent<T>(
  model: string,
  parts: Part[],
  jsonSchema: object
): Promise<T> {
  const ai = getGoogleAI();
  // Send the request to a text model even when the caller named an image one:
  // the schema is ignored by the image models, and an image comes back instead.
  const textModel = isImageOnlyModel(model) ? VISION_MODEL : model;
  if (textModel !== model) {
    log.dim(`${model} cannot return JSON, asking ${textModel} instead`);
  }

  const response = await ai.models.generateContent({
    model: textModel,
    contents: [{ role: "user", parts }],
    config: {
      responseMimeType: "application/json",
      responseSchema: jsonSchema as never,
    },
  });

  const text = extractTextFromResponse(response);
  if (!text) {
    const reason = response.candidates?.[0]?.finishReason;
    throw new Error(
      `No text in ${textModel} response${reason ? ` (finishReason: ${reason})` : ""}`
    );
  }
  return JSON.parse(text) as T;
}

/**
 * Judge an image against criteria and return a score.
 * Always uses the Flash text model: it reads images and can return JSON.
 */
export async function judgeImage(
  imagePath: string,
  criteria: string,
  loadImage: (path: string) => { base64: string; mimeType: string }
): Promise<{ score: number; reasoning: string }> {
  const { base64, mimeType } = loadImage(imagePath);
  return generateStructuredContent<{ score: number; reasoning: string }>(
    VISION_MODEL,
    [
      { inlineData: { data: base64, mimeType } },
      {
        text: `Rate this image on a scale of 1-10 based on the following criteria: ${criteria}\n\nBe critical and specific in your reasoning.`,
      },
    ],
    {
      type: "object",
      properties: {
        score: { type: "number", description: "Score from 1-10" },
        reasoning: {
          type: "string",
          description: "Brief explanation of the score",
        },
      },
      required: ["score", "reasoning"],
    }
  );
}
