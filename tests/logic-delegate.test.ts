import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASH } from "./bash";
import {
  buildCmd,
  buildSshCmd,
  configureEnv,
  parseArgs,
  resolveDefaultOutDir,
} from "../plugins/logic-fm/lib/delegate";

const REPO = join(import.meta.dir, "..");
const DELEGATE_BIN = join(REPO, "plugins/logic-fm/bin/logic-delegate");
const tmps: string[] = [];
const tmpDir = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "logic-delegate-test-")));
  tmps.push(d);
  return d;
};

afterAll(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

const args = (engine: string, ...rest: string[]) =>
  parseArgs(["--engine", engine, "--brief", "b", ...rest]);

describe("logic-delegate", () => {
  test("parses valid flags and rejects invalid combinations", () => {
    const ok = args("claude", "--worktree", "/tmp/lane-1");
    expect(ok.engine).toBe("claude");
    expect(ok.worktree).toBe("/tmp/lane-1");
    expect(ok.brief).toBe("b");
    expect(ok.timeout).toBe(3600);

    expect(() => parseArgs(["--brief", "hi"])).toThrow("--engine is required");
    expect(() => args("bad")).toThrow("invalid --engine");
    expect(() => parseArgs(["--engine", "codex"])).toThrow("specify exactly one");
    expect(() => args("codex", "--brief-stdin")).toThrow("specify exactly one");
    expect(() => args("codex", "--nope")).toThrow("unknown argument");
  });

  const build = (engine: string, ...rest: string[]) =>
    buildCmd(engine, args(engine, ...rest), "/w", "b").join(" ");

  test("passes the brief on with no model unless one is given", () => {
    expect(build("claude")).toBe("claude -p b --dangerously-skip-permissions");
    expect(build("codex")).toBe(
      "codex exec -C /w --dangerously-bypass-approvals-and-sandbox --dangerously-bypass-hook-trust b"
    );
    expect(build("agy")).toBe(
      'agy --mode accept-edits --dangerously-skip-permissions --settings {"enableTerminalSandbox":false} -p b'
    );
    expect(build("copilot")).toBe(
      "copilot -C /w --allow-all --trust-folder --no-ask-user -s --stream off"
    );
  });

  test("passes the model and effort in each CLI's own flags", () => {
    const pick = ["--model", "m", "--effort", "high"];
    expect(build("claude", ...pick)).toContain("--model m --effort high");
    expect(build("codex", ...pick)).toContain('-m m -c model_reasoning_effort="high"');
    expect(build("agy", ...pick)).toContain("--model m --effort high");
    expect(build("copilot", ...pick)).toContain("--model m --reasoning-effort high");
  });

  test("--read-only never turns permissions off", () => {
    expect(build("claude", "--read-only")).toBe("claude -p b --permission-mode plan");
    expect(build("codex", "--read-only")).toBe("codex exec -C /w -s read-only b");
    expect(build("agy", "--read-only")).toBe("agy --mode plan -p b");
    const copilot = build("copilot", "--read-only");
    expect(copilot).toContain("--allow-tool=read --allow-tool=shell(git status)");
    expect(copilot).toContain("--deny-tool=write");
    expect(copilot).not.toContain("--allow-all");
    expect(copilot).not.toContain("--mode");
  });

  test("builds a batch-mode SSH command that forwards every option", () => {
    const cmd = buildSshCmd(
      args(
        "codex",
        ...["--worktree", "/home/mike/repo/lane 1", "--ssh", "mike@host", "--model", "m"],
        ...["--effort", "high", "--timeout", "60", "--read-only", "--dry-run"]
      )
    );
    expect(cmd.slice(0, 4)).toEqual(["ssh", "-o", "BatchMode=yes", "mike@host"]);
    expect(cmd[4]).toContain("export PATH=");
    expect(cmd[4]).toContain(
      "exec logic-delegate --engine codex --worktree '/home/mike/repo/lane 1' --brief-stdin" +
        " --model m --effort high --timeout 60 --read-only --dry-run"
    );
    expect(buildSshCmd(args("codex", "--ssh", "h"))[4]).not.toContain("--read-only");
  });

  test("configureEnv prepends local user bins and non-interactive git editors", () => {
    const home = tmpDir();
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    const env = configureEnv({ PATH: "/usr/bin" }, home);
    expect(env.GIT_EDITOR).toBe("true");
    expect(env.EDITOR).toBe("true");
    expect(env.PATH.startsWith(join(home, ".local/bin"))).toBe(true);
  });

  test("logs go inside the git dir, so the worktree stays clean", () => {
    const dir = tmpDir();
    expect(Bun.spawnSync(["git", "-C", dir, "init", "-q"]).exitCode).toBe(0);
    expect(resolveDefaultOutDir(dir, "20261214T000000Z", "claude")).toBe(
      join(dir, ".git/logic-delegate/20261214T000000Z-claude")
    );
  });

  const cli = (env: Record<string, string>, ...argv: string[]) =>
    Bun.spawnSync([BASH, DELEGATE_BIN, ...argv], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, ...env },
    });

  test("--dry-run prints the command and writes nothing", () => {
    const dir = tmpDir();
    const res = cli({}, "--engine", "copilot", "--worktree", dir, "--brief", "work", "--dry-run");
    expect(res.exitCode).toBe(0);
    const out = res.stdout.toString();
    expect(out).toContain("--allow-all");
    expect(out).toContain("[dry-run] stdin=4 chars");
    expect(Array.from(new Bun.Glob("**").scanSync({ cwd: dir, dot: true }))).toEqual([]);
  });

  test("runs the engine, keeps its full output and passes its exit code on", () => {
    if (process.platform === "win32") return;
    const dir = tmpDir();
    const bin = tmpDir();
    writeFileSync(
      join(bin, "claude"),
      '#!/bin/bash\necho "got: $2"\nfor i in $(seq 30); do echo "line $i"; done\nexit 3\n'
    );
    chmodSync(join(bin, "claude"), 0o755);
    const out = join(dir, "out");
    const res = cli(
      { PATH: `${bin}:${process.env.PATH}`, HOME: dir },
      ...["--engine", "claude", "--worktree", dir, "--brief", "do work", "--out-dir", out]
    );
    expect(res.exitCode).toBe(3);
    expect(res.stdout.toString()).toContain("--- last 25 lines ---");
    expect(res.stdout.toString()).not.toContain("got: do work");
    expect(readFileSync(join(out, "output.log"), "utf8")).toContain("got: do work\nline 1\n");
    expect(readFileSync(join(out, "brief.md"), "utf8")).toBe("do work");
  });
});
