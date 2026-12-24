import { git, gitFor } from "./git";
import { all, get, type Run, save, tickets } from "./runs";
import type { Settings } from "./settings";

/**
 * Finished work that isn't on main yet. Each piece is a ref on origin, so that a Tower on any machine can land it:
 *
 *   refs/tower/ready/<tickets>/<branch>              it waits
 *   refs/tower/landing/<login>/<tickets>/<branch>    that Tower is landing it
 *
 * Origin moves refs together or not at all, so only one Tower gets them. Without an origin there is only this machine.
 */
export interface Work {
  tickets: string[];
  branch: string;
  commit: string;
  /** The login of the Tower that is landing it. */
  by?: string;
}

/** Asks origin. Others wait for a lock while some of this happens, so it doesn't wait for long. */
const origin = (s: Settings, ...args: string[]) => gitFor(12_000, s.repo, ...args);

const shared = (s: Settings) => git(s.repo, "remote").out.split("\n").includes("origin");

const refOf = (w: Work) => `refs/tower/${w.by ? `landing/${w.by}` : "ready"}/${w.tickets.join(",")}/${w.branch}`;

/** What an agent's run left to be landed. One from before the commit was written down has what its branch has. */
const left = (s: Settings, r: Run): Work => ({ tickets: tickets(r), branch: r.branch, commit: r.commit ?? git(s.repo, "rev-parse", "-q", "--verify", r.branch).out });

/** Whether a piece of work comes from an agent on this machine. */
export const isOurs = (s: Settings, w: Work) => get(s, w.tickets[0])?.branch === w.branch;

/** Everything that waits or is being landed, whichever machine it was made on. */
export function work(s: Settings): Work[] {
  if (!shared(s)) {
    const by = { ready: undefined, landing: s.logins.tower } as Partial<Record<Run["status"], string | undefined>>;
    return all(s).filter((r) => r.kind === "task" && r.status in by).map((r) => ({ ...left(s, r), by: by[r.status] }));
  }
  const refs = origin(s, "ls-remote", "origin", "refs/tower/*");
  if (!refs.ok) throw new Error(`origin doesn't say what is ready to land: ${refs.out.slice(0, 300) || "it took too long"}`);
  return refs.out.split("\n").flatMap((l) => {
    const m = l.match(/^(\w+)\trefs\/tower\/(?:ready|landing\/([^/]+))\/([^/]+)\/(.+)$/);
    return m ? [{ commit: m[1], by: m[2], tickets: m[3].split(","), branch: m[4] }] : [];
  });
}

/** Changes refs on origin, all of them or none. It fails when somebody else has changed one meanwhile. */
function move(s: Settings, from: Work[], to: Work[]) {
  const refs = [...from.map((w) => ({ ref: refOf(w), was: w.commit, now: "" })), ...to.map((w) => ({ ref: refOf(w), was: "", now: w.commit }))];
  if (!refs.length) return { ok: true, out: "" };
  const leases = refs.map((r) => `--force-with-lease=${r.ref}:${r.was}`);
  return origin(s, "push", "-q", "--no-verify", "--atomic", ...leases, "origin", ...refs.map((r) => `${r.now}:${r.ref}`));
}

/** The work that holds these tickets, or an error if one can't be landed now. */
export function pick(s: Settings, ids: string[]): Work[] {
  const known = work(s);
  const found = ids.map((id) => {
    const on = known.filter((w) => w.tickets.includes(id));
    const w = on.find((w) => !w.by);
    if (w) return w;
    if (on[0]?.by && on[0].by !== s.logins.tower) throw new Error(`${on[0].by} is landing ${id}`);
    throw new Error(`${id} isn't ready to land (${on.length ? "landing" : (get(s, id)?.status ?? "no agent has been on it")})`);
  });
  return [...new Set(found)];
}

/** Gets work from another machine. It can be a lot, so do this without holding the lock. */
export function bring(s: Settings, ids: string[]) {
  const found = pick(s, ids);
  if (!shared(s)) return;
  const got = gitFor(300_000, s.repo, "fetch", "-q", "origin", ...found.map(refOf));
  if (!got.ok) throw new Error(`couldn't get ${ids.join(", ")} from origin: ${got.out.slice(0, 300)}`);
}

/** Takes work to land it, so that no other Tower does. Call it while holding the lock. */
export function take(s: Settings, ids: string[]): Work[] {
  const found = pick(s, ids);
  const taken = found.map((w) => ({ ...w, by: s.logins.tower }));
  if (!shared(s)) return taken;
  const moved = move(s, found, taken);
  if (!moved.ok) throw new Error(`couldn't take ${ids.join(", ")} to land. Another Tower may have been quicker, see \`agents\`: ${moved.out.slice(0, 300)}`);
  return taken;
}

/**
 * Makes origin and what is written down here say the same about finished work, and returns what went wrong, if anything.
 * It can be done at any time and as often as you like. Call it while holding the lock.
 */
export function settle(s: Settings): string | undefined {
  if (!shared(s)) return;
  let known: Work[];
  try {
    known = work(s);
  } catch (e) {
    return (e as Error).message;
  }
  origin(s, "fetch", "-q", "origin", s.main);
  const merged = (w: Work) => git(s.repo, "merge-base", "--is-ancestor", w.commit, `refs/remotes/origin/${s.main}`).ok;
  const me = s.logins.tower;
  const runs = all(s);
  const landing = runs.filter((r) => r.kind === "landing" && r.status === "running").flatMap((r) => r.tickets ?? []);
  const tasks = runs.filter((r) => r.kind === "task");

  const gone: Work[] = [];
  const offered: Work[] = [];
  for (const w of known) {
    const r = tasks.find((r) => r.id === w.tickets[0] && r.branch === w.branch);
    // Not when an agent here is on it again, or has left something newer.
    const stands = !r || (["ready", "landing"].includes(r.status) && left(s, r).commit === w.commit);
    if (!w.by && (!stands || merged(w))) gone.push(w);
    // A landing here that has ended still has it.
    if (w.by === me && !w.tickets.some((t) => landing.includes(t))) {
      gone.push(w);
      if (stands && !merged(w)) offered.push({ ...w, by: undefined });
    }
  }
  for (const r of tasks.filter((r) => r.status === "ready" || (r.status === "landing" && !tickets(r).some((t) => landing.includes(t))))) {
    const w = left(s, r);
    if (!w.commit) continue;
    const there = known.find((k) => k.tickets[0] === r.id && k.branch === w.branch && k.commit === w.commit);
    const status = there?.by && there.by !== me ? "landing" : merged(w) ? "landed" : "ready";
    if (status !== r.status) save(s, { ...r, status });
    if (!there && status === "ready") offered.push(w);
  }
  const failed = [move(s, gone, []), move(s, [], offered)].find((m) => !m.ok);
  return failed && `couldn't write down on origin what is ready to land: ${failed.out.slice(0, 300)}`;
}
