// install.sh keeps Claude Code's cached copy of the plugin the same as the
// clone. Runs the real claude CLI (its plugin commands need no login) against a
// throwaway copy of this repo, with a temporary HOME and CLAUDE_CONFIG_DIR.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const HAS_CLAUDE = Bun.spawnSync(["sh", "-c", "command -v claude"]).exitCode === 0;

function run(cmd: string[], cwd: string, env: Record<string, string>) {
  const r = Bun.spawnSync(cmd, { cwd, env: { ...env } });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

// A copy of the repo as it stands (tracked and untracked files git does not
// ignore), committed in a fresh git repo, so the marketplace points at it.
function cloneRepo(root: string) {
  const dir = join(root, "clone");
  mkdirSync(dir);
  const files = run(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    REPO,
    process.env as never
  );
  const list = files.out.split("\0").filter((f) => f);
  const cp = Bun.spawnSync(["xargs", "-0", "cp", "--parents", "-t", dir], {
    cwd: REPO,
    stdin: new TextEncoder().encode(list.join("\0")),
  });
  expect(cp.exitCode).toBe(0);
  const git = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  } as never;
  run(["git", "init", "-q", "-b", "main"], dir, git);
  run(["git", "add", "-A"], dir, git);
  expect(run(["git", "commit", "-qm", "copy"], dir, git).code).toBe(0);
  return dir;
}

function suite(kit: string) {
  const plugin = kit ? `logic-fm-${kit}` : "logic-fm";
  const kitArgs = kit ? ["--kit", kit] : [];
  let root = "";
  let clone = "";
  let env: Record<string, string> = {};
  let cache = "";
  let edited = "";

  const install = (...args: string[]) =>
    run(["bash", "install.sh", "--claude", ...kitArgs, ...args], clone, env);
  const cachePath = () => {
    const j = JSON.parse(
      readFileSync(join(env.CLAUDE_CONFIG_DIR, "plugins/installed_plugins.json"), "utf8")
    );
    return j.plugins[`${plugin}@omnikit`][0].installPath as string;
  };

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "install-cache-test-")));
    clone = cloneRepo(root);
    const home = join(root, "home");
    mkdirSync(home);
    env = {
      PATH: process.env.PATH ?? "",
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      TMPDIR: tmpdir(),
    };
    const first = install("--no-deps");
    expect(first.code).toBe(0);
    cache = cachePath();
    // Edit a file in the plugin tree without bumping the version.
    edited = kit ? "skills/plain-writing/SKILL.md" : "hooks/mail.ts";
    appendFileSync(join(clone, "plugins", plugin, edited), "\n// edited\n");
  }, 120_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const same = () =>
    readFileSync(join(clone, "plugins", plugin, edited), "utf8") ===
    readFileSync(join(cache, edited), "utf8");

  test("--check reports the stale cache and exits 1", () => {
    const r = install("--check");
    expect(r.code).toBe(1);
    expect(r.out.split("\n")).toContain(`stale-cache\t${cache}`);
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
    expect(same()).toBe(true);
    const check = install("--check");
    expect(check.out).not.toContain("stale-cache");
    expect(check.code).toBe(0);
    const inode = statSync(cache).ino;
    expect(install("--no-deps").code).toBe(0);
    expect(statSync(cache).ino).toBe(inode);
    const list = JSON.parse(run(["claude", "plugin", "list", "--json"], clone, env).out);
    expect(list.find((p: { id: string }) => p.id === `${plugin}@omnikit`)?.enabled).toBe(true);
  }, 120_000);
}

describe.skipIf(!HAS_CLAUDE)("install.sh refreshes the Claude Code plugin cache", () => suite(""));
describe.skipIf(!HAS_CLAUDE)("install.sh --kit essentials refreshes its plugin cache", () =>
  suite("essentials")
);
