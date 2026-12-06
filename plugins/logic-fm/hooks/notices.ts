// Pure rules for the notices the mod keeps out of the main conversation's way
// (register.tsx): a worker job's background-task notice when the job has a
// runner that reports it, and the warning when the context passes the
// handoff threshold.

import type { WorkerJob } from "../types";

// The job a background-task notice reports on, when a runner owns that job:
// the notice names the job's Bash task id or its description ("<engine>
// worker job <id>", as register.tsx starts it). null for any other notice.
export function ownedJob(jobs: readonly WorkerJob[], text: string): WorkerJob | null {
  for (const job of jobs) {
    if (job.agentId === null) continue;
    const byTask = job.taskId !== null && text.includes(`<task-id>${job.taskId}</task-id>`);
    if (byTask || text.includes(`worker job ${job.id}`)) return job;
  }
  return null;
}

// Whether the runner can still report the job: it is listed and was not
// stopped or failed. A runner that is gone leaves the notice to the main thread.
export function runnerReports(
  agents: readonly { id: string; status?: string; taskStatus?: string }[],
  agentId: string
): boolean {
  const agent = agents.find((a) => a.id === agentId);
  if (agent === undefined) return false;
  return !["killed", "failed", "stopped"].includes(agent.taskStatus ?? agent.status ?? "");
}

export const ownedNotice = (job: WorkerJob) =>
  `${job.engine} worker job ${job.id} ended: owned by runner ${job.agentId}; no action. ` +
  `Output: ${job.dir}`;

// The context size past which the main conversation is told to hand off, in
// tokens: LOGIC_FM_HANDOFF_TOKENS when set (0 turns the warning off), else 500k.
export const HANDOFF_TOKENS_DEFAULT = 500_000;
// After the first warning, another each time the context grows this much more.
export const HANDOFF_STEP = 50_000;

export function handoffThreshold(env: string | undefined): number {
  if (env === undefined || env.trim() === "") return HANDOFF_TOKENS_DEFAULT;
  const n = Number.parseInt(env, 10);
  return Number.isFinite(n) && n >= 0 ? n : HANDOFF_TOKENS_DEFAULT;
}

// The warning step the context has reached: -1 below the threshold (or with
// the warning off), 0 at the threshold, 1 a step past it, and so on.
export function handoffStep(tokens: number | undefined, threshold: number): number {
  if (threshold <= 0 || tokens === undefined || tokens < threshold) return -1;
  return Math.floor((tokens - threshold) / HANDOFF_STEP);
}

const k = (n: number) => `${Math.round(n / 1000)}k`;

export const handoffWarning = (tokens: number, threshold: number) =>
  `Context is at ${k(tokens)} tokens, past the ${k(threshold)} handoff threshold. ` +
  "Finish the step in hand, write the handoff, and continue in a fresh session.";
