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

  test("parses copilot engine flag, loads defaults, and resolves coordinator overrides", () => {
    const parsed = parseArgs([
      "--engine",
      "copilot",
      "--worktree",
      "/tmp/cp",
      "--mode",
      "plan-only",
      "--brief",
      "plan it",
    ]);
    expect(parsed.engine).toBe("copilot");
    expect(parsed.mode).toBe("plan-only");

    const defaults = loadDefaults();
    expect(defaults.copilot.mode).toBe("plan-execute");
    expect(defaults.copilot.plannerModel.length).toBeGreaterThan(0);
    expect(defaults.copilot.executorModel.length).toBeGreaterThan(0);

    const baseCfg = resolveEngineConfig(
      parseArgs(["--engine", "copilot", "--brief", "task"]),
      defaults
    );
    expect(baseCfg).toEqual(defaults.copilot);

    const ovExec = parseCoordinatorModels(
      [
        "- **Copilot planner:** `planner-a` (`xhigh`)",
        "- Copilot executor: executor-b (effort medium)",
      ].join("\n")
    );
    expect(ovExec.copilot).toEqual({
      plannerModel: "planner-a",
      plannerEffort: "xhigh",
      executorModel: "executor-b",
      executorEffort: "medium",
    });

    const ovImpl = parseCoordinatorModels("- Copilot implementer: impl-c (low)\n");
    expect(ovImpl.copilot).toEqual({
      executorModel: "impl-c",
      executorEffort: "low",
    });

    const resolved = resolveEngineConfig(
      parseArgs(["--engine", "copilot", "--brief", "task", "--executor-effort", "high"]),
      defaults,
      ovExec
    );
    expect(resolved.plannerModel).toBe("planner-a");
    expect(resolved.plannerEffort).toBe("xhigh");
    expect(resolved.executorModel).toBe("executor-b");
    expect(resolved.executorEffort).toBe("high");
  });

  test("builds plan and exec commands for copilot with and without effort (no -p argv)", () => {
    const planWithEffort = buildPlanCmd(
      "copilot",
      "copilot",
      "/w",
      "pm",
      "xhigh",
      "/w/plan.md",
      "p"
    );
    expect(planWithEffort).toEqual([
      "copilot",
      "-C",
      "/w",
      "--model",
      "pm",
      "--reasoning-effort",
      "xhigh",
      "--mode",
      "plan",
      "--trust-folder",
      "--no-ask-user",
      "-s",
      "--stream",
      "off",
    ]);
    expect(planWithEffort).not.toContain("-p");

    const planNoEffort = buildPlanCmd("copilot", "copilot", "/w", "pm", "", "/w/plan.md", "p");
    expect(planNoEffort).toEqual([
      "copilot",
      "-C",
      "/w",
      "--model",
      "pm",
      "--mode",
      "plan",
      "--trust-folder",
      "--no-ask-user",
      "-s",
      "--stream",
      "off",
    ]);
    expect(planNoEffort).not.toContain("-p");

    const execWithEffort = buildExecCmd("copilot", "copilot", "/w", "em", "high", "p");
    expect(execWithEffort).toEqual([
      "copilot",
      "-C",
      "/w",
      "--model",
      "em",
      "--reasoning-effort",
      "high",
      "--allow-all",
      "--trust-folder",
      "--no-ask-user",
      "-s",
      "--stream",
      "off",
    ]);
    expect(execWithEffort).not.toContain("-p");

    const execNoEffort = buildExecCmd("copilot", "copilot", "/w", "em", "", "p");
    expect(execNoEffort).toEqual([
      "copilot",
      "-C",
      "/w",
      "--model",
      "em",
      "--allow-all",
      "--trust-folder",
      "--no-ask-user",
      "-s",
      "--stream",
      "off",
    ]);
    expect(execNoEffort).not.toContain("-p");
  });

  test("builds batch-mode SSH command for copilot", () => {
    const args = parseArgs([
      "--engine",
      "copilot",
      "--mode",
      "direct",
      "--worktree",
      "/home/dev/repo/wt 1",
      "--ssh",
      "dev@example.com",
      "--brief",
      "ignored",
      "--dry-run",
    ]);
    const cmd = buildSshCmd(args);
    expect(cmd[0]).toBe("ssh");
    expect(cmd[1]).toBe("-o");
    expect(cmd[2]).toBe("BatchMode=yes");
    expect(cmd[3]).toBe("dev@example.com");
    expect(cmd[4]).toContain("exec logic-delegate --engine copilot --worktree");
    expect(cmd[4]).toContain("'/home/dev/repo/wt 1'");
    expect(cmd[4]).toContain("--mode direct");
    expect(cmd[4]).toContain("--brief-stdin");
    expect(cmd[4]).toContain("--dry-run");
  });

  test("CLI --dry-run runs copilot through bin/logic-delegate in all modes", () => {
    const dir = tmpDir();
    const run = (mode?: string) =>
      Bun.spawnSync(
        [
          BASH,
          DELEGATE_BIN,
          "--engine",
          "copilot",
          "--worktree",
          dir,
          ...(mode ? ["--mode", mode] : []),
          "--brief",
          "do work",
          "--dry-run",
        ],
        { stdout: "pipe", stderr: "pipe" }
      );

    const planExec = run("plan-execute");
    expect(planExec.exitCode).toBe(0);
    const peOut = planExec.stdout.toString();
    expect(peOut).toContain("--mode plan");
    expect(peOut).toContain("--allow-all");
    expect(peOut).toContain("--trust-folder");
    expect(peOut).toContain("--no-ask-user");
    expect(peOut).toContain("--stream off");
    expect(peOut).not.toContain(" -p ");
    expect(peOut).toContain("[dry-run] stdin=");
    expect(peOut).toContain("exit=0");

    const planOnly = run("plan-only");
    expect(planOnly.exitCode).toBe(0);
    const poOut = planOnly.stdout.toString();
    expect(poOut).toContain("--mode plan");
    expect(poOut).not.toContain("--allow-all");
    expect(poOut).not.toContain(" -p ");
    expect(poOut).toContain("[dry-run] stdin=");
    expect(poOut).toContain("executor=none");
    expect(poOut).toContain("exit=0");

    const direct = run("direct");
    expect(direct.exitCode).toBe(0);
    const dOut = direct.stdout.toString();
    expect(dOut).toContain("--allow-all");
    expect(dOut).not.toContain("--mode plan");
    expect(dOut).not.toContain(" -p ");
    expect(dOut).toContain("[dry-run] stdin=");
    expect(dOut).toContain("executor=same");
    expect(dOut).toContain("exit=0");
  });

  test("parses --read-only, defaults mode to direct, and rejects non-direct modes", () => {
    const parsed = parseArgs([
      "--engine",
      "copilot",
      "--read-only",
      "--worktree",
      "/tmp/cp",
      "--brief",
      "review it",
    ]);
    expect(parsed.readOnly).toBe(true);
    expect(parsed.mode).toBeUndefined();

    const defaults = loadDefaults();
    const resolved = resolveEngineConfig(parsed, defaults);
    expect(resolved.mode).toBe("direct");

    const explicitDirect = parseArgs([
      "--engine",
      "claude",
      "--mode",
      "direct",
      "--read-only",
      "--brief",
      "review",
    ]);
    expect(explicitDirect.readOnly).toBe(true);
    expect(resolveEngineConfig(explicitDirect, defaults).mode).toBe("direct");

    expect(() =>
      parseArgs(["--engine", "copilot", "--mode", "plan-execute", "--read-only", "--brief", "x"])
    ).toThrow("--read-only requires --mode direct (or omit --mode)");
    expect(() =>
      parseArgs(["--engine", "claude", "--mode", "plan-only", "--read-only", "--brief", "x"])
    ).toThrow("--read-only requires --mode direct (or omit --mode)");
  });

  test("buildExecCmd readOnly=true enforces read-only flags across all four engines", () => {
    expect(buildExecCmd("claude", "claude", "/w", "pm", "high", "p", true)).toEqual([
      "claude",
      "-p",
      "p",
      "--model",
      "pm",
      "--effort",
      "high",
      "--permission-mode",
      "plan",
    ]);
    expect(buildExecCmd("claude", "claude", "/w", "pm", "", "p", true)).toEqual([
      "claude",
      "-p",
      "p",
      "--model",
      "pm",
      "--permission-mode",
      "plan",
    ]);

    expect(buildExecCmd("codex", "codex", "/w", "pm", "xhigh", "p", true)).toEqual([
      "codex",
      "exec",
      "-C",
      "/w",
      "-m",
      "pm",
      "-c",
      'model_reasoning_effort="xhigh"',
      "-s",
      "read-only",
      "p",
    ]);
    expect(buildExecCmd("codex", "codex", "/w", "pm", "", "p", true)).toEqual([
      "codex",
      "exec",
      "-C",
      "/w",
      "-m",
      "pm",
      "-s",
      "read-only",
      "p",
    ]);

    expect(buildExecCmd("agy", "agy", "/w", "pm", "high", "p", true)).toEqual([
      "agy",
      "--model",
      "pm",
      "--mode",
      "plan",
      "--effort",
      "high",
      "-p",
      "p",
    ]);
    expect(buildExecCmd("agy", "agy", "/w", "pm", "", "p", true)).toEqual([
      "agy",
      "--model",
      "pm",
      "--mode",
      "plan",
      "-p",
      "p",
    ]);

    const copilotReadOnly = buildExecCmd("copilot", "copilot", "/w", "pm", "high", "p", true);
    expect(copilotReadOnly).toEqual([
      "copilot",
      "-C",
      "/w",
      "--model",
      "pm",
      "--reasoning-effort",
      "high",
      "--allow-tool=read",
      "--allow-tool=shell(git status)",
      "--allow-tool=shell(git diff)",
      "--allow-tool=shell(git log)",
      "--allow-tool=shell(git show)",
      "--allow-tool=shell(git rev-parse)",
      "--allow-tool=shell(git ls-files)",
      "--allow-tool=shell(git grep)",
      "--deny-tool=write",
      "--trust-folder",
      "--no-ask-user",
      "-s",
      "--stream",
      "off",
    ]);
    expect(copilotReadOnly).not.toContain("--mode");
    expect(copilotReadOnly).not.toContain("plan");
    expect(copilotReadOnly).not.toContain("--allow-all");
    expect(copilotReadOnly).toContain("--allow-tool=read");
    expect(copilotReadOnly).toContain("--deny-tool=write");

    const copilotReadOnlyNoEffort = buildExecCmd("copilot", "copilot", "/w", "pm", "", "p", true);
    expect(copilotReadOnlyNoEffort).not.toContain("--reasoning-effort");
    expect(copilotReadOnlyNoEffort).not.toContain("--allow-all");
    expect(copilotReadOnlyNoEffort).not.toContain("--mode");
    expect(copilotReadOnlyNoEffort).toContain("--deny-tool=write");
  });

  test("buildSshCmd forwards --read-only when set", () => {
    const args = parseArgs([
      "--engine",
      "copilot",
      "--read-only",
      "--worktree",
      "/home/dev/repo/wt",
      "--ssh",
      "dev@example.com",
      "--brief",
      "ignored",
    ]);
    const cmd = buildSshCmd(args);
    expect(cmd[4]).toContain("--read-only");

    const writeArgs = parseArgs([
      "--engine",
      "copilot",
      "--worktree",
      "/home/dev/repo/wt",
      "--ssh",
      "dev@example.com",
      "--brief",
      "ignored",
    ]);
    expect(buildSshCmd(writeArgs)[4]).not.toContain("--read-only");
  });

  test("CLI --dry-run runs copilot --read-only in direct read-only mode", () => {
    const dir = tmpDir();
    const res = Bun.spawnSync(
      [
        BASH,
        DELEGATE_BIN,
        "--engine",
        "copilot",
        "--read-only",
        "--worktree",
        dir,
        "--brief",
        "review diff",
        "--dry-run",
      ],
      { stdout: "pipe", stderr: "pipe" }
    );
    expect(res.exitCode).toBe(0);
    const out = res.stdout.toString();
    expect(out).toContain("mode=direct");
    expect(out).toContain("--allow-tool=read");
    expect(out).toContain("--allow-tool=shell(git diff)");
    expect(out).toContain("--deny-tool=write");
    expect(out).not.toContain("--allow-all");
    expect(out).not.toContain("--mode plan");
    expect(out).toContain("exit=0");
  });
});
