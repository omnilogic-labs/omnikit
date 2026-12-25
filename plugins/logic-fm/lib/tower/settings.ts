import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join, resolve, sep } from "node:path";
import { configureEnv } from "../delegate";

export interface Tool {
  run: string[];
  about: string;
  /** Who gets it, when that isn't Tower. */
  for?: "tickets";
}

export interface Settings {
  /** Short name, used for the state folder and in agents' names. */
  name: string;
  /** What this Tower goes by among others with the same login. The first is its name now, and what it claimed under the rest is still its own. */
  names: string[];
  /** The repo's main checkout. */
  repo: string;
  /** The chirp topic Tower listens to. Every thread is under it. */
  topic: string;
  /** Who Tower works for, as chirp names them. */
  owner: string;
  /** The branch finished work lands on. */
  main: string;
  /** Whether the clone Tower runs from is kept up to date. */
  update: boolean;
  lanes: { task: number; landing: number };
  land: { min: number; max: number };
  /** Prints a ticket. {ticket} is replaced. */
  ticket: string[];
  /** Makes a worktree called {name}, and prints its path last. */
  claim: string[];
  /** Prints a ticket's title and address, as JSON, for its thread to show. */
  about: string[];
  route: {
    /** Prints the ticket's own routing choice, if it has one. */
    field?: string[];
    /** That choice, as the CLI and options it means. An empty list means nobody is sent. */
    map: Record<string, string[]>;
    /** Decides when that doesn't. Gets the question on stdin. */
    ask: string[];
  };
  /** Starts whoever looks after the tickets, who gets each request on stdin. */
  tickets: string[];
  /** Each chirp login, by CLI. */
  logins: Record<string, string>;
  tools: Record<string, Tool | null>;
}

const DEFAULTS = {
  main: "main",
  update: true,
  lanes: { task: 3, landing: 1 },
  land: { min: 3, max: 7 },
  // Outside a terminal, --comments prints the comments without the ticket itself.
  ticket: ["gh", "issue", "view", "{ticket}", "--json", "title,body,labels,comments"],
  claim: ["logic-wt", "create", "{name}"],
  about: ["gh", "issue", "view", "{ticket}", "--json", "title,url"],
  route: {
    map: {},
    ask: ["claude", "-p", "--model", "sonnet", "--tools", "", "--strict-mcp-config", "--no-session-persistence"],
  },
  tickets: ["claude", "-p", "--model", "sonnet", "--effort", "medium", "--no-session-persistence"],
  logins: { tower: "claude", claude: "claude", agy: "agy" },
  tools: {
    tickets: { run: ["logic-tickets"], about: "Someone who files, changes and reads tickets for you, and answers in a line or two." },
    gh: { run: ["gh"], about: "GitHub's CLI.", for: "tickets" },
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

const stateRoot = (name: string) => join(process.env.TOWER_STATE_DIR ?? join(homedir(), ".local", "state", "tower"), name);

/** What differs from machine to machine, so a repo can't say it. */
const MACHINE = ["repo", "name", "names", "logins"];

/** Throws if something in a settings file can't be right. */
function check(s: any): Partial<Settings> {
  if (typeof s !== "object" || !s || Array.isArray(s)) throw new Error("it isn't a JSON object");
  for (const [key, of] of [["lanes", ["task", "landing"]], ["land", ["min", "max"]]] as const) {
    for (const k of of) {
      const n = s[key]?.[k];
      if (n !== undefined && !(Number.isInteger(n) && n > 0)) throw new Error(`"${key}.${k}" has to be a whole number above 0`);
    }
  }
  return s;
}

/**
 * What a repo says for every machine, in .agents/tower/settings.json. It is read from the main checkout each time, so a change
 * counts as soon as it is there. When it can't be used, what it said before does, because Tower has to run to have it put right.
 */
function fromRepo(repo: string, name: string): Partial<Settings> {
  const file = join(repo, ".agents", "tower", "settings.json");
  const before = join(stateRoot(name), "repo-settings.json");
  if (!existsSync(file)) return {};
  const text = readFileSync(file, "utf8");
  try {
    const s = check(JSON.parse(text));
    const own = MACHINE.find((key) => key in s);
    if (own) throw new Error(`"${own}" belongs in each machine's own settings`);
    if (!existsSync(before) || readFileSync(before, "utf8") !== text) {
      mkdirSync(stateRoot(name), { recursive: true });
      writeFileSync(`${before}.${process.pid}`, text);
      renameSync(`${before}.${process.pid}`, before);
    }
    return s;
  } catch (e) {
    const why = (e as Error).message;
    if (!existsSync(before)) throw new Error(`${file}: ${why}`);
    console.error(`${file} can't be used, so what it said before still counts: ${why}`);
    return JSON.parse(readFileSync(before, "utf8"));
  }
}

/** A machine's own settings, on top of what the repo says, on top of the defaults. */
export function load(path: string): Settings {
  const machine = check(JSON.parse(readFileSync(path, "utf8")));
  if (typeof machine.repo !== "string" || !machine.repo) throw new Error(`${path}: "repo" is missing`);
  const repo = realpathSync(machine.repo.replace(/^~(?=\/|$)/, homedir()));
  const name = machine.name ?? basename(path, ".json");
  const shared = fromRepo(repo, name);
  const s = { ...DEFAULTS, ...shared, ...machine } as Settings;
  for (const key of ["topic", "owner"] as const) {
    if (typeof s[key] !== "string" || !s[key]) throw new Error(`"${key}" is missing. It goes in ${path}, or in the repo's .agents/tower/settings.json`);
  }
  const logins = { ...DEFAULTS.logins, ...machine.logins };
  const names = machine.names ?? [logins.tower];
  // They become part of refs and topics.
  if (!Array.isArray(names) || !names.length || !names.every((n) => /^[a-z0-9][a-z0-9._-]*$/.test(n))) {
    throw new Error(`${path}: "names" has to be a list of names in lowercase letters, digits, ".", "_" and "-"`);
  }
  const tools = { ...DEFAULTS.tools } as Record<string, Tool | null>;
  for (const more of [shared.tools, machine.tools]) {
    for (const [name, t] of Object.entries(more ?? {})) tools[name] = t && { ...DEFAULTS.tools[name], ...tools[name], ...t };
  }
  return {
    ...s,
    name,
    repo,
    lanes: { ...DEFAULTS.lanes, ...shared.lanes, ...machine.lanes },
    land: { ...DEFAULTS.land, ...shared.land, ...machine.land },
    route: { ...DEFAULTS.route, ...shared.route, ...machine.route },
    logins,
    names,
    tools,
  };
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
  const dir = stateRoot(s.name);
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

/** This plugin's commands are bash scripts, which Windows can't start, so there they are run as what they stand for. */
const OWN: Record<string, string> = { chirp: "chirp.ts", "logic-dispatch": "dispatch.ts", "logic-route": "route.ts", "logic-tickets": "tickets.ts" };

/** Runs one program without a shell and returns what it printed, as text and as it was. */
export async function output(cmd: string[], opts: { cwd?: string; env?: Record<string, string>; stdin?: string | Uint8Array; timeout?: number } = {}) {
  const env = opts.env ?? (process.env as Record<string, string>);
  if (process.platform === "win32" && OWN[cmd[0]]) cmd = [process.execPath, join(import.meta.dir, OWN[cmd[0]]), ...cmd.slice(1)];
  const exe = /[\\/]/.test(cmd[0]) ? cmd[0] : (Bun.which(cmd[0], { PATH: env.PATH }) ?? cmd[0]);
  const proc = Bun.spawn([exe, ...cmd.slice(1)], {
    cwd: opts.cwd,
    env,
    stdin: opts.stdin === undefined ? "ignore" : new Response(opts.stdin),
    stdout: "pipe",
    stderr: "pipe",
    timeout: opts.timeout ?? 120_000,
    windowsHide: true,
  });
  const [bytes, err, code] = await Promise.all([
    new Response(proc.stdout).bytes(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { out: new TextDecoder().decode(bytes), bytes, err, code };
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
