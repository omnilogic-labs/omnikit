// install.sh keeps Claude Code's cached copy of the plugin the same as the
// clone. Runs the real claude CLI (its plugin commands need no login) against a
// throwaway copy of this repo, with a temporary HOME and CLAUDE_CONFIG_DIR.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASH, shellCommand } from "./bash";
import { copyCheckout } from "../scripts/verify-worktree";

const REPO = join(import.meta.dir, "..");
const HAS_CLAUDE = Bun.spawnSync([BASH, "-c", "command -v claude"]).exitCode === 0;

function run(cmd: string[], cwd: string, env: Record<string, string>) {
  const r = Bun.spawnSync(cmd, { cwd, env: { ...env } });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

function suite(kit: string) {
  const plugin = kit ? `logic-fm-${kit}` : "logic-fm";
  const kitArgs = kit ? ["--kit", kit] : [];
  let root = "";
  let clone = "";
  let env: Record<string, string> = {};
  let cache = "";
  let edited = "";
  let editedContents = "";

  const install = (...args: string[]) =>
    run([BASH, "install.sh", "--claude", ...kitArgs, ...args], clone, env);
  const cachePath = () => {
    const j = JSON.parse(
      readFileSync(join(env.CLAUDE_CONFIG_DIR, "plugins/installed_plugins.json"), "utf8")
    );
    return j.plugins[`${plugin}@omnikit`][0].installPath as string;
  };

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "install-cache-test-")));
    clone = join(root, "clone");
    copyCheckout(REPO, clone);
    const home = join(root, "home");
    mkdirSync(home);
    env = {
      PATH: process.env.PATH ?? "",
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      TMPDIR: tmpdir(),
      ...(process.platform === "win32" ? { MSYS2_ARG_CONV_EXCL: "*", MSYS_NO_PATHCONV: "1" } : {}),
    };
    const first = install("--no-deps", "--agents", "--agy");
    expect(first.code).toBe(0);
    cache = cachePath();
    // Edit a file in the plugin tree without bumping the version.
    edited = kit ? "skills/plain-writing/SKILL.md" : "hooks/mail.ts";
    const source = kit ? join(clone, "src", edited) : join(clone, "plugins", plugin, edited);
    appendFileSync(source, "\n// edited\n");
    if (kit) expect(run([process.execPath, "run", "build"], clone, env).code).toBe(0);
    editedContents = readFileSync(join(clone, "plugins", plugin, edited), "utf8");
  }, 120_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("hook files are installed in the selected profile only for the full kit", () => {
    const files = [
      join(env.HOME, ".codex/hooks.json"),
      join(env.HOME, ".gemini/config/hooks.json"),
    ];
    for (const file of files) {
      if (kit) expect(existsSync(file)).toBe(false);
      else expect(readFileSync(file, "utf8")).toContain(" hook start --host ");
    }
  });

  test("--check reports the stale cache and exits 1", () => {
    const r = install("--check");
    expect(r.code).toBe(1);
    const expectedPath =
      process.platform === "win32"
        ? run([BASH, "-c", 'cygpath -u "$1"', "_", cache], clone, env).out.trimEnd()
        : cache;
    expect(r.out.split("\n")).toContain(`stale-cache\t${expectedPath}`);
  }, 60_000);

  test("--dry-run prints the refresh and changes nothing", () => {
    const before = readFileSync(join(cache, edited), "utf8");
    const r = install("--dry-run", "--no-deps");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`claude plugin uninstall --keep-data -s user ${plugin}@omnikit`);
    expect(r.out).toContain(`claude plugin install -s user ${plugin}@omnikit`);
    expect(readFileSync(join(cache, edited), "utf8")).toBe(before);
  }, 60_000);

  test("an install refreshes the cache, --check passes, and a re-run leaves it alone", () => {
    expect(install("--no-deps").code).toBe(0);
    expect(cachePath()).toBe(cache);
    expect(readFileSync(join(cache, edited), "utf8")).toBe(editedContents);
    const check = install("--check");
    expect(check.out).not.toContain("stale-cache");
    expect(check.code).toBe(0);
    const inode = statSync(cache).ino;
    expect(install("--no-deps").code).toBe(0);
    expect(statSync(cache).ino).toBe(inode);
    const list = JSON.parse(
      run(shellCommand("claude", "plugin", "list", "--json"), clone, env).out
    );
    expect(list.find((p: { id: string }) => p.id === `${plugin}@omnikit`)?.enabled).toBe(true);
  }, 120_000);
}

describe.skipIf(!HAS_CLAUDE)("install.sh refreshes the Claude Code plugin cache", () => suite(""));
describe.skipIf(!HAS_CLAUDE)("install.sh --kit essentials refreshes its plugin cache", () =>
  suite("essentials")
);
