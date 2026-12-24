import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";

export type Engine = "claude" | "codex" | "agy" | "copilot";

export interface ParsedArgs {
  engine: Engine;
  worktree: string;
  brief?: string;
  briefFile?: string;
  briefStdin: boolean;
  model?: string;
  effort?: string;
  timeout: number;
  outDir?: string;
  ssh?: string;
  remoteBin: string;
  readOnly: boolean;
  dryRun: boolean;
  help: boolean;
}

const VALID_ENGINES = new Set<string>(["claude", "codex", "agy", "copilot"]);
const DEFAULT_TIMEOUT = 3600;
const TAIL_LINES = 25;

export function usageText(): string {
  return [
    "Usage: logic-delegate --engine <claude|codex|agy|copilot> [options]",
    "",
    "Run another agent's CLI headless on a brief, in a worktree, and print the end of its output.",
    "Its permission prompts are off, so it can run any command, unless you pass --read-only.",
    "",
    "Required:",
    "  --engine <name>         claude, codex, agy, or copilot",
    "  one of:",
    "    --brief <text>        the brief itself",
    "    --brief-file <path>   read it from a file",
    "    --brief-stdin         read it from standard input",
    "",
    "Options:",
    "  --worktree <dir>        directory to run in (default: .)",
    "  --model <name>          model, as that CLI names it (default: the CLI's own)",
    "  --effort <level>        reasoning effort, as that CLI names it (default: the CLI's own)",
    "  --read-only             no file edits",
    "  --timeout <seconds>     stop after this long and exit 124 (default: 3600)",
    "  --out-dir <dir>         where the brief and full output go (default: logic-delegate/ in the git dir)",
    "  --ssh <user@host>       run logic-delegate on another machine; --worktree is a path there",
    "  --remote-bin <path>     logic-delegate's name or path on that machine",
    "  --dry-run               print the command without running it",
    "  -h, --help              show this help",
  ].join("\n");
}

export function parseArgs(argv: string[]): ParsedArgs {
  const out: Partial<ParsedArgs> = {
    worktree: ".",
    briefStdin: false,
    timeout: DEFAULT_TIMEOUT,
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
    } else if (a === "--brief") {
      [out.brief, i] = nextVal(a, i);
    } else if (a === "--brief-file") {
      [out.briefFile, i] = nextVal(a, i);
    } else if (a === "--model") {
      [out.model, i] = nextVal(a, i);
    } else if (a === "--effort") {
      [out.effort, i] = nextVal(a, i);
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
  return out as ParsedArgs;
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

export function buildCmd(exe: string, args: ParsedArgs, worktree: string, brief: string): string[] {
  const { engine, model, effort, readOnly } = args;
  if (engine === "claude") {
    const cmd = [exe, "-p", brief];
    if (model) cmd.push("--model", model);
    if (effort) cmd.push("--effort", effort);
    cmd.push(...(readOnly ? ["--permission-mode", "plan"] : ["--dangerously-skip-permissions"]));
    return cmd;
  }
  if (engine === "codex") {
    const cmd = [exe, "exec", "-C", worktree];
    if (model) cmd.push("-m", model);
    if (effort) cmd.push("-c", `model_reasoning_effort="${effort}"`);
    if (readOnly) cmd.push("-s", "read-only");
    else cmd.push("--dangerously-bypass-approvals-and-sandbox", "--dangerously-bypass-hook-trust");
    cmd.push(brief);
    return cmd;
  }
  if (engine === "copilot") {
    // The brief goes in on stdin.
    const cmd = [exe, "-C", worktree];
    if (model) cmd.push("--model", model);
    if (effort) cmd.push("--reasoning-effort", effort);
    if (readOnly) {
      // With --mode plan, Copilot writes a plan and stops instead of doing the work.
      const git = ["status", "diff", "log", "show", "rev-parse", "ls-files", "grep"];
      cmd.push("--allow-tool=read", ...git.map((c) => `--allow-tool=shell(git ${c})`));
      cmd.push("--deny-tool=write");
    } else {
      cmd.push("--allow-all");
    }
    cmd.push("--trust-folder", "--no-ask-user", "-s", "--stream", "off");
    return cmd;
  }
  const cmd = [exe];
  if (model) cmd.push("--model", model);
  if (effort) cmd.push("--effort", effort);
  if (readOnly) cmd.push("--mode", "plan");
  else {
    cmd.push("--mode", "accept-edits", "--dangerously-skip-permissions");
    cmd.push("--settings", '{"enableTerminalSandbox":false}');
  }
  cmd.push("-p", brief);
  return cmd;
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
  if (args.model) remoteArgs.push("--model", args.model);
  if (args.effort) remoteArgs.push("--effort", args.effort);
  if (args.timeout !== DEFAULT_TIMEOUT) remoteArgs.push("--timeout", String(args.timeout));
  if (args.outDir) remoteArgs.push("--out-dir", args.outDir);
  if (args.readOnly) remoteArgs.push("--read-only");
  if (args.dryRun) remoteArgs.push("--dry-run");

  const quoted = remoteArgs.map(shellQuote).join(" ");
  const remoteScript = `export PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/bin:$PATH"; exec ${quoted}`;
  return ["ssh", "-o", "BatchMode=yes", args.ssh!, remoteScript];
}

function gitDirOf(worktree: string): string | null {
  const res = Bun.spawnSync(["git", "-C", worktree, "rev-parse", "--git-dir"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) return null;
  const raw = res.stdout.toString().trim();
  if (!raw) return null;
  return isAbsolute(raw) ? raw : resolve(worktree, raw);
}

export function resolveDefaultOutDir(worktree: string, stamp: string, engine: Engine): string {
  const gitDir = gitDirOf(worktree);
  if (gitDir) return join(gitDir, "logic-delegate", `${stamp}-${engine}`);
  return join(worktree, ".scratch", "logic-delegate", `${stamp}-${engine}`);
}

async function run(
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
  const logPath = join(outDir, "output.log");

  if (!args.dryRun) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(briefPath, briefText, "utf8");
  }

  const env = configureEnv();
  const exe = Bun.which(args.engine, { PATH: env.PATH }) ?? args.engine;
  const started = Date.now();
  const { code, output } = await run(
    buildCmd(exe, args, worktree, briefText),
    worktree,
    logPath,
    args.timeout,
    args.dryRun,
    env,
    args.engine === "copilot" ? briefText : undefined
  );
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`engine=${args.engine} duration=${secs}s exit=${code}`);
  console.log(`brief=${briefPath} output=${logPath}`);
  if (output.trim()) {
    const lines = output.trim().split(/\r?\n/);
    console.log(lines.length > TAIL_LINES ? `--- last ${TAIL_LINES} lines ---` : "--- output ---");
    console.log(lines.slice(-TAIL_LINES).join("\n"));
  }
  return code;
}

if (import.meta.main) {
  process.exit(await main());
}
