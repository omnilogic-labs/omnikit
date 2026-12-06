// What /sweep reports: external worker jobs that finished, still run or went
// stale; the coordinator ledger's head and disk line; and worktree lanes left
// clean and idle. register.tsx gathers the facts; these functions are pure.
// A coordinator's periodic watch runs /sweep, so the timer and the manual
// command share this one implementation.

// A running job whose output has not changed for this long is stale.
export const STALE_AFTER_MS = 20 * 60_000;
// A clean lane whose last commit is older than this is idle.
export const IDLE_LANE_SEC = 24 * 60 * 60;

export type SweepJob = {
  id: string;
  engine: string;
  status: string;
  exitCode: number | null;
  startedAt: number;
  endedAt: number | null;
  timeoutSec: number;
};

export type JobFacts = {
  // When the job's stream.jsonl last changed, by job id (absent: unknown).
  outputAt: Record<string, number | null>;
  // The first line of the job's final message, by job id.
  summary: Record<string, string>;
};

const mins = (ms: number) => `${Math.max(0, Math.round(ms / 60_000))} min`;

// One line per job worth a look: finished since `since`, still running, or stale.
export function jobLines(jobs: SweepJob[], facts: JobFacts, now: number, since: number): string[] {
  const done: string[] = [];
  const running: string[] = [];
  const stale: string[] = [];
  for (const j of jobs) {
    if (j.status !== "running") {
      if ((j.endedAt ?? 0) > since) {
        const said = facts.summary[j.id] ?? "";
        done.push(`  done ${j.engine} ${j.id} exit ${j.exitCode ?? "?"}${said ? `: ${said}` : ""}`);
      }
      continue;
    }
    const out = facts.outputAt[j.id] ?? j.startedAt;
    const quiet = now - out;
    const pastLimit = now > j.startedAt + (j.timeoutSec + 120) * 1000;
    const line = `${j.engine} ${j.id} ${mins(now - j.startedAt)} old, output ${mins(quiet)} ago`;
    if (quiet >= STALE_AFTER_MS || pastLimit) stale.push(`  STALE ${line}`);
    else running.push(`  running ${line}`);
  }
  const head = `Workers: ${done.length} finished since the last sweep, ${running.length} running, ${stale.length} stale`;
  return [head, ...done, ...running, ...stale];
}

// The ledger status head (run, Now, wave and state lines) and its Disk line.
export function ledgerLines(status: string, head = 8): string[] {
  const lines = status.split("\n").filter((l) => l.trim() !== "");
  if (lines.length === 0) return [];
  const disk = lines.filter((l) => l.startsWith("Disk: "));
  const top = lines.filter((l) => !l.startsWith("Disk: ")).slice(0, head);
  return ["Ledger:", ...top.map((l) => `  ${l}`), ...disk.map((l) => `  ${l}`)];
}

// Lanes from "name<TAB>state<TAB>last commit (unix s)<TAB>path" lines that are
// clean and idle for more than a day.
export function idleLanes(listing: string, nowSec: number): string[] {
  const idle = listing
    .split("\n")
    .map((l) => l.split("\t"))
    .filter(([name, state, at]) => name && state === "clean" && nowSec - Number(at) > IDLE_LANE_SEC)
    .map(
      ([name, , at, path]) =>
        `  ${name} (${Math.floor((nowSec - Number(at)) / 86400)}d idle, ${path})`
    );
  return idle.length === 0 ? [] : ["Lanes clean and idle over a day (release them):", ...idle];
}

// The whole report, and the prompt that hands it to the session.
export function sweepReport(parts: string[][]): string {
  return parts
    .filter((p) => p.length > 0)
    .flat()
    .join("\n");
}

export const sweepPrompt = (report: string) =>
  `/sweep found the following. Act on what needs it (collect finished workers' results, ask or stop ` +
  `stale ones, release idle lanes, free disk), then carry on.\n\n${report}`;
