import { output, type Settings, toolEnv } from "./settings";

let running: Promise<string | undefined> | undefined;

/**
 * Brings the main branch here up to what is on origin, because new worktrees start from it and work also lands from other machines.
 * It only ever moves forward, and whatever is uncommitted in the checkout stays. Returns why it couldn't, if so.
 */
export function freshMain(s: Settings, path: string): Promise<string | undefined> {
  running ??= update(s, path)
    .catch((e) => (e as Error).message)
    .then((why) => why && `[${s.main} here may be older than on origin, and new worktrees start from it: ${why}]`)
    .finally(() => (running = undefined));
  return running;
}

async function update(s: Settings, path: string): Promise<string | undefined> {
  const git = async (cwd: string, ...args: string[]) => {
    // Ending it halfway through would leave the checkout half changed, so it gets long enough.
    const r = await output(["git", "-C", cwd, ...args], { env: { ...toolEnv(path), GIT_TERMINAL_PROMPT: "0" }, timeout: 600_000 });
    return { ok: r.code === 0, out: r.out.trim(), err: r.err.trim() || `git ${args[0]} failed` };
  };
  const [here, there] = [`refs/heads/${s.main}`, `refs/remotes/origin/${s.main}`];
  if (!(await git(s.repo, "remote")).out.split("\n").includes("origin")) return;
  const fetched = await git(s.repo, "fetch", "-q", "origin", `+${here}:${there}`);
  if (!fetched.ok) return fetched.err;
  if ((await git(s.repo, "merge-base", "--is-ancestor", there, here)).ok) return;
  const trees = (await git(s.repo, "worktree", "list", "--porcelain")).out.split(/\n\s*\n/);
  const checkout = trees.find((t) => t.split("\n").includes(`branch ${here}`))?.match(/^worktree (.+)$/m)?.[1];
  const moved = checkout ? await git(checkout, "merge", "-q", "--ff-only", there) : await git(s.repo, "fetch", "-q", ".", `${there}:${here}`);
  return moved.ok ? undefined : moved.err;
}
