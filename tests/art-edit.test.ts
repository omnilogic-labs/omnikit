import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import sharp from "sharp";
import { readEditRequest } from "../plugins/logic-fm/skills/artistic-vision/scripts/edit-request";
import {
  readEditSession,
  withEditSession,
  writeEditSession,
} from "../plugins/logic-fm/skills/artistic-vision/scripts/edit-session";
import { maskBaseDimensions, readHardMask } from "../plugins/logic-fm/skills/artistic-vision/scripts/mask";
import { writeFileAtomically } from "../plugins/logic-fm/skills/artistic-vision/scripts/files";
import { DEFAULT_IMAGE_MODEL } from "../plugins/logic-fm/skills/artistic-vision/scripts/models";

const ENTRY = join(import.meta.dir, "../plugins/logic-fm/skills/artistic-vision/scripts/index.ts");
const directories: string[] = [];

function scratch(): string {
  const path = mkdtempSync(join(tmpdir(), "art-edit-test-"));
  directories.push(path);
  return path;
}

afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

function art(...args: string[]) {
  return Bun.spawnSync(["bun", ENTRY, ...args], {
    env: { ...process.env, GEMINI_API_KEY: "", GOOGLE_API_KEY: "" },
  });
}

test.skipIf(process.platform !== "win32")(
  "Git Bash launches art with path conversion disabled",
  async () => {
    const image = join(scratch(), "photo with spaces.png");
    await sharp({ create: { width: 3, height: 2, channels: 3, background: "white" } })
      .png()
      .toFile(image);
    const bash = join(process.env.ProgramFiles ?? "C:/Program Files", "Git/bin/bash.exe");
    const launcher = join(import.meta.dir, "../plugins/logic-fm/skills/artistic-vision/bin/art");
    const env = { ...process.env };
    delete env.MSYS_NO_PATHCONV;
    delete env.MSYS2_ARG_CONV_EXCL;
    for (const setting of [{ MSYS_NO_PATHCONV: "1" }, { MSYS2_ARG_CONV_EXCL: "*" }]) {
      const result = Bun.spawnSync([bash, launcher, "info", image], {
        env: { ...env, ...setting },
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).toContain("Dimensions: 3x2");
    }
  }
);

test("accepts binary grayscale and RGB masks and checks dimensions and pixel values", async () => {
  const dir = scratch();
  const raw = { width: 2, height: 1, channels: 1 } as const;
  const mono = await sharp(Buffer.from([0, 255]), { raw })
    .toColourspace("b-w")
    .png()
    .toBuffer();
  const gray = await sharp(Buffer.from([0, 127]), { raw })
    .toColourspace("b-w")
    .png()
    .toBuffer();
  const black = await sharp(Buffer.from([0, 0]), { raw })
    .toColourspace("b-w")
    .png()
    .toBuffer();
  const rgb = await sharp(mono).toColourspace("srgb").png().toBuffer();
  const colored = await sharp(Buffer.from([0, 0, 0, 255, 0, 0]), {
    raw: { ...raw, channels: 3 },
  })
    .png()
    .toBuffer();
  for (const [name, bytes] of Object.entries({ mono, gray, black, rgb, colored })) {
    writeFileSync(join(dir, `${name}.png`), bytes);
  }
  const valid = { width: 2, height: 1 };
  expect(await readHardMask(join(dir, "mono.png"), valid)).toEqual(mono);
  expect(await readHardMask(join(dir, "rgb.png"), valid)).toEqual(rgb);
  await expect(readHardMask(join(dir, "mono.png"), { width: 1, height: 2 })).rejects.toThrow(
    "upright base"
  );
  await expect(readHardMask(join(dir, "gray.png"), valid)).rejects.toThrow("only black");
  await expect(readHardMask(join(dir, "colored.png"), valid)).rejects.toThrow("only black");
  await expect(readHardMask(join(dir, "black.png"), valid)).rejects.toThrow("no white pixels");
});

test("masked edits validate lossless encoding and base limits before requesting a key", async () => {
  const dir = scratch();
  const base = join(dir, "base.png");
  const mask = join(dir, "mask.png");
  const output = join(dir, "edited.png");
  const dims = { width: 512, height: 512, channels: 3, background: "white" } as const;
  await sharp({ create: dims }).png().toFile(base);
  await sharp({ create: dims }).jpeg().toFile(mask);
  const result = art("edit", base, output, "edit", "--mask", mask);
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("lossless PNG");
  expect(result.stderr.toString()).not.toContain("GEMINI_API_KEY");

  const oversized = await sharp({ create: { ...dims, width: 2049, height: 2048 } })
    .png()
    .toBuffer();
  const undersized = await sharp({ create: { ...dims, height: 511 } })
    .png()
    .toBuffer();
  const transparent = await sharp({ create: { ...dims, channels: 4, background: "transparent" } })
    .png()
    .toBuffer();
  await expect(maskBaseDimensions(oversized)).rejects.toThrow("2048²");
  await expect(maskBaseDimensions(undersized)).rejects.toThrow("512²");
  await expect(maskBaseDimensions(transparent)).rejects.toThrow("opaque base");
});

test("requests resolve image and mask paths relative to the JSON and honor region order", () => {
  const dir = scratch();
  const path = join(dir, "request.json");
  const single = { image: "photo.jpg", mask: "default.png", prompt: "one" };
  const regions = [
    { mask: "z.png", prompt: "two" },
    { mask: "a.png", prompt: "three" },
  ];
  writeFileSync(path, JSON.stringify({ ...single, regions }));
  expect(readEditRequest(path)).toEqual({
    input: join(dir, "photo.jpg"),
    output: join(dir, "photo.edited.png"),
    regions: regions.map(({ mask, prompt }) => ({ mask: join(dir, mask), prompt })),
    requestMask: join(dir, "default.png"),
  });
  writeFileSync(path, JSON.stringify({ ...single, regions: [] }));
  expect(readEditRequest(path, "override.png").regions).toEqual([
    { mask: join(dir, "default.png"), prompt: "one" },
  ]);
});

test("session status works without a key and overlapping writers leave the current turn intact", async () => {
  const dir = scratch();
  const path = join(dir, "session.json");
  const state = {
    version: 1 as const,
    model: "test-model",
    interactionId: "previous-interaction",
    turn: 1,
    output: join(dir, "turn-1.png"),
  };
  await withEditSession(path, async () => {
    writeEditSession(path, state);
    await expect(withEditSession(path, async () => {})).rejects.toThrow("is locked");
    expect(readEditSession(path)).toEqual(state);
  });
  expect(existsSync(`${path}.lock`)).toBe(false);
  const result = art("edit", "--session", path, "--status", "--json");
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString())).toEqual(state);
});

test("mask and edit reject aliases of input files before calling Gemini", () => {
  const dir = scratch();
  const base = join(dir, "Photo.png");
  const hard = join(dir, "hard.png");
  const symbolic = join(dir, "symbolic.png");
  const mask = join(dir, "mask.png");
  writeFileSync(base, "untouched base");
  writeFileSync(mask, "untouched mask");
  linkSync(base, hard);
  symlinkSync(mask, symbolic, "file");

  const aliases = [hard, ...(process.platform === "win32" ? [join(dir, "photo.png")] : [])];
  for (const output of aliases) {
    const result = art("mask", base, output, "region");
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("different path from the base image");
  }
  const result = art("edit", base, symbolic, "region", "--mask", mask);
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("different path from its inputs");
  expect(readFileSync(base, "utf8")).toBe("untouched base");
  expect(readFileSync(mask, "utf8")).toBe("untouched mask");

  writeFileAtomically(hard, "new hard link entry");
  writeFileAtomically(symbolic, "new symbolic link entry");
  expect(readFileSync(hard, "utf8")).toBe("new hard link entry");
  expect(readFileSync(symbolic, "utf8")).toBe("new symbolic link entry");
  expect(readFileSync(base, "utf8")).toBe("untouched base");
  expect(readFileSync(mask, "utf8")).toBe("untouched mask");
});

test("multi-region requests protect the top-level mask as well as the per-region masks", () => {
  const dir = scratch();
  const path = join(dir, "request.json");
  const union = join(dir, "union.png");
  writeFileSync(union, "union mask");
  writeFileSync(
    path,
    JSON.stringify({
      image: "base.png",
      mask: "union.png",
      prompt: "fallback",
      regions: [
        { mask: "one.png", prompt: "one" },
        { mask: "two.png", prompt: "two" },
      ],
    })
  );
  const result = art("edit", "--request", path, "--out", union);
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("different path from its inputs");
  expect(readFileSync(union, "utf8")).toBe("union mask");
});

test("session failures release the lock and reject the lock path as an output", () => {
  const dir = scratch();
  const input = join(dir, "photo.png");
  const output = join(dir, "edited.png");
  const path = join(dir, "edit.json");
  const lock = `${path}.lock`;
  writeFileSync(input, "fixture");
  const failures = [
    { out: output, flags: [], message: "GEMINI_API_KEY" },
    { out: output, flags: ["--model", "unknown"], message: "Unknown image model" },
    { out: output, flags: ["--size", "1px"], message: "does not support --size" },
    { out: lock, flags: [], message: "session lock" },
  ];
  for (const { out, flags, message } of failures) {
    const result = art("edit", input, out, "region", "--session", path, ...flags);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(message);
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(out)).toBe(false);
  }
});

test("session links cannot bypass a lock or split committed history", async () => {
  const dir = scratch();
  const path = join(dir, "session.json");
  const symbolic = join(dir, "symbolic.json");
  const hard = join(dir, "hard.json");
  const output = join(dir, "next.png");
  const state = {
    version: 1 as const,
    model: DEFAULT_IMAGE_MODEL,
    interactionId: "completed-turn",
    turn: 1,
    output: join(dir, "turn-1.png"),
  };
  writeEditSession(path, state);
  const recorded = readFileSync(path, "utf8");

  await withEditSession(path, async () => {
    symlinkSync(path, symbolic, "file");
    linkSync(path, hard);
    for (const alias of [symbolic, hard]) {
      const result = art("edit", "--session", alias, "--out", output, "--prompt", "Continue");
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain("no symbolic or hard links");
      expect(existsSync(`${alias}.lock`)).toBe(false);
      expect(readFileSync(alias, "utf8")).toBe(recorded);
    }
  });
  rmSync(symbolic);
  rmSync(hard);

  const retry = art("edit", "--session", path, "--out", output, "--prompt", "Continue");
  expect(retry.exitCode).toBe(1);
  expect(retry.stderr.toString()).toContain("GEMINI_API_KEY");
  expect(readEditSession(path)).toEqual(state);
  expect(existsSync(`${path}.lock`)).toBe(false);
  expect(existsSync(output)).toBe(false);
});
