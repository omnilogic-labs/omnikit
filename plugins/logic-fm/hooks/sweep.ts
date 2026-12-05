// Picks the subagents that finished their work and are still listed, for the
// sweep in register.tsx to stop.
//
// Claude Code drops a finished subagent from its list 30 seconds after its
// turn ends, unless something the agent started is still there: a background
// shell (a dev server it never stopped), a monitor, a workflow or a child
// agent. The agent then stays listed as "waiting on its own background work"
// until something calls TaskStop on it, for hours when nothing does. That is
// the one state a sweep stops. TaskStop refuses an agent that is plainly
// finished, and the engine drops that one by itself.
//
// Pure: the caller hands in the agent list ($.agent.list()), when each agent
// was last active, and the time.

// How often a session looks for finished agents.
export const SWEEP_EVERY_MS = 20 * 60_000;
// How long ago an agent must last have been active before a sweep stops it.
// An agent waiting on a build or a test run it left in the background is woken
// when that ends, and most end well inside this.
export const SWEEP_QUIET_MS = 10 * 60_000;

// The fields of an AgentInfo the rules read.
export type SweepAgent = {
  id: string;
  kind: string;
  type: string;
  status: string;
  taskStatus: string;
  parentId?: string;
  spawnedBy?: string;
  description: string;
};

// Ended its turn and is listed only because of what it started. An agent a
// plugin spawned is that plugin's to end.
const held = (a: SweepAgent) =>
  a.kind === "local_agent" &&
  a.taskStatus === "completed" &&
  a.status === "waiting" &&
  a.spawnedBy === undefined;

// Finished with nothing holding it: the engine drops it by itself, and
// stopping the agent above it does not touch it.
const gone = (a: SweepAgent) =>
  a.taskStatus === "failed" ||
  a.taskStatus === "killed" ||
  (a.taskStatus === "completed" && a.status === "completed");

// The agents a sweep stops now, children before their parents.
//
// An agent is stopped only when it ended its turn, is still listed because of
// what it started, was last active at least SWEEP_QUIET_MS ago (one with no
// time on record never is), and `keep` does not hold it back. Stopping an
// agent also ends every agent under it that is running or waiting, so an agent
// with anything under it that these rules would not stop is left alone.
export function sweepable(
  agents: readonly SweepAgent[],
  lastActive: ReadonlyMap<string, number>,
  now: number,
  keep: (agent: SweepAgent) => boolean = () => false
): SweepAgent[] {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const children = new Map<string, SweepAgent[]>();
  for (const a of agents) {
    if (a.parentId === undefined) continue;
    children.set(a.parentId, [...(children.get(a.parentId) ?? []), a]);
  }

  const ripe = (a: SweepAgent) => {
    const at = lastActive.get(a.id);
    return held(a) && at !== undefined && now - at >= SWEEP_QUIET_MS && !keep(a);
  };
  // Whether ending `a` and everything under it cuts nothing short.
  const safe = new Map<string, boolean>();
  const isSafe = (a: SweepAgent): boolean => {
    const known = safe.get(a.id);
    if (known !== undefined) return known;
    // A loop of parents, which the engine never makes, stops nothing.
    safe.set(a.id, false);
    const answer = (gone(a) || ripe(a)) && (children.get(a.id) ?? []).every(isSafe);
    safe.set(a.id, answer);
    return answer;
  };

  const depth = (a: SweepAgent) => {
    const seen = new Set([a.id]);
    let up = a.parentId === undefined ? undefined : byId.get(a.parentId);
    while (up !== undefined && !seen.has(up.id)) {
      seen.add(up.id);
      up = up.parentId === undefined ? undefined : byId.get(up.parentId);
    }
    return seen.size;
  };

  return agents.filter((a) => ripe(a) && isSafe(a)).sort((a, b) => depth(b) - depth(a));
}

const named = (agents: readonly SweepAgent[]) =>
  agents.map((a) => `${a.id} (${a.description})`).join(", ");

// The notice the person sees in the transcript after a sweep stopped agents.
export function sweptNotice(stopped: readonly SweepAgent[]): string {
  const what = stopped.length === 1 ? "1 finished agent" : `${stopped.length} finished agents`;
  return `logic.fm stopped ${what} still listed: ${stopped.map((a) => a.description).join(", ")}`;
}

// The same for the model, which reads it at its next turn: the agents are
// gone from its list, and it did not stop them.
export function sweptNote(stopped: readonly SweepAgent[]): string {
  const minutes = Math.round(SWEEP_QUIET_MS / 60_000);
  return (
    `The logic-fm plugin stopped these subagents, which you no longer need to stop: ` +
    `${named(stopped)}. Each had ended its turn over ${minutes} minutes ago and was still ` +
    "listed only because of background work it had started (a shell, a monitor), which was " +
    "stopped with it. No reply is needed. If the work of one is still needed, send it a " +
    "message to resume it from its transcript."
  );
}
