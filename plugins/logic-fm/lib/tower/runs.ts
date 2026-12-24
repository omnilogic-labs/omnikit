import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Settings, stateDir } from "./settings";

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
  /** Tickets being landed. */
  tickets?: string[];
  status: Status;
  pid?: number;
  born?: string;
  started: number;
  ended?: number;
}

const file = (s: Settings, id: string) => join(stateDir(s), "runs", `${id}.json`);
export const logFile = (s: Settings, id: string) => join(stateDir(s), "runs", `${id}.log`);

export function save(s: Settings, run: Run) {
  const path = file(s, run.id);
  writeFileSync(`${path}.${process.pid}`, JSON.stringify(run, null, 2));
  renameSync(`${path}.${process.pid}`, path);
}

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
  const ps = Bun.spawnSync(["ps", "-o", "lstart=", "-p", `${pid}`], { stdout: "pipe", stderr: "ignore" });
  return ps.stdout.toString().trim();
}

export const alive = (r: Run) => Boolean(r.pid && r.born && bornAt(r.pid) === r.born);

/** Marks runs whose process has disappeared, and returns the ones it found. Call it while holding the lock. */
export function reap(s: Settings): Run[] {
  const lost = all(s).filter((r) => r.status === "running" && r.pid && !alive(r));
  for (const r of lost) {
    save(s, { ...r, status: "gone", ended: Date.now() });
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
export async function locked<T>(s: Settings, fn: () => T | Promise<T>): Promise<T> {
  const lock = join(stateDir(s), "lock");
  for (let i = 0; ; i++) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 60_000) rmSync(lock, { recursive: true, force: true });
      } catch {}
      if (i > 300) throw new Error(`${lock} is held by something else`);
      await Bun.sleep(100);
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
