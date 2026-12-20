import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveBash } from "../scripts/run-bash";
import { parseVerifyWorktreeArgs } from "../scripts/verify-worktree";

const tmps: string[] = [];
const tmpDir = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "omnikit-verify-wt-test-")));
  tmps.push(d);
  return d;
};

afterAll(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

describe("resolveBash", () => {
  test("returns bare bash on non-win32 platforms", () => {
    expect(resolveBash({}, "linux")).toBe("bash");
    expect(resolveBash({}, "darwin")).toBe("bash");
  });

  test("prefers Git/bin/bash.exe over usr/bin and x86 on win32", () => {
    const pf = tmpDir();
    const pf86 = tmpDir();
    const binBash = join(pf, "Git/bin/bash.exe");
    const usrBash = join(pf, "Git/usr/bin/bash.exe");
    const x86Bash = join(pf86, "Git/bin/bash.exe");

    mkdirSync(join(pf, "Git/usr/bin"), { recursive: true });
    writeFileSync(usrBash, "");
    mkdirSync(join(pf86, "Git/bin"), { recursive: true });
    writeFileSync(x86Bash, "");

    expect(resolveBash({ ProgramFiles: pf, "ProgramFiles(x86)": pf86 }, "win32")).toBe(usrBash);

    mkdirSync(join(pf, "Git/bin"), { recursive: true });
    writeFileSync(binBash, "");

    expect(resolveBash({ ProgramFiles: pf, "ProgramFiles(x86)": pf86 }, "win32")).toBe(binBash);
  });

  test("falls back to x86 Git Bash and then bare bash on win32", () => {
    const pf = tmpDir();
    const pf86 = tmpDir();

    expect(resolveBash({ ProgramFiles: pf, "ProgramFiles(x86)": pf86 }, "win32")).toBe("bash");

    const x86Bash = join(pf86, "Git/bin/bash.exe");
    mkdirSync(join(pf86, "Git/bin"), { recursive: true });
    writeFileSync(x86Bash, "");

    expect(resolveBash({ ProgramFiles: pf, "ProgramFiles(x86)": pf86 }, "win32")).toBe(x86Bash);
  });
});

describe("parseVerifyWorktreeArgs", () => {
  test("uses defaultBash when argv is empty", () => {
    expect(parseVerifyWorktreeArgs([], "/git/bin/bash.exe")).toEqual({
      bash: "/git/bin/bash.exe",
      args: [],
    });
  });

  test("uses defaultBash when argv starts with a flag", () => {
    expect(parseVerifyWorktreeArgs(["--kit", "essentials"], "/git/bin/bash.exe")).toEqual({
      bash: "/git/bin/bash.exe",
      args: ["--kit", "essentials"],
    });
  });

  test("uses explicit bash path when first arg is not a flag", () => {
    expect(
      parseVerifyWorktreeArgs(["C:/Custom/bash.exe", "--kit", "essentials"], "/default/bash")
    ).toEqual({
      bash: "C:/Custom/bash.exe",
      args: ["--kit", "essentials"],
    });
  });
});
