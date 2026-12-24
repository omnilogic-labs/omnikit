import { describe, expect, test } from "bun:test";
import { join } from "path";
import {
  DEFAULT_IMAGE_MODEL,
  IMAGE_MODELS,
  findImageModel,
  imageShapeError,
} from "../plugins/logic-fm/skills/artistic-vision/scripts/models";

const ENTRY = join(import.meta.dir, "../plugins/logic-fm/skills/artistic-vision/scripts/index.ts");

function art(...args: string[]) {
  const r = Bun.spawnSync(["bun", ENTRY, ...args], {
    env: { ...process.env, GEMINI_API_KEY: "", GOOGLE_API_KEY: "" },
  });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

describe("image model table", () => {
  test("default is in the table", () => {
    expect(findImageModel(DEFAULT_IMAGE_MODEL)).toBeDefined();
  });

  test("every entry has a source URL", () => {
    for (const m of IMAGE_MODELS) {
      expect(m.sources.length).toBeGreaterThan(0);
      for (const u of m.sources) expect(u).toMatch(/^https:\/\//);
    }
  });

  test("8K is accepted by Nano Banana 3 and rejected by 2.1", () => {
    expect(imageShapeError(findImageModel("gemini-nano-banana-3")!, { size: "8K" })).toBeNull();
    expect(imageShapeError(findImageModel("gemini-nano-banana-2.1")!, { size: "8K" })).toContain(
      "gemini-nano-banana-2.1"
    );
  });
});

describe("art CLI", () => {
  test("unknown model exits non-zero and lists known ones", () => {
    const r = art("generate", "/tmp/art-models-x.png", "test", "--model", "nope");
    expect(r.code).not.toBe(0);
    for (const m of IMAGE_MODELS) expect(r.err).toContain(m.id);
  });

  test("unsupported size exits non-zero before any API call", () => {
    const r = art(
      "generate",
      "/tmp/art-models-x.png",
      "test",
      "--model",
      "gemini-nano-banana-2.1",
      "--size",
      "8K"
    );
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("gemini-nano-banana-2.1");
    expect(r.err).toContain("1K, 2K, 4K");
  });

  test("models --json parses and marks the default", () => {
    const r = art("models", "--json");
    expect(r.code).toBe(0);
    const rows = JSON.parse(r.out);
    expect(rows.find((m: { default: boolean }) => m.default).id).toBe(DEFAULT_IMAGE_MODEL);
  });

  test("--transparent with a model that lacks it exits non-zero before any API call", () => {
    const r = art(
      "generate",
      "/tmp/art-models-x.png",
      "test",
      "--transparent",
      "--model",
      "gemini-nano-banana-2.1"
    );
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("gemini-nano-banana-2.1");
    // GEMINI_API_KEY is blanked, so reaching the API would fail on the key instead.
    expect(r.err).not.toContain("GEMINI_API_KEY");
  });

  test("--transparent with a non-PNG output exits non-zero before any API call", () => {
    const r = art(
      "edit",
      "/tmp/art-models-in.png",
      "/tmp/art-models-x.jpg",
      "test",
      "--transparent"
    );
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("/tmp/art-models-x.jpg");
    expect(r.err).not.toContain("GEMINI_API_KEY");
  });

  test("models --json marks Nano Banana 3 as able to render transparency", () => {
    const rows = JSON.parse(art("models", "--json").out);
    const nb3 = rows.find((m: { id: string }) => m.id === "gemini-nano-banana-3");
    expect(nb3.transparentBackground).toBe(true);
  });
});
