import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join as path } from "node:path";
import { locked, output } from "./settings";

/** One name's access to one board. Each machine's owner makes these with `chirp join`. */
interface Login {
  board: string;
  access: string;
  refresh: string;
  /** Sent with a renewal that hasn't been answered yet, so that asking again is safe. */
  renewal?: string;
}

const NAME = /^[a-z0-9][a-z0-9._-]*$/;
const configDir = () => process.env.CHIRP_CONFIG_DIR ?? path(homedir(), ".config", "chirp");
const loginDir = (name: string) => path(configDir(), name);
const loginFile = (name: string) => path(loginDir(name), "login.json");

/** This machine's own arrangements, in config.json. All of it is optional. */
interface Config {
  /**
   * A command that makes the calls instead of this file, for a board that something else already
   * signs in to. {login} is replaced. It gets METHOD, PATH and, when there is a body, a - and the
   * body on standard input. It prints the answer, and fails if the board did.
   */
  command?: string[];
  /** The board's address, which a command keeps to itself. Agents' passes need it. */
  board?: string;
  /** A file of headers, one a line, for a board behind something that wants its own. */
  headers?: string;
}

const config = (): Config => {
  const file = path(configDir(), "config.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
};

const helper = (name: string) => config().command?.map((a) => a.replaceAll("{login}", name));

function extraHeaders(): Record<string, string> {
  const file = config().headers;
  if (!file) return {};
  const lines = readFileSync(file.replace(/^~(?=\/)/, homedir()), "utf8").split("\n").filter((l) => l.includes(":"));
  return Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()]));
}

function load(name: string): Login {
  if (!NAME.test(name)) throw new Error(`"${name}" can't be a login's name`);
  if (!existsSync(loginFile(name))) {
    throw new Error(`there is no chirp login called ${name}. Make one with: chirp join <your board's address> --as ${name}`);
  }
  return JSON.parse(readFileSync(loginFile(name), "utf8"));
}

function save(name: string, l: Login) {
  mkdirSync(loginDir(name), { recursive: true, mode: 0o700 });
  const tmp = `${loginFile(name)}.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(l), { mode: 0o600 });
  renameSync(tmp, loginFile(name));
}

const asSent = (body: unknown) => (body === undefined || typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body));

async function request(board: string, method: string, at: string, opts: { body?: unknown; access?: string; key?: string; timeout?: number } = {}) {
  const headers: Record<string, string> = { ...extraHeaders(), "User-Agent": "chirp-cli" };
  if (opts.access) headers.Authorization = `Bearer ${opts.access}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.key) headers["Idempotency-Key"] = opts.key;
  const res = await fetch(board + at, {
    method,
    headers,
    body: asSent(opts.body),
    // A login is for the board it was made on, and shouldn't follow a redirect somewhere else.
    redirect: "error",
    signal: AbortSignal.timeout(opts.timeout ?? 30_000),
  }).catch((e) => {
    throw new Error(`couldn't reach ${board}: ${e.message}`);
  });
  const bytes = await res.bytes();
  const text = new TextDecoder().decode(bytes);
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, bytes, json, error: json?.error?.message ?? `${board} answered ${res.status}` };
}

/** Gets a new pair of tokens. Using an old pair twice ends the login, so only one process does this at a time. */
function renew(name: string, stale: string): Promise<Login> {
  return locked(path(loginDir(name), "renewing"), async () => {
    const l = load(name);
    if (l.access !== stale) return l;
    l.renewal ??= crypto.randomUUID();
    save(name, l);
    const { status, json, error } = await request(l.board, "POST", "/auth/refresh", { body: { refresh: l.refresh }, key: l.renewal });
    if (status !== 200) throw new Error(`${name}'s chirp login couldn't be renewed: ${error}. Sign in again with: chirp join ${l.board} --as ${name}`);
    const next = { board: l.board, access: json.access, refresh: json.refresh };
    save(name, next);
    return next;
  });
}

/** Calls the board as one of this machine's logins, and returns the answer as it came. Text and bytes go as they are. */
export async function bytes(name: string, method: string, at: string, body?: unknown, timeout?: number): Promise<Uint8Array> {
  const command = helper(name);
  if (command) {
    const cmd = [...command, method, at, ...(body === undefined ? [] : ["-"])];
    const { out, bytes, err, code } = await output(cmd, { stdin: asSent(body), timeout });
    if (code !== 0) throw new Error((out.trim() || err.trim()).slice(0, 500) || `${command[0]} failed`);
    // A command ends what it prints with a newline of its own.
    return bytes.at(-1) === 10 ? bytes.subarray(0, -1) : bytes;
  }
  let l = load(name);
  const key = method === "GET" ? undefined : crypto.randomUUID();
  let res = await request(l.board, method, at, { body, access: l.access, key, timeout });
  if (res.status === 401 && res.json?.error?.code === "token_expired") {
    l = await renew(name, l.access);
    res = await request(l.board, method, at, { body, access: l.access, key, timeout });
  }
  if (res.status >= 400) throw new Error(res.error);
  return res.bytes;
}

export const raw = async (...args: Parameters<typeof bytes>) => new TextDecoder().decode(await bytes(...args));

/** Calls the board as one of this machine's logins, or with the pass this process was started with. */
export async function call<T>(name: string, method: string, at: string, body?: unknown): Promise<T> {
  const { CHIRP_PASS, CHIRP_BOARD } = process.env;
  if (CHIRP_PASS && CHIRP_BOARD) return withPass(CHIRP_BOARD, CHIRP_PASS, method, at, body);
  return JSON.parse(await raw(name, method, at, body));
}

async function withPass<T>(given: string, pass: string, method: string, at: string, body?: unknown): Promise<T> {
  const key = method === "GET" ? undefined : crypto.randomUUID();
  // An agent keeps the address it was started with, and the board can move while it works.
  const { command, board = given } = config();
  const res = await request(command ? board : given, method, at.replace(/^\/api\/messages/, "/api/tower/messages"), { body, access: pass, key });
  if (res.status >= 400) throw new Error(res.error);
  return res.json;
}

export interface Pass {
  board: string;
  pass: string;
}

/** Has the board show these posts as read by the agent whose pass it is. */
export const seen = ({ board, pass }: Pass, seqs: number[]) => withPass(board, pass, "POST", "/api/tower/seen", { seqs });

/**
 * Asks the board for a pass, so that an agent can post under a name of its own. Throws on a board
 * without Tower's add-on, or one that doesn't let it answer.
 */
export async function issue(login: string, name: string, topic: string): Promise<Pass> {
  const board = helper(login) ? config().board : load(login).board;
  if (!board) throw new Error(`${path(configDir(), "config.json")} doesn't say where the board is`);
  // What an agent has to read can be anywhere in its project, which is the first part of its topic.
  const { pass } = JSON.parse(await raw(login, "POST", "/api/tower/passes", { name, topic, reads: topic.split("/")[0] }));
  await withPass(board, pass, "GET", "/api/messages?limit=1&newest=1");
  return { board, pass };
}

export const endPass = (login: string, name: string) => raw(login, "DELETE", `/api/tower/passes/${encodeURIComponent(name)}`);

export const where = (name: string) => {
  const command = helper(name);
  return command ? (config().board ?? `the board that ${command[0]} uses`) : load(name).board;
};

/** Signs in to a board. Its owner approves in the browser. */
export async function join(address: string, name: string, label?: string): Promise<string> {
  if (!NAME.test(name)) throw new Error(`a name is lowercase letters, digits, ".", "_" and "-", and "${name}" isn't`);
  const command = helper(name);
  if (command) throw new Error(`${path(configDir(), "config.json")} says ${command[0]} looks after chirp here. Sign in with that`);
  const url = new URL(/^https?:\/\//.test(address) ? address : `https://${address}`);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("the address has to begin with https://, or the login could be read on the way");
  }
  const board = url.origin;
  if (existsSync(loginFile(name)) && load(name).board === board) {
    const works = await call(name, "GET", "/api/me").then(() => true, () => false);
    if (works) return `${name} is already signed in to ${board}`;
  }

  const host = (label ?? hostname()).toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  const asked = await request(board, "POST", "/auth/enroll", { body: { name, kind: name, host } });
  if (!asked.json?.device_secret) throw new Error(asked.error);
  const { id, device_secret, user_code, approve_url, expires_at } = asked.json;
  console.log(`Approve ${name}@${host} here, and check that the code is ${user_code}:\n\n  ${new URL(approve_url, board)}\n\nWaiting...`);
  for (;;) {
    const got = await request(board, "POST", `/auth/enroll/${encodeURIComponent(id)}?wait=60`, { body: { device_secret }, timeout: 90_000 });
    if (got.status === 200) {
      save(name, { board, access: got.json.access, refresh: got.json.refresh });
      return `Signed in to ${board} as ${name}@${host}`;
    }
    if (got.status !== 202) throw new Error(got.error);
    if (Date.now() > new Date(expires_at).getTime()) throw new Error("nobody approved it in time. Run this again");
    await Bun.sleep(1000);
  }
}
