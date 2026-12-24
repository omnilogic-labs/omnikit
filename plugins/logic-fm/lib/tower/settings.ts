import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join, resolve, sep } from "node:path";
import { configureEnv } from "../delegate";

export interface Tool {
  run: string[];
  about: string;
}

export interface Settings {
  /** Short name, used for the state folder and in agents' names. */
  name: string;
  /** The repo's main checkout. */
  repo: string;
  /** The chirp topic Tower listens to. Every thread is under it. */
  topic: string;
  /** Who Tower works for, as chirp names them. */
  owner: string;
  /** The branch finished work lands on. */
  main: string;
  lanes: { task: number; landing: number };
  land: { min: number; max: number };
  /** Prints a ticket. {ticket} is replaced. */
  ticket: string[];
  route: {
    /** Prints the ticket's own routing choice, if it has one. */
    field?: string[];
    /** That choice, as the CLI and options it means. An empty list means nobody is sent. */
    map: Record<string, string[]>;
    /** Decides when that doesn't. Gets the question on stdin. */
    ask: string[];
  };
  /** Each chirp login, by CLI. */
  logins: Record<string, string>;
  tools: Record<string, Tool | null>;
}

const DEFAULTS = {
  main: "main",
  lanes: { task: 3, landing: 1 },
  land: { min: 3, max: 7 },
  // Outside a terminal, --comments prints the comments without the ticket itself.
  ticket: ["gh", "issue", "view", "{ticket}", "--json", "title,body,labels,comments"],
  route: {
    map: {},
    ask: ["claude", "-p", "--model", "sonnet", "--tools", "", "--strict-mcp-config", "--no-session-persistence"],
  },
  logins: { tower: "claude", claude: "claude", agy: "agy" },
  tools: {
    gh: { run: ["gh"], about: "GitHub's CLI." },
    chirp: { run: ["chirp"], about: "The message board where agents and their owner talk." },
    wt: { run: ["logic-wt"], about: "Worktrees of this repo." },
    route: { run: ["logic-route"], about: "Picks the CLI, model and effort for a ticket." },
    claude: { run: ["logic-dispatch", "claude"], about: "Starts Claude on a ticket." },
    agy: { run: ["logic-dispatch", "agy"], about: "Starts Antigravity on a ticket." },
    land: { run: ["logic-dispatch", "land"], about: "Starts an agent that merges finished tickets together." },
    agents: { run: ["logic-dispatch", "agents"], about: "What is running, ready to land, or stopped." },
  } as Record<string, Tool>,
};

const configDir = () => process.env.TOWER_CONFIG_DIR ?? join(homedir(), ".config", "tower");

export function load(path: string): Settings {
  const s = JSON.parse(readFileSync(path, "utf8"));
  for (const key of ["repo", "topic", "owner"]) {
    if (typeof s[key] !== "string" || !s[key]) throw new Error(`${path}: "${key}" is missing`);
  }
  const repo = realpathSync(s.repo.replace(/^~(?=\/|$)/, homedir()));
  return {
    ...DEFAULTS,
    ...s,
    name: s.name ?? basename(path, ".json"),
    repo,
    lanes: { ...DEFAULTS.lanes, ...s.lanes },
    land: { ...DEFAULTS.land, ...s.land },
    route: { ...DEFAULTS.route, ...s.route },
    logins: { ...DEFAULTS.logins, ...s.logins },
    tools: { ...DEFAULTS.tools, ...s.tools },
  };
}

/**
 * What the repo itself says, in .agents/tower.md: a part for every agent, a part on which model does what, and the rest for
 * Tower. It is read from the main checkout each time, so a change counts as soon as it is there.
 */
export function guide(s: Settings): { tower: string; agents: string; models: string } {
  const file = join(s.repo, ".agents", "tower.md");
  const parts = existsSync(file) ? readFileSync(file, "utf8").split(/^(?=## )/m) : [];
  const named = (part: string) => part.match(/^## +(agents|models) *$/im)?.[1].toLowerCase();
  const text = (name?: string) =>
    parts
      .filter((p) => named(p) === name)
      .map((p) => (name ? p.replace(/^.*\n?/, "") : p).trim())
      .join("\n\n");
  return { tower: text(), agents: text("agents"), models: text("models") || readFileSync(join(import.meta.dir, "models.md"), "utf8") };
}

/** The settings file to use: the one Tower passed down, a named one, or the one for this folder. */
export function find(name?: string, cwd = process.cwd()): string {
  if (!name && process.env.TOWER_SETTINGS) return process.env.TOWER_SETTINGS;
  const dir = configDir();
  if (name) {
    const path = name.endsWith(".json") ? resolve(name) : join(dir, `${name}.json`);
    if (!existsSync(path)) throw new Error(`there is no ${path}`);
    return path;
  }
  const all = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
  const here = realpathSync(cwd);
  for (const f of all) {
    const { repo } = load(join(dir, f));
    if (here === repo || here.startsWith(repo + sep)) return join(dir, f);
  }
  throw new Error(`no settings for ${here}. They go in ${dir}/<name>.json`);
}

export function stateDir(s: Settings): string {
  const dir = join(process.env.TOWER_STATE_DIR ?? join(homedir(), ".local", "state", "tower"), s.name);
  mkdirSync(join(dir, "runs"), { recursive: true });
  return dir;
}

/** The environment every tool and agent gets. This plugin's commands work without being installed. */
export function toolEnv(settingsPath: string, extra: Record<string, string> = {}) {
  const env = configureEnv();
  // Tower is a Claude session, and what that session sets for itself isn't for the ones it starts.
  for (const k of Object.keys(env)) {
    if (/^CLAUDE(CODE$|_PID$|_EFFORT$|_CODE_)/.test(k) && !/^CLAUDE_CODE_(OAUTH_TOKEN$|USE_)/.test(k)) delete env[k];
  }
  const bin = join(import.meta.dir, "..", "..", "bin");
  env.PATH = [bin, ...(env.PATH ?? "").split(delimiter).filter((p) => p && p !== bin)].join(delimiter);
  return {
    ...env,
    TOWER_SETTINGS: settingsPath,
    GH_PROMPT_DISABLED: "1",
    GH_PAGER: "cat",
    PAGER: "cat",
    NO_COLOR: "1",
    ...extra,
  };
}

/** Runs one program without a shell and returns what it printed. */
export async function output(cmd: string[], opts: { cwd?: string; env?: Record<string, string>; stdin?: string; timeout?: number } = {}) {
  const env = opts.env ?? (process.env as Record<string, string>);
  const exe = cmd[0].includes("/") ? cmd[0] : (Bun.which(cmd[0], { PATH: env.PATH }) ?? cmd[0]);
  const proc = Bun.spawn([exe, ...cmd.slice(1)], {
    cwd: opts.cwd,
    env,
    stdin: opts.stdin === undefined ? "ignore" : new Response(opts.stdin),
    stdout: "pipe",
    stderr: "pipe",
    timeout: opts.timeout ?? 120_000,
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { out, err, code };
}

/** Runs something that only one process at a time may do. */
export async function locked<T>(lock: string, fn: () => T | Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        // Whoever made it is gone: nothing done under a lock takes this long.
        if (Date.now() - statSync(lock).mtimeMs > 60_000) rmSync(lock, { recursive: true, force: true });
      } catch {}
      if (i > 700) throw new Error(`${lock} is held by something else`);
      await Bun.sleep(100);
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
