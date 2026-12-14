import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASH } from "./bash";
import {
  buildExecCmd,
  buildPlanCmd,
  buildSshCmd,
  configureEnv,
  loadDefaults,
  parseArgs,
  parseCoordinatorModels,
  readCoordinatorConfig,
  resolveDefaultOutDir,
  resolveEngineConfig,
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

describe("logic-delegate argument and config parsing", () => {
  test("parses valid flags and rejects invalid combinations", () => {
    const ok = parseArgs(["--engine", "claude", "--worktree", "/tmp/lane-1", "--brief", "hi"]);
    expect(ok.engine).toBe("claude");
    expect(ok.worktree).toBe("/tmp/lane-1");
    expect(ok.brief).toBe("hi");
    expect(ok.timeout).toBe(3600);

    expect(() => parseArgs(["--brief", "hi"])).toThrow("--engine is required");
    expect(() => parseArgs(["--engine", "bad", "--brief", "hi"])).toThrow("invalid --engine");
    expect(() => parseArgs(["--engine", "codex"])).toThrow("specify exactly one");
    expect(() => parseArgs(["--engine", "codex", "--brief", "a", "--brief-stdin"])).toThrow(
      "specify exactly one"
    );
  });

  test("reads optional model overrides from .agents/coordinator.md with precedence", () => {
    const md = [
      "# Repo config",
      "- **Claude planner:** `claude-fable-5-1` (`high`)",
      "- Claude executor: sonnet (medium)",
      "- Codex planner: gpt-6.3-astra (effort xhigh)",
      "- Agy model: `gemini-4-neon-xhigh`",
    ].join("\n");
    const ov = parseCoordinatorModels(md);
    expect(ov.claude).toEqual({
      plannerModel: "claude-fable-5-1",
      plannerEffort: "high",
      executorModel: "sonnet",
      executorEffort: "medium",
    });
    expect(ov.codex).toEqual({ plannerModel: "gpt-6.3-astra", plannerEffort: "xhigh" });
    expect(ov.agy).toEqual({
      plannerModel: "gemini-4-neon-xhigh",
      executorModel: "gemini-4-neon-xhigh",
    });

    const defaults = loadDefaults();
    const args = parseArgs(["--engine", "claude", "--brief", "task", "--executor-effort", "low"]);
    const resolved = resolveEngineConfig(args, defaults, ov);
    expect(resolved.plannerModel).toBe("claude-fable-5-1");
    expect(resolved.plannerEffort).toBe("high");
    expect(resolved.executorModel).toBe("sonnet");
    expect(resolved.executorEffort).toBe("low");
  });

  test("builds plan and exec commands cleanly for claude, codex, and agy", () => {
    expect(buildPlanCmd("claude", "claude", "/w", "opus", "high", "/w/plan.md", "p")).toEqual([
      "claude",
      "-p",
      "p",
      "--model",
      "opus",
      "--effort",
      "high",
      "--permission-mode",
      "plan",
    ]);
    expect(
      buildPlanCmd("codex", "codex", "/w", "gpt-6.3-astra", "xhigh", "/w/plan.md", "p")
    ).toEqual([
      "codex",
      "exec",
      "-C",
      "/w",
      "-m",
      "gpt-6.3-astra",
      "-c",
      'model_reasoning_effort="xhigh"',
      "-s",
      "read-only",
      "-o",
      "/w/plan.md",
      "p",
    ]);
    expect(buildExecCmd("agy", "agy", "/w", "gemini-4-neon-xhigh", "", "p")).toEqual([
      "agy",
      "--model",
      "gemini-4-neon-xhigh",
      "--mode",
      "accept-edits",
      "--dangerously-skip-permissions",
      "--settings",
      '{"enableTerminalSandbox":false}',
      "-p",
      "p",
    ]);
  });

  test("builds batch-mode SSH command preserving PATH and flags", () => {
    const args = parseArgs([
      "--engine",
      "codex",
      "--worktree",
      "/home/mike/repo/.workspaces/lane 1",
      "--ssh",
      "mike@100.66.53.84",
      "--brief",
      "ignored",
      "--dry-run",
    ]);
    const cmd = buildSshCmd(args);
    expect(cmd[0]).toBe("ssh");
    expect(cmd[1]).toBe("-o");
    expect(cmd[2]).toBe("BatchMode=yes");
    expect(cmd[3]).toBe("mike@100.66.53.84");
    expect(cmd[4]).toContain("export PATH=");
    expect(cmd[4]).toContain("exec logic-delegate --engine codex --worktree");
    expect(cmd[4]).toContain("'/home/mike/repo/.workspaces/lane 1'");
    expect(cmd[4]).toContain("--brief-stdin");
    expect(cmd[4]).toContain("--dry-run");
  });

  test("configureEnv prepends local user bins and non-interactive git editors", () => {
    const home = tmpDir();
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    const env = configureEnv({ PATH: "/usr/bin" }, home);
    expect(env.GIT_EDITOR).toBe("true");
    expect(env.EDITOR).toBe("true");
    expect(env.PATH.startsWith(join(home, ".local/bin"))).toBe(true);
  });

  test("default out-dir lives inside .git and reads main coordinator.md from a worktree", () => {
    const dir = tmpDir();
    const git = (...a: string[]) => Bun.spawnSync(["git", "-C", dir, ...a]).exitCode;
    expect(git("init", "-q")).toBe(0);
    expect(git("config", "user.name", "t")).toBe(0);
    expect(git("config", "user.email", "t@t")).toBe(0);
    writeFileSync(join(dir, "README.md"), "hi\n");
    expect(git("add", "README.md")).toBe(0);
    expect(git("commit", "-qm", "init")).toBe(0);

    mkdirSync(join(dir, ".agents"), { recursive: true });
    writeFileSync(
      join(dir, ".agents/coordinator.md"),
      "- Claude planner: claude-fable-5-1 (high)\n"
    );

    const wt = join(dir, "wt-1");
    expect(git("worktree", "add", "-q", "-b", "wt/1", wt)).toBe(0);
    expect(readCoordinatorConfig(wt)).toContain("claude-fable-5-1");
    expect(resolveDefaultOutDir(wt, "20261214T000000Z", "claude")).toContain("logic-delegate");
    expect(git("worktree", "remove", wt)).toBe(0);
  });

  test("CLI --dry-run runs through bin/logic-delegate without modifying worktree", () => {
    const dir = tmpDir();
    const res = Bun.spawnSync(
      [
        BASH,
        DELEGATE_BIN,
        "--engine",
        "claude",
        "--worktree",
        dir,
        "--brief",
        "do work",
        "--dry-run",
      ],
      { stdout: "pipe", stderr: "pipe" }
    );
    expect(res.exitCode).toBe(0);
    const out = res.stdout.toString();
    expect(out).toContain("--permission-mode plan");
    expect(out).toContain("--dangerously-skip-permissions");
    expect(out).toContain("exit=0");
  });
});
