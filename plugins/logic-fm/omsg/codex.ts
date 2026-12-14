// Codex sessions: which TUI is attached to a thread, and waking an idle one.
//
// The Codex TUI runs its threads on a shared app-server daemon, and the hooks
// run under that daemon, so the registered pid is the daemon's and outlives
// every TUI. The attached check is the TUI's own pid instead, found when the
// session registers: on Linux, the one `codex` TUI process with the thread's
// cwd and CODEX_HOME. Two candidates, none, another OS, or a `--no-daemon`
// session give no TUI pid, and such a session is never woken.
//
// Waking: when mail lands for a session whose TUI is still running and whose
// thread the daemon reports idle, `codex queue --thread <sid> --message <line>`
// starts a turn with the mail line as its prompt. The message is marked read
// first, so no hook hands it over a second time; if the queue call fails or
// takes too long, the mark is undone and the hooks deliver it on the next turn.
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, posix } from "node:path";
import { localHost } from "./paths";
import { isAlive, procInfo } from "./proc";
import type { Entry } from "./registry";
import { formatMail, holdForWake, releaseWake, type Rec } from "./store";

/** What the start hook records about a Codex session's TUI. */
export type CodexTui = {
  /** False when the hooks run in the TUI itself (`codex --no-daemon`): it cannot be queued into. */
  daemon: boolean;
  codexHome: string;
  tuiPid?: number;
  tuiStart?: string | null;
};

/** Codex subcommands that are not the interactive TUI. */
const NOT_TUI = new Set([
  "agents",
  "exec",
  "e",
  "review",
  "login",
  "logout",
  "mcp",
  "mcp-server",
  "plugin",
  "app-server",
  "remote-control",
  "completion",
  "update",
  "doctor",
  "sandbox",
  "debug",
  "apply",
  "a",
  "queue",
  "archive",
  "delete",
  "migrate-rollouts",
  "migrate-nfs-db",
  "unarchive",
  "cloud",
  "exec-server",
  "features",
  "help",
]);

/** Total time `omsg send` may spend on one wake: the idle check plus `codex queue`. */
export const WAKE_BUDGET_MS = 1500;
const CHECK_MS = 500;

export function codexHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME || join(env.HOME || homedir(), ".codex");
}

export const controlSocket = (home: string) =>
  posix.join(home, "app-server-control", "app-server-control.sock");

const base = (s: string) => basename(s).replace(/\.(exe|js|mjs|cjs)$/i, "");

function argvOf(pid: number): string[] {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
  } catch {
    return [];
  }
}

/** The arguments after `codex` (argv[0] or, for `node codex.js` and scripts, argv[1]), or null. */
function codexArgs(argv: string[]): string[] | null {
  for (const i of [0, 1]) if (argv[i] && base(argv[i]) === "codex") return argv.slice(i + 1);
  return null;
}

function realCwd(pid: number | "self", dir?: string): string | null {
  try {
    return realpathSync(dir ?? `/proc/${pid}/cwd`);
  } catch {
    return null;
  }
}

function homeOf(pid: number): string | null {
  try {
    const env: NodeJS.ProcessEnv = {};
    for (const kv of readFileSync(`/proc/${pid}/environ`, "utf8").split("\0")) {
      const at = kv.indexOf("=");
      if (at > 0) env[kv.slice(0, at)] = kv.slice(at + 1);
    }
    return codexHome(env);
  } catch {
    return null;
  }
}

/**
 * Find the TUI attached to a Codex session from inside its hook: `daemon` is the
 * hook's host pid. Linux only; elsewhere, and whenever the answer is not one
 * process, there is no tuiPid and the session is never woken.
 */
export function findTui(daemon: number, cwd: string, home = codexHome()): CodexTui {
  const out: CodexTui = { daemon: true, codexHome: home };
  if (process.platform !== "linux") return out;
  const host = codexArgs(argvOf(daemon));
  if (host && !host.includes("app-server")) return { ...out, daemon: false };
  const want = realCwd("self", cwd);
  if (!want) return out;
  const hits: number[] = [];
  let pids: string[] = [];
  try {
    pids = readdirSync("/proc").filter((d) => /^\d+$/.test(d));
  } catch {
    return out;
  }
  for (const d of pids) {
    const pid = Number(d);
    if (pid === daemon || pid === process.pid) continue;
    const args = codexArgs(argvOf(pid));
    if (!args || args.some((a) => NOT_TUI.has(a))) continue;
    if (realCwd(pid) !== want || homeOf(pid) !== home) continue;
    hits.push(pid);
  }
  // A launcher (`node codex.js`) and the native TUI it runs are one session:
  // keep the innermost.
  const inner = hits.filter((p) => !hits.some((q) => q !== p && isAncestor(p, q)));
  if (inner.length !== 1) return out;
  const p = procInfo(inner[0]);
  return p ? { ...out, tuiPid: p.pid, tuiStart: p.start } : out;
}

function isAncestor(a: number, of: number): boolean {
  let cur = procInfo(of);
  for (let i = 0; cur && cur.ppid > 1 && i < 64; i++) {
    if (cur.ppid === a) return true;
    cur = procInfo(cur.ppid);
  }
  return false;
}

/** True while the recorded TUI runs. Undefined when the entry has no TUI pid. */
export function tuiAlive(a: { tuiPid?: number; tuiStart?: string | null }): boolean | undefined {
  if (!a.tuiPid) return undefined;
  return isAlive(a.tuiPid, a.tuiStart);
}

/**
 * Ask the session's daemon for the thread's status over its control socket
 * (JSON-RPC over a WebSocket): "idle", "active", "notLoaded", ..., or null when
 * the daemon does not answer in time.
 */
export async function threadStatus(
  home: string,
  sid: string,
  ms = CHECK_MS
): Promise<string | null> {
  return await new Promise<string | null>((done) => {
    let ws: WebSocket;
    let settled = false;
    const finish = (v: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {}
      done(v);
    };
    const timer = setTimeout(() => finish(null), ms);
    try {
      ws = new WebSocket(`ws+unix://${controlSocket(home)}`);
    } catch {
      return finish(null);
    }
    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          id: 1,
          method: "initialize",
          params: { clientInfo: { name: "omsg", version: "1" } },
        })
      );
    ws.onmessage = (e) => {
      let m: any;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (m.id === 1) {
        if (m.error) return finish(null);
        ws.send(JSON.stringify({ method: "initialized" }));
        ws.send(JSON.stringify({ id: 2, method: "thread/read", params: { threadId: sid } }));
      } else if (m.id === 2) {
        const t = m.result?.thread?.status?.type;
        finish(typeof t === "string" ? t : null);
      }
    };
    ws.onerror = () => finish(null);
    ws.onclose = () => finish(null);
  });
}

/** Why a message was or was not used to wake its recipient. */
export type Wake = "woke" | "not-codex" | "no-tui" | "closed" | "busy" | "read" | "failed";

/**
 * Wake an idle Codex recipient of `rec` with `codex queue`. Never throws and
 * never takes much longer than WAKE_BUDGET_MS.
 */
export async function wakeCodex(entry: Entry, rec: Rec, budget = WAKE_BUDGET_MS): Promise<Wake> {
  if (entry.tool !== "codex" || entry.host !== localHost() || !entry.sid) return "not-codex";
  if (!entry.tuiPid || entry.daemon === false || !entry.codexHome) return "no-tui";
  if (!tuiAlive(entry) || !entry.live) return "closed";
  const t0 = Date.now();
  const status = await threadStatus(entry.codexHome, entry.sid, Math.min(CHECK_MS, budget));
  // A running turn takes its mail from the hooks; anything but idle is not ours to wake.
  if (status !== "idle") return "busy";
  const names = [entry.name, ...(entry.inherits || [])];
  if (!holdForWake(entry.key, names, rec)) return "read";
  const ok = await queue(entry.codexHome, entry.sid, formatMail([rec]), budget - (Date.now() - t0));
  if (ok) return "woke";
  releaseWake(entry.key, rec);
  return "failed";
}

async function queue(home: string, sid: string, line: string, ms: number): Promise<boolean> {
  if (ms <= 0) return false;
  let p: ReturnType<typeof Bun.spawn>;
  try {
    p = Bun.spawn(["codex", "queue", "--thread", sid, "--message", line], {
      env: { ...process.env, CODEX_HOME: home },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
  } catch {
    return false; // codex is not on PATH
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), ms)));
  const code = await Promise.race([p.exited, late]);
  clearTimeout(timer);
  if (code === null) {
    // Too slow: stop it and let the hooks deliver. If it queued anyway, the
    // model sees the message twice, which beats never.
    try {
      p.kill("SIGKILL");
    } catch {}
    return false;
  }
  return code === 0;
}
