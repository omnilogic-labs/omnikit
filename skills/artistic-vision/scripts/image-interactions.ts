import type { ImageContent, Interactions } from "@google/genai";
import { getGoogleAI } from "./google";
import { loadImageAsBase64 } from "./util";

type ImageRequest = Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming;

export type ImageInput = Interactions.Content[];

export function interactionImage(path: string): ImageContent {
  const { base64, mimeType } = loadImageAsBase64(path);
  return { type: "image", mime_type: mimeType, data: base64 };
}

export function tagImage(image: ImageContent, referenceType: "base_image" | "mask"): ImageContent {
  return { ...image, annotations: [{ type: "image_metadata", reference_type: referenceType }] };
}

export async function createImageInteraction(
  request: ImageRequest
): Promise<{ image: ImageContent & { data: string }; id: string }> {
  const ai = getGoogleAI("v1beta", 300_000);
  const result = await ai.interactions.create(request);
  const content = result.steps.flatMap((step) =>
    step.type === "model_output" ? (step.content ?? []) : []
  );
  for (const item of content) {
    if (item.type === "image" && item.data) {
      return { image: { ...item, data: item.data }, id: result.id };
    }
  }
  const detail = content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join(" ");
  throw new Error(
    `Gemini returned no image (status: ${result.status}).${detail ? ` ${detail}` : ""}`
  );
}
