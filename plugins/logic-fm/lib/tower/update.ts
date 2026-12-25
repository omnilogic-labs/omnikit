import { output } from "./settings";

/**
 * Brings the clone this runs from up to the branch it follows. A copy that isn't a clone, or follows nothing, stays as it is.
 * It only ever moves forward, and whatever is uncommitted stays. Says whether anything changed, or why it couldn't.
 */
export async function update(): Promise<{ changed?: boolean; why?: string }> {
  const git = async (args: string[], timeout: number) => {
    const r = await output(["git", "-C", import.meta.dir, ...args], { env: { ...(process.env as Record<string, string>), GIT_TERMINAL_PROMPT: "0" }, timeout });
    return { ok: r.code === 0, out: r.out.trim(), why: r.err.trim() || `git ${args[0]} failed or took too long` };
  };
  // Someone may keep a copy of this inside a repo of their own, which isn't for this to change.
  if ((await git(["rev-parse", "--show-prefix"], 10_000)).out !== "plugins/logic-fm/lib/tower/") return {};
  if (!(await git(["rev-parse", "-q", "--verify", "@{u}"], 10_000)).ok) return {};
  const fetched = await git(["fetch", "-q"], 20_000);
  if (!fetched.ok) return { why: fetched.why };
  if ((await git(["merge-base", "--is-ancestor", "@{u}", "HEAD"], 10_000)).ok) return {};
  // Ending this one halfway through would leave the clone half changed, so it gets long enough.
  const moved = await git(["merge", "-q", "--ff-only", "@{u}"], 600_000);
  return moved.ok ? { changed: true } : { why: moved.why };
}
