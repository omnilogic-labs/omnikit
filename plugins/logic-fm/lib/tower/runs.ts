import { dlopen } from "bun:ffi";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Work } from "./ready";
import { locked, type Settings, stateDir } from "./settings";

/**
 * running   an agent is on it
 * ready     finished, with a branch to land
 * answered  finished, with nothing to land
 * landing   its branch is in a batch being landed
 * landed    its branch is on main
 * stuck, stopped, gone   no agent is on it any more
 */
export type Status = "running" | "ready" | "answered" | "landing" | "landed" | "stuck" | "stopped" | "gone";

export interface Run {
  id: string;
  kind: "task" | "landing";
  cli: string;
  options: string[];
  path: string;
  branch: string;
  thread: string;
  /** The last post on the thread when this began. */
  cursor: number;
  /** Tickets it does together with its own, on the same branch. */
  also?: string[];
  /** What its branch had when it finished. */
  commit?: string;
  /** Tickets being landed, and the work that goes with them. */
  tickets?: string[];
  work?: Work[];
  /** The conversation this carries on, how and when that one ended, and the last post it had read. */
  back?: { session: string; status?: Status; since: number; read?: number };
  status: Status;
  /** Its thread says which Tower it belongs to. */
  claimed?: boolean;
  pid?: number;
  born?: string;
  started: number;
  ended?: number;
}

/** The tickets an agent is on, its own first. */
export const tickets = (r: Pick<Run, "id" | "also">) => [r.id, ...(r.also ?? [])];

const file = (s: Settings, id: string) => join(stateDir(s), "runs", `${id}.json`);
export const logFile = (s: Settings, id: string) => join(stateDir(s), "runs", `${id}.log`);

function replace(path: string, text: string) {
  writeFileSync(`${path}.${process.pid}`, text);
  renameSync(`${path}.${process.pid}`, path);
}

export const save = (s: Settings, run: Run) => replace(file(s, run.id), JSON.stringify(run, null, 2));

/** The last post an agent has read. It is written down all along, because an agent can be cut off at any time. */
const readFile = (s: Settings, id: string) => join(stateDir(s), "runs", `${id}.read`);
export const saveRead = (s: Settings, id: string, seq: number) => replace(readFile(s, id), `${seq}`);
export const lastRead = (s: Settings, id: string) => (existsSync(readFile(s, id)) && Number(readFileSync(readFile(s, id), "utf8"))) || undefined;

export function get(s: Settings, id: string): Run | undefined {
  try {
    return JSON.parse(readFileSync(file(s, id), "utf8"));
  } catch {
    return undefined;
  }
}

export function all(s: Settings): Run[] {
  return readdirSync(join(stateDir(s), "runs"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => get(s, f.slice(0, -5)))
    .filter((r): r is Run => Boolean(r))
    .sort((a, b) => a.started - b.started);
}

let kernel32: ReturnType<typeof openKernel32> | undefined;
const openKernel32 = () =>
  dlopen("kernel32.dll", {
    OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
    GetProcessTimes: { args: ["u64", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  }).symbols;

/** Windows has no ps. A process that has ended can still be asked about while something holds on to it, and counts as gone. */
function bornOnWindows(pid: number): string {
  kernel32 ??= openKernel32();
  const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  const handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) return "";
  const [born, ended, inKernel, inUser] = Array.from({ length: 4 }, () => new BigUint64Array(1));
  const ok = kernel32.GetProcessTimes(handle, born, ended, inKernel, inUser);
  kernel32.CloseHandle(handle);
  return ok && !ended[0] ? `${born[0]}` : "";
}

/** When a process began. Together with its number it names one process, even after numbers are reused. */
export function bornAt(pid: number): string {
  // ps works this out from the clock on Linux, and its answer can move by a second.
  if (process.platform === "linux") {
    try {
      return readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "").split(" ")[19];
    } catch {
      return "";
    }
  }
  if (process.platform === "win32") return bornOnWindows(pid);
  const ps = Bun.spawnSync(["ps", "-o", "lstart=", "-p", `${pid}`], { stdout: "pipe", stderr: "ignore" });
  return ps.stdout.toString().trim();
}

export const alive = (r: Run) => Boolean(r.pid && r.born && bornAt(r.pid) === r.born);

const stopFile = (s: Settings, id: string) => join(stateDir(s), "runs", `${id}.stop`);

/** Asks whoever supervises a run to stop it. On Windows a signal would end the supervisor on the spot and leave its agent running. */
export function askToStop(s: Settings, r: Run) {
  if (process.platform === "win32") writeFileSync(stopFile(s, r.id), "");
  else process.kill(r.pid as number, "SIGTERM");
}
export const askedToStop = (s: Settings, id: string) => process.platform === "win32" && existsSync(stopFile(s, id));
export const forgetStop = (s: Settings, id: string) => rmSync(stopFile(s, id), { force: true });

/** Marks runs whose process has disappeared, and returns the ones it found. Call it while holding the lock. */
export function reap(s: Settings): Run[] {
  const lost = all(s).filter((r) => r.status === "running" && r.pid && !alive(r));
  for (const r of lost) {
    // It may have been gone for a while. Its log was written to for as long as it was there.
    const ended = statSync(logFile(s, r.id), { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
    save(s, { ...r, status: "gone", ended: Math.round(ended) });
    if (r.kind === "landing") release(s, r);
  }
  return lost;
}

/** Puts tickets a landing didn't land back to being ready. */
export function release(s: Settings, landing: Run) {
  for (const id of landing.tickets ?? []) {
    const r = get(s, id);
    if (r?.status === "landing") save(s, { ...r, status: "ready" });
  }
}

/** One process at a time may check the lanes and take one. */
export const alone = <T>(s: Settings, fn: () => T | Promise<T>) => locked(join(stateDir(s), "lock"), fn);
