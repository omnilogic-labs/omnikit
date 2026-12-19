// install.sh keeps Claude Code's cached copy of the plugin the same as the
// clone. Runs the real claude CLI (its plugin commands need no login) against a
// throwaway copy of this repo, with a temporary HOME and CLAUDE_CONFIG_DIR.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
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
      COPILOT_HOME: join(home, ".copilot"),
      TMPDIR: tmpdir(),
      ...(process.platform === "win32" ? { MSYS2_ARG_CONV_EXCL: "*", MSYS_NO_PATHCONV: "1" } : {}),
    };
    const first = install("--no-deps", "--agents", "--agy", "--copilot");
    expect(first.code).toBe(0);
    cache = cachePath();
    // Edit a file in the plugin tree without bumping the version.
    edited = kit ? "skills/plain-writing/SKILL.md" : "lib/delegate.ts";
    const source = kit ? join(clone, "src", edited) : join(clone, "plugins", plugin, edited);
    appendFileSync(source, "\n// edited\n");
    if (kit) expect(run([process.execPath, "run", "build"], clone, env).code).toBe(0);
    editedContents = readFileSync(join(clone, "plugins", plugin, edited), "utf8");
  }, 120_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("install creates no hook files and strips legacy omsg hooks while preserving other hooks", () => {
    const codexHooks = join(env.HOME, ".codex/hooks.json");
    const agyHooks = join(env.HOME, ".gemini/config/hooks.json");
    expect(existsSync(codexHooks)).toBe(false);
    expect(existsSync(agyHooks)).toBe(false);
    if (kit) return;

    // Seed legacy omsg hooks alongside a user custom hook, verify --check flags
    // and --agents --agy install strips only the omsg entries without disturbing Claude cache state.
    mkdirSync(join(env.HOME, ".codex"), { recursive: true });
    mkdirSync(join(env.HOME, ".gemini/config"), { recursive: true });
    writeFileSync(
      codexHooks,
      JSON.stringify({
        hooks: {
          SessionStart: [
            { hooks: [{ type: "command", command: "omsg hook start --host codex", timeout: 10 }] },
            { hooks: [{ type: "command", command: "echo user-hook", timeout: 5 }] },
          ],
        },
      })
    );
    writeFileSync(
      agyHooks,
      JSON.stringify({
        omsg: {
          SessionStart: [
            { type: "command", command: "omsg.cmd hook start --host agy", timeout: 10 },
          ],
        },
      })
    );
    expect(run([BASH, "install.sh", "--agents", "--agy", "--check"], clone, env).code).toBe(1);
    expect(run([BASH, "install.sh", "--agents", "--agy", "--no-deps"], clone, env).code).toBe(0);
    expect(JSON.parse(readFileSync(codexHooks, "utf8"))).toEqual({
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "echo user-hook", timeout: 5 }] }],
      },
    });
    expect(existsSync(agyHooks)).toBe(false);
  }, 60_000);

  test("links Copilot skills and .agent.md files for the kit and passes --check", () => {
    const catalog = kit ? join(clone, "plugins", plugin) : join(clone, "src");
    const expectedSkills = readdirSync(join(catalog, "skills"), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    const expectedAgents = readdirSync(join(catalog, "agents"))
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.replace(/\.md$/, ".agent.md"))
      .sort();
    const skillsDir = join(env.COPILOT_HOME, "skills");
    const agentsDir = join(env.COPILOT_HOME, "agents");
    expect(readdirSync(skillsDir).sort()).toEqual(expectedSkills);
    for (const s of expectedSkills) {
      expect(lstatSync(join(skillsDir, s)).isSymbolicLink()).toBe(true);
    }
    expect(readdirSync(agentsDir).sort()).toEqual(expectedAgents);
    for (const a of expectedAgents) {
      expect(lstatSync(join(agentsDir, a)).isSymbolicLink()).toBe(true);
    }
    const check = run([BASH, "install.sh", "--copilot", ...kitArgs, "--check"], clone, env);
    expect(check.code).toBe(0);
  }, 60_000);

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
