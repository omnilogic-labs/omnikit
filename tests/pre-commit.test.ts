// .githooks/pre-commit: a commit that edits generated trees needs a source
// change beside it, and stale generated trees are refused. Runs the hook in a
// stand-in repo whose build lists one generated tree and whose build:check
// passes unless a STALE file exists.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOOK = join(import.meta.dir, "../.githooks/pre-commit");
const BASH =
  process.platform === "win32"
    ? join(process.env.ProgramFiles ?? "C:/Program Files", "Git/bin/bash.exe")
    : "bash";

let repo: string;

function git(...args: string[]) {
  const r = Bun.spawnSync(["git", "-C", repo, ...args]);
  if (r.exitCode !== 0) throw Error(`git ${args[0]}: ${r.stderr}`);
}

function write(path: string, text: string) {
  mkdirSync(join(repo, path, ".."), { recursive: true });
  writeFileSync(join(repo, path), text);
}

function hook() {
  const r = Bun.spawnSync([BASH, HOOK], { cwd: repo });
  return { code: r.exitCode, err: r.stderr.toString() };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "pre-commit-test-"));
  git("init", "-q");
  write(
    "scripts/build/build.ts",
    'export const committedDirs = () => ["plugins/logic-fm/skills", "skills"];\n'
  );
  write(
    "package.json",
    JSON.stringify({
      scripts: {
        "build:check": "bun -e \"process.exit(require('fs').existsSync('STALE') ? 1 : 0)\"",
      },
    })
  );
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base", "--no-verify");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

test("an edit to a generated tree alone is refused", () => {
  write("plugins/logic-fm/skills/coordinator/SKILL.md", "hand edit\n");
  git("add", "-A");
  const r = hook();
  expect(r.code).toBe(1);
  expect(r.err).toContain("  plugins/logic-fm/skills/coordinator/SKILL.md\n");
  expect(r.err).toContain("edit src/, run bun run build, and stage both");
});

test("a generated edit beside its source change passes, and so does a plain edit", () => {
  write("src/skills/coordinator/SKILL.md", "source\n");
  write("plugins/logic-fm/skills/coordinator/SKILL.md", "built\n");
  git("add", "-A");
  expect(hook().code).toBe(0);
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x", "--no-verify");
  // A later commit with no generated change needs no source change.
  write("README.md", "docs\n");
  git("add", "-A");
  expect(hook().code).toBe(0);
});

test("stale generated trees are refused", () => {
  write("STALE", "");
  write("README.md", "docs\n");
  git("add", "README.md");
  const r = hook();
  expect(r.code).toBe(1);
  expect(r.err).toContain("generated trees are stale");
});
