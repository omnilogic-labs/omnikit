// Runs logic-wt through a symlink (as install.sh links it) in a throwaway repo.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, normalize } from "node:path";
import { shellCommand } from "./bash";

// As in wt.test.ts, each worktree scenario runs several real Git and shell processes.
if (process.platform === "win32") setDefaultTimeout(120_000);

const SCRIPT = join(import.meta.dir, "../plugins/logic-fm/bin/logic-wt");

let root = "";
let repo = "";
let bin = "";

function sh(cmd: string[], cwd = repo) {
  const r = Bun.spawnSync(cmd, {
    cwd,
    env: {
      ...process.env,
      PATH: [bin, process.env.PATH].join(delimiter),
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });
  return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString() };
}
const wt = (...args: string[]) => sh(shellCommand("logic-wt", ...args));
const git = (...args: string[]) => sh(["git", ...args]).out;

function commit(dir: string, file: string, text: string) {
  writeFileSync(join(dir, file), text);
  sh(["git", "add", file], dir);
  sh(["git", "commit", "-qm", `write ${file}`], dir);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "logic-wt-test-")));
  repo = join(root, "repo");
  bin = join(root, "bin");
  mkdirSync(repo);
  mkdirSync(bin);
  symlinkSync(SCRIPT, join(bin, "logic-wt"));
  sh(["git", "init", "-q", "-b", "main"]);
  commit(repo, "a", "1\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("no arguments prints usage through a symlink", () => {
  const r = wt();
  expect(r.code).toBe(1);
  expect(r.err).toContain("logic-wt create <name> [base]");
});

test("defaults: create, list, land by fast-forward, remove", () => {
  const p = wt("create", "one").out;
  expect(normalize(p)).toBe(join(root, "repo-worktrees", "one"));
  expect(sh(["git", "branch", "--show-current"], p).out).toBe("wave/one");
  commit(p, "b", "2\n");
  expect(wt("list").out.split("\t").slice(0, 4)).toEqual(["one", "wave/one", "clean", "1"]);
  const tip = sh(["git", "rev-parse", "HEAD"], p).out;
  expect(wt("land", "one").code).toBe(0);
  expect(git("rev-parse", "main")).toBe(tip);
  expect(wt("remove", "one").code).toBe(0);
  expect(git("branch", "--format=%(refname:short)")).toBe("main");
});

test("config sets root and prefix; land rebases onto a moved base", () => {
  mkdirSync(join(repo, ".agents"));
  writeFileSync(
    join(repo, ".agents/coordinator.md"),
    "- **Worktree root:** `../wts`\n- Branch prefix: task/\n"
  );
  writeFileSync(join(repo, ".git/info/exclude"), ".agents/\n");
  const p = wt("create", "two").out;
  expect(normalize(p)).toBe(join(root, "wts", "two"));
  commit(p, "c", "3\n");
  commit(repo, "d", "4\n");
  expect(wt("land", "two").code).toBe(0);
  expect(git("rev-list", "--merges", "--count", "main")).toBe("0");
  expect(git("log", "--format=%s", "-2", "main")).toBe("write c\nwrite d");
});

test("land rebases over changes to the same file that don't conflict", () => {
  const lines = (first: string, last: string) => [first, "2", "3", "4", "5", last, ""].join("\n");
  commit(repo, "a", lines("1", "6"));
  const p = wt("create", "same").out;
  commit(p, "a", lines("1", "branch"));
  commit(repo, "a", lines("main", "6"));
  expect(wt("land", "same").code).toBe(0);
  expect(git("show", "main:a")).toBe(lines("main", "branch").trim());
});

// Commits on a remote are merged instead of rebased, so cover both ways to conflict.
test.each(["rebasing", "merging"])("a conflict while %s moves nothing", (how) => {
  const p = wt("create", "three").out;
  commit(p, "a", "branch\n");
  commit(repo, "a", "main\n");
  if (how === "merging") git("update-ref", "refs/remotes/origin/three", "wave/three");
  const before = git("rev-parse", "main", "wave/three");
  const r = wt("land", "three");
  expect(r.code).toBe(1);
  expect(r.err).toContain(`${how} wave/three `);
  expect(git("rev-parse", "main", "wave/three")).toBe(before);
  expect(git("status", "--porcelain")).toBe("");
  expect(sh(["git", "status", "--porcelain"], p).out).toBe("");

  expect(wt("remove", "three").code).toBe(0);
  expect(git("branch", "--format=%(refname:short)")).toContain("wave/three");
});
