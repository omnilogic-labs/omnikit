import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";

export type Engine = "claude" | "codex" | "agy" | "copilot";
export type Mode = "plan-execute" | "direct" | "plan-only";

export interface EngineDefaults {
  mode: Mode;
  plannerModel: string;
  plannerEffort: string;
  executorModel: string;
  executorEffort: string;
}

export type DefaultsMap = Record<Engine, EngineDefaults>;

export interface ModelOverride {
  plannerModel?: string;
  plannerEffort?: string;
  executorModel?: string;
  executorEffort?: string;
}

export interface ParsedArgs {
  engine: Engine;
  worktree: string;
  mode?: Mode;
  brief?: string;
  briefFile?: string;
  briefStdin: boolean;
  plannerModel?: string;
  plannerEffort?: string;
  executorModel?: string;
  executorEffort?: string;
  timeout: number;
  outDir?: string;
  ssh?: string;
  remoteBin: string;
  readOnly: boolean;
  dryRun: boolean;
  help: boolean;
}

const VALID_ENGINES = new Set<string>(["claude", "codex", "agy", "copilot"]);
const VALID_MODES = new Set<string>(["plan-execute", "direct", "plan-only"]);

export function loadDefaults(
  filePath: string = join(import.meta.dir, "..", "generated", "defaults.json")
): DefaultsMap {
  return JSON.parse(readFileSync(filePath, "utf8")) as DefaultsMap;
}

export function usageText(): string {
  return [
    "Usage: logic-delegate --engine <claude|codex|agy|copilot> [options]",
    "",
    "Run a headless worker task or heavy-plan -> light-execute pipeline in a worktree.",
    "",
    "Required:",
    "  --engine <name>         claude, codex, agy, or copilot",
    "  --brief <text>          inline brief text (or --brief-file / --brief-stdin)",
    "",
    "Options:",
    "  --worktree <dir>        working directory / worktree (default: .)",
    "  --mode <mode>           plan-execute, direct, or plan-only",
    "  --brief-file <path>     read brief text from file",
    "  --brief-stdin           read brief text from standard input",
    "  --planner-model <slug>  override planner or direct model",
    "  --planner-effort <lvl>  override planner or direct reasoning effort",
    "  --executor-model <slug> override executor model",
    "  --executor-effort <lvl> override executor reasoning effort",
    "  --timeout <seconds>     per-phase timeout in seconds (default: 3600)",
    "  --out-dir <dir>         directory for brief/plan/logs (default: inside .git)",
    "  --ssh <user@host>       run delegation remotely over batch-mode SSH",
    "  --remote-bin <path>     remote CLI name or path (default: logic-delegate)",
    "  --read-only             run direct mode read-only (disallows file edits; useful for reviews)",
    "  --dry-run               print resolved commands without spawning engines",
    "  -h, --help              show this help",
  ].join("\n");
}

export function parseArgs(argv: string[]): ParsedArgs {
  const out: Partial<ParsedArgs> = {
    worktree: ".",
    briefStdin: false,
    timeout: 3600,
    remoteBin: "logic-delegate",
    readOnly: false,
    dryRun: false,
    help: false,
  };

  const nextVal = (flag: string, i: number): [string, number] => {
    const val = argv[i + 1];
    if (val === undefined) throw new Error(`${flag} requires a value`);
    return [val, i + 1];
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      out.help = true;
      if (out.readOnly && out.mode && out.mode !== "direct") {
        throw new Error("--read-only requires --mode direct (or omit --mode)");
      }
      return out as ParsedArgs;
    }
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--read-only") out.readOnly = true;
    else if (a === "--brief-stdin") out.briefStdin = true;
    else if (a === "--engine") {
      let val: string;
      [val, i] = nextVal(a, i);
      if (!VALID_ENGINES.has(val)) throw new Error(`invalid --engine "${val}"`);
      out.engine = val as Engine;
    } else if (a === "--worktree") {
      [out.worktree, i] = nextVal(a, i);
    } else if (a === "--mode") {
      let val: string;
      [val, i] = nextVal(a, i);
      if (!VALID_MODES.has(val)) throw new Error(`invalid --mode "${val}"`);
      out.mode = val as Mode;
    } else if (a === "--brief") {
      [out.brief, i] = nextVal(a, i);
    } else if (a === "--brief-file") {
      [out.briefFile, i] = nextVal(a, i);
    } else if (a === "--planner-model") {
      [out.plannerModel, i] = nextVal(a, i);
    } else if (a === "--planner-effort") {
      [out.plannerEffort, i] = nextVal(a, i);
    } else if (a === "--executor-model") {
      [out.executorModel, i] = nextVal(a, i);
    } else if (a === "--executor-effort") {
      [out.executorEffort, i] = nextVal(a, i);
    } else if (a === "--timeout") {
      let val: string;
      [val, i] = nextVal(a, i);
      const num = Number(val);
      if (!Number.isFinite(num) || num <= 0) throw new Error(`invalid --timeout "${val}"`);
      out.timeout = Math.floor(num);
    } else if (a === "--out-dir") {
      [out.outDir, i] = nextVal(a, i);
    } else if (a === "--ssh") {
      [out.ssh, i] = nextVal(a, i);
    } else if (a === "--remote-bin") {
      [out.remoteBin, i] = nextVal(a, i);
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }

  if (!out.engine) throw new Error("--engine is required");
  const briefSources = [
    out.brief !== undefined,
    out.briefFile !== undefined,
    Boolean(out.briefStdin),
  ].filter(Boolean).length;
  if (briefSources !== 1) {
    throw new Error("specify exactly one of --brief, --brief-file, or --brief-stdin");
  }
  if (out.readOnly && out.mode && out.mode !== "direct") {
    throw new Error("--read-only requires --mode direct (or omit --mode)");
  }
  return out as ParsedArgs;
}

/** Parse `<model>` or `<model> (effort <lvl>)` / `<model> (<lvl>)`. */
function parseModelAndEffort(raw: string): { model: string; effort?: string } | null {
  const cleaned = raw.replaceAll("`", "").trim();
  if (!cleaned) return null;
  const m = /^([^\s(]+)(?:\s*\(\s*(?:effort\s+)?([a-zA-Z0-9_-]+)\s*\))?/.exec(cleaned);
  if (!m) return null;
  return { model: m[1], ...(m[2] ? { effort: m[2] } : {}) };
}

/**
 * Read optional per-repo model overrides from `.agents/coordinator.md`.
 * Supports keys:
 *   Claude planner: <model> [(<effort>)]
 *   Claude executor: <model> [(<effort>)]
 *   Codex planner: <model> [(<effort>)]
 *   Codex executor: <model> [(<effort>)]
 *   Agy model: <model>   (or Agy planner / Agy executor)
 *   Copilot planner: <model> [(<effort>)]
 *   Copilot executor: <model> [(<effort>)]
 */
export function parseCoordinatorModels(configText: string): Partial<Record<Engine, ModelOverride>> {
  const out: Partial<Record<Engine, ModelOverride>> = {};
  const setField = (
    engine: Engine,
    role: "planner" | "executor",
    parsed: { model: string; effort?: string }
  ) => {
    const entry = (out[engine] ??= {});
    if (role === "planner") {
      entry.plannerModel = parsed.model;
      if (parsed.effort !== undefined) entry.plannerEffort = parsed.effort;
    } else {
      entry.executorModel = parsed.model;
      if (parsed.effort !== undefined) entry.executorEffort = parsed.effort;
    }
  };

  for (const rawLine of configText.split(/\r?\n/)) {
    const line = rawLine.replace(/^\s*[-*]\s*/, "").replaceAll("**", "");
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    const parsed = parseModelAndEffort(val);
    if (!parsed) continue;
    if (key === "claude planner") setField("claude", "planner", parsed);
    else if (key === "claude executor" || key === "claude implementer")
      setField("claude", "executor", parsed);
    else if (key === "codex planner") setField("codex", "planner", parsed);
    else if (key === "codex executor" || key === "codex implementer")
      setField("codex", "executor", parsed);
    else if (key === "agy model") {
      setField("agy", "planner", parsed);
      setField("agy", "executor", parsed);
    } else if (key === "agy planner") setField("agy", "planner", parsed);
    else if (key === "agy executor" || key === "agy implementer")
      setField("agy", "executor", parsed);
    else if (key === "copilot planner") setField("copilot", "planner", parsed);
    else if (key === "copilot executor" || key === "copilot implementer")
      setField("copilot", "executor", parsed);
  }
  return out;
}

export function resolveEngineConfig(
  args: ParsedArgs,
  defaults: DefaultsMap,
  repoOverrides: Partial<Record<Engine, ModelOverride>> = {}
): EngineDefaults {
  const base = defaults[args.engine];
  const ov = repoOverrides[args.engine] ?? {};
  return {
    mode: args.readOnly ? "direct" : (args.mode ?? base.mode),
    plannerModel: args.plannerModel ?? ov.plannerModel ?? base.plannerModel,
    plannerEffort: args.plannerEffort ?? ov.plannerEffort ?? base.plannerEffort,
    executorModel: args.executorModel ?? ov.executorModel ?? base.executorModel,
    executorEffort: args.executorEffort ?? ov.executorEffort ?? base.executorEffort,
  };
}

export function configureEnv(
  baseEnv: Record<string, string | undefined> = process.env,
  home: string = homedir()
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v !== undefined) env[k] = v;
  }
  const extraBins = [join(home, ".local", "bin"), join(home, "bin"), join(home, ".bun", "bin")];
  const current = (env.PATH ?? "").split(delimiter).filter(Boolean);
  const prepend = extraBins.filter((b) => existsSync(b) && !current.includes(b));
  if (prepend.length > 0) env.PATH = [...prepend, ...current].join(delimiter);
  for (const key of ["GIT_EDITOR", "GIT_SEQUENCE_EDITOR", "EDITOR", "VISUAL"]) env[key] = "true";
  return env;
}

export function buildPlanCmd(
  exe: string,
  engine: Engine,
  worktree: string,
  model: string,
  effort: string,
  planPath: string,
  prompt: string
): string[] {
  if (engine === "claude") {
    const cmd = [exe, "-p", prompt, "--model", model];
    if (effort) cmd.push("--effort", effort);
    cmd.push("--permission-mode", "plan");
    return cmd;
  }
  if (engine === "codex") {
    const cmd = [exe, "exec", "-C", worktree, "-m", model];
    if (effort) cmd.push("-c", `model_reasoning_effort="${effort}"`);
    cmd.push("-s", "read-only", "-o", planPath, prompt);
    return cmd;
  }
  if (engine === "copilot") {
    const cmd = [exe, "-C", worktree, "--model", model];
    if (effort) cmd.push("--reasoning-effort", effort);
    cmd.push("--mode", "plan", "--trust-folder", "--no-ask-user", "-s", "--stream", "off");
    return cmd;
  }
  const cmd = [exe, "--model", model, "--mode", "plan"];
  if (effort) cmd.push("--effort", effort);
  cmd.push("-p", prompt);
  return cmd;
}

export function buildExecCmd(
  exe: string,
  engine: Engine,
  worktree: string,
  model: string,
  effort: string,
  prompt: string,
  readOnly = false
): string[] {
  if (readOnly) {
    if (engine === "claude") {
      const cmd = [exe, "-p", prompt, "--model", model];
      if (effort) cmd.push("--effort", effort);
      cmd.push("--permission-mode", "plan");
      return cmd;
    }
    if (engine === "codex") {
      const cmd = [exe, "exec", "-C", worktree, "-m", model];
      if (effort) cmd.push("-c", `model_reasoning_effort="${effort}"`);
      cmd.push("-s", "read-only", prompt);
      return cmd;
    }
    if (engine === "copilot") {
      // Omit --mode plan and --allow-all so Copilot executes read-only reviews instead of stopping after writing a plan.
      const cmd = [exe, "-C", worktree, "--model", model];
      if (effort) cmd.push("--reasoning-effort", effort);
      cmd.push(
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
        "off"
      );
      return cmd;
    }
    const cmd = [exe, "--model", model, "--mode", "plan"];
    if (effort) cmd.push("--effort", effort);
    cmd.push("-p", prompt);
    return cmd;
  }
  if (engine === "claude") {
    const cmd = [exe, "-p", prompt, "--model", model];
    if (effort) cmd.push("--effort", effort);
    cmd.push("--dangerously-skip-permissions");
    return cmd;
  }
  if (engine === "codex") {
    const cmd = [exe, "exec", "-C", worktree, "-m", model];
    if (effort) cmd.push("-c", `model_reasoning_effort="${effort}"`);
    cmd.push(
      "--dangerously-bypass-approvals-and-sandbox",
      "--dangerously-bypass-hook-trust",
      prompt
    );
    return cmd;
  }
  if (engine === "copilot") {
    const cmd = [exe, "-C", worktree, "--model", model];
    if (effort) cmd.push("--reasoning-effort", effort);
    cmd.push("--allow-all", "--trust-folder", "--no-ask-user", "-s", "--stream", "off");
    return cmd;
  }
  const cmd = [
    exe,
    "--model",
    model,
    "--mode",
    "accept-edits",
    "--dangerously-skip-permissions",
    "--settings",
    '{"enableTerminalSandbox":false}',
  ];
  if (effort) cmd.push("--effort", effort);
  cmd.push("-p", prompt);
  return cmd;
}

export function makePlanPrompt(briefPath: string, briefText: string): string {
  return [
    `Task brief (saved at ${briefPath}):`,
    "",
    briefText.trim(),
    "",
    "Inspect the repository read-only and write a concrete, self-contained implementation plan.",
    "Include: (1) exact files and symbols to edit, (2) ordered steps, (3) exact verification",
    "commands to run from the worktree root using this repository's own tools, (4) pitfalls,",
    "and (5) 'Re-plan if:' conditions that should stop execution and hand back.",
  ].join("\n");
}

export function makeExecPrompt(briefPath: string, planPath: string, planText: string): string {
  return [
    "Execute the approved plan below inside this worktree.",
    `Brief file: ${briefPath}`,
    `Plan file: ${planPath}`,
    "",
    "Follow the plan in order, verify on a clean final commit from the worktree root,",
    "and stop immediately if a 'Re-plan if:' condition triggers or the same check fails 3 times.",
    "Reply briefly with branch, commit SHA, verification commands and results, and artifact paths.",
    "",
    "--- PLAN ---",
    planText.trim(),
    "",
  ].join("\n");
}

export function shellQuote(s: string): string {
  if (/^[A-Za-z0-9_./:=,@+-]+$/.test(s)) return s;
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

export function buildSshCmd(args: ParsedArgs): string[] {
  const remoteArgs = [
    args.remoteBin,
    "--engine",
    args.engine,
    "--worktree",
    args.worktree,
    "--brief-stdin",
  ];
  if (args.mode) remoteArgs.push("--mode", args.mode);
  if (args.plannerModel) remoteArgs.push("--planner-model", args.plannerModel);
  if (args.plannerEffort !== undefined) remoteArgs.push("--planner-effort", args.plannerEffort);
  if (args.executorModel) remoteArgs.push("--executor-model", args.executorModel);
  if (args.executorEffort !== undefined) remoteArgs.push("--executor-effort", args.executorEffort);
  if (args.timeout !== 3600) remoteArgs.push("--timeout", String(args.timeout));
  if (args.outDir) remoteArgs.push("--out-dir", args.outDir);
  if (args.readOnly) remoteArgs.push("--read-only");
  if (args.dryRun) remoteArgs.push("--dry-run");

  const quoted = remoteArgs.map(shellQuote).join(" ");
  const remoteScript = `export PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/bin:$PATH"; exec ${quoted}`;
  return ["ssh", "-o", "BatchMode=yes", args.ssh!, remoteScript];
}

function gitPath(worktree: string, flag: "--git-dir" | "--git-common-dir"): string | null {
  const res = Bun.spawnSync(["git", "-C", worktree, "rev-parse", flag], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) return null;
  const raw = res.stdout.toString().trim();
  if (!raw) return null;
  return isAbsolute(raw) ? raw : resolve(worktree, raw);
}

export function resolveDefaultOutDir(worktree: string, stamp: string, engine: Engine): string {
  const gitDir = gitPath(worktree, "--git-dir");
  if (gitDir) return join(gitDir, "logic-delegate", `${stamp}-${engine}`);
  return join(worktree, ".scratch", "logic-delegate", `${stamp}-${engine}`);
}

export function readCoordinatorConfig(worktree: string): string {
  const local = join(worktree, ".agents", "coordinator.md");
  if (existsSync(local)) return readFileSync(local, "utf8");
  const common = gitPath(worktree, "--git-common-dir");
  if (common) {
    const mainCfg = join(resolve(common, ".."), ".agents", "coordinator.md");
    if (existsSync(mainCfg)) return readFileSync(mainCfg, "utf8");
  }
  return "";
}

async function runPhase(
  cmd: string[],
  cwd: string,
  logPath: string,
  timeoutSec: number,
  dryRun: boolean,
  env: Record<string, string>,
  stdinText?: string
): Promise<{ code: number; output: string }> {
  if (dryRun) {
    console.log(`[dry-run] cwd=${cwd} log=${logPath}`);
    console.log(`[dry-run] cmd=${cmd.map(shellQuote).join(" ")}`);
    if (stdinText !== undefined) {
      console.log(`[dry-run] stdin=${stdinText.length} chars`);
    }
    return { code: 0, output: "" };
  }
  const proc = Bun.spawn(cmd, {
    cwd,
    env,
    stdin: stdinText !== undefined ? new Response(stdinText) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // ignore if already exited
    }
  }, timeoutSec * 1000);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  const combined =
    stderr.trim() && stdout.trim()
      ? `${stdout.trimEnd()}\n\n--- stderr ---\n${stderr}`
      : stdout || stderr;
  const finalOut = timedOut
    ? `${combined}\n\n[logic-delegate] timed out after ${timeoutSec}s\n`
    : combined;
  writeFileSync(logPath, finalOut, "utf8");
  return { code: timedOut ? 124 : code, output: finalOut };
}

function readBrief(args: ParsedArgs): string {
  if (args.briefStdin) return readFileSync(0, "utf8");
  if (args.briefFile) return readFileSync(args.briefFile, "utf8");
  return args.brief ?? "";
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (e) {
    console.error(`logic-delegate: ${(e as Error).message}`);
    console.error(usageText());
    return 2;
  }
  if (args.help) {
    console.log(usageText());
    return 0;
  }

  let briefText: string;
  try {
    briefText = readBrief(args);
  } catch (e) {
    console.error(`logic-delegate: failed to read brief: ${(e as Error).message}`);
    return 2;
  }

  if (args.ssh) {
    const sshCmd = buildSshCmd(args);
    const normalized = briefText.replaceAll("\r\n", "\n");
    const proc = Bun.spawn(sshCmd, {
      stdin: new Response(normalized),
      stdout: "inherit",
      stderr: "inherit",
    });
    return await proc.exited;
  }

  const worktree = resolve(args.worktree);
  if (!existsSync(worktree)) {
    console.error(`logic-delegate: worktree does not exist: ${worktree}`);
    return 2;
  }

  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  const outDir = args.outDir
    ? resolve(args.outDir)
    : resolveDefaultOutDir(worktree, stamp, args.engine);
  const briefPath = join(outDir, "brief.md");
  const planPath = join(outDir, "plan.md");
  const planLog = join(outDir, "plan.log");
  const execLog = join(outDir, "exec.log");

  if (!args.dryRun) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(briefPath, briefText, "utf8");
  }

  const defaults = loadDefaults();
  const overrides = parseCoordinatorModels(readCoordinatorConfig(worktree));
  const cfg = resolveEngineConfig(args, defaults, overrides);
  const env = configureEnv();
  const exe = Bun.which(args.engine, { PATH: env.PATH }) ?? args.engine;
  const started = Date.now();

  let code = 0;
  let finalOut = "";

  if (cfg.mode === "plan-execute" || cfg.mode === "plan-only") {
    const planPrompt = makePlanPrompt(briefPath, briefText);
    const planCmd = buildPlanCmd(
      exe,
      args.engine,
      worktree,
      cfg.plannerModel,
      cfg.plannerEffort,
      planPath,
      planPrompt
    );
    const planRes = await runPhase(
      planCmd,
      worktree,
      planLog,
      args.timeout,
      args.dryRun,
      env,
      args.engine === "copilot" ? planPrompt : undefined
    );
    code = planRes.code;
    finalOut = planRes.output;
    if (!args.dryRun && args.engine !== "codex") {
      writeFileSync(planPath, finalOut, "utf8");
    }
    if (code !== 0 || cfg.mode === "plan-only") {
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      console.log(
        `engine=${args.engine} mode=${cfg.mode} planner=${cfg.plannerModel}(${cfg.plannerEffort || "default"}) executor=none duration=${secs}s exit=${code}`
      );
      console.log(`brief=${briefPath} plan=${planPath} plan_log=${planLog}`);
      if (finalOut.trim()) {
        console.log("--- output ---");
        console.log(finalOut.trim().split(/\r?\n/).slice(-25).join("\n"));
      }
      return code;
    }

    const planText = args.dryRun ? "(dry-run placeholder plan)" : readFileSync(planPath, "utf8");
    const execPrompt = makeExecPrompt(briefPath, planPath, planText);
    const execCmd = buildExecCmd(
      exe,
      args.engine,
      worktree,
      cfg.executorModel,
      cfg.executorEffort,
      execPrompt
    );
    const execRes = await runPhase(
      execCmd,
      worktree,
      execLog,
      args.timeout,
      args.dryRun,
      env,
      args.engine === "copilot" ? execPrompt : undefined
    );
    code = execRes.code;
    finalOut = execRes.output;
  } else {
    const directCmd = buildExecCmd(
      exe,
      args.engine,
      worktree,
      cfg.plannerModel,
      cfg.plannerEffort,
      briefText,
      args.readOnly
    );
    const res = await runPhase(
      directCmd,
      worktree,
      execLog,
      args.timeout,
      args.dryRun,
      env,
      args.engine === "copilot" ? briefText : undefined
    );
    code = res.code;
    finalOut = res.output;
  }

  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const execLabel =
    cfg.mode === "plan-execute"
      ? `${cfg.executorModel}(${cfg.executorEffort || "default"})`
      : "same";
  console.log(
    `engine=${args.engine} mode=${cfg.mode} planner=${cfg.plannerModel}(${cfg.plannerEffort || "default"}) executor=${execLabel} duration=${secs}s exit=${code}`
  );
  console.log(
    `brief=${briefPath} plan=${cfg.mode === "direct" ? "n/a" : planPath} exec_log=${execLog}`
  );
  if (finalOut.trim()) {
    console.log("--- output ---");
    console.log(finalOut.trim().split(/\r?\n/).slice(-25).join("\n"));
  }
  return code;
}

if (import.meta.main) {
  process.exit(await main());
}
