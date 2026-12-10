import { readFileSync } from "fs";
import { dirname, extname, resolve } from "path";

export type EditRegion = { mask?: string; prompt: string };

export interface EditPlan {
  input?: string;
  output: string;
  regions: EditRegion[];
  requestMask?: string;
}

export function readEditRequest(path: string, output?: string): EditPlan {
  const directory = dirname(resolve(path));
  const request = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  if (typeof request?.image !== "string" || !request.image.trim()) {
    throw new Error("The edit request needs an image path.");
  }
  const input = resolve(directory, request.image);
  function region(value: unknown, label: string): EditRegion {
    const { mask, prompt } = (value ?? {}) as Record<string, unknown>;
    if (typeof mask !== "string" || !mask.trim() || typeof prompt !== "string" || !prompt.trim()) {
      throw new Error(`${label} needs a mask path and a prompt.`);
    }
    return { mask: resolve(directory, mask), prompt };
  }
  const fallback = region(request, "The edit request");
  if (request.regions !== undefined && !Array.isArray(request.regions)) {
    throw new Error("The edit request's regions field must be an array.");
  }
  const regions: EditRegion[] = request.regions?.length
    ? request.regions.map((entry: unknown, i: number) => region(entry, `Region ${i + 1}`))
    : [fallback];
  const extension = extname(input);
  return {
    input,
    output: output ?? `${input.slice(0, input.length - extension.length)}.edited.png`,
    regions,
    requestMask: fallback.mask,
  };
}
