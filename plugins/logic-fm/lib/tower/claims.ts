import { call } from "./board";
import { type Post, post, read } from "./chirp";
import { all, alone, get, save } from "./runs";
import type { Settings } from "./settings";

/**
 * Several Towers can share a topic, each with a login of its own. Before one starts an agent it claims the ticket with a
 * post in its thread. The board puts posts in order, so the first claim counts for all of them. It stands after the agent has finished, because
 * the agent comes back on the machine it ran on.
 */
const PAGE = 100;

/** What a thread's page says about it. A thread without one says nothing, but a board that doesn't answer is no reason to think so. */
export const page = (s: Settings, thread: string) =>
  call<{ meta?: Record<string, string> }>(s.logins.tower, "GET", `/api/topics/${thread}?mark=0`).then(
    (t) => t.meta ?? {},
    (e: Error): Record<string, string> => {
      if (/does not exist/i.test(e.message)) return {};
      throw e;
    },
  );

/** The login of the Tower that has a thread, if one does. */
export async function holder(s: Settings, thread: string): Promise<string | undefined> {
  let has: string | undefined = (await page(s, thread)).tower;
  for (let since = 0; ; ) {
    const { items } = await read({ topic: thread, since, limit: PAGE }, s.logins.tower);
    for (const p of items) {
      if (p.topic !== thread) continue;
      if (p.meta?.claim === "take") has ??= p.agent;
      else if (p.meta?.claim === "leave" && p.agent === has) has = undefined;
    }
    if (items.length < PAGE) return has;
    since = items.at(-1)!.seq;
  }
}

/** What has to be claimed for a run: the thread of each of its tickets, whatever thread the agent is given, so that two Towers can't miss each other. */
export const threadsOf = (s: Settings, r: { id: string; kind: string; thread: string; also?: string[] }) =>
  [...new Set([...(r.kind === "task" ? [r.id, ...(r.also ?? [])].map((id) => `${s.topic}/${id}`) : []), r.thread])].filter((t) => t !== s.topic);

/** Claims threads, or throws if another Tower has one. Returns the ones that weren't claimed before. */
export async function claim(s: Settings, threads: string[]): Promise<string[]> {
  const me = s.logins.tower;
  const taken: string[] = [];
  try {
    for (const thread of threads) {
      let has = await holder(s, thread);
      if (!has) {
        await post(thread, `${s.name} takes this.`, "dispatch", undefined, me, { claim: "take" });
        taken.push(thread);
        has = await holder(s, thread);
      }
      if (has !== me) throw new Error(`${has} has ${thread}. Leave it, or ask on chirp for it to be handed over`);
    }
  } catch (e) {
    await leave(s, taken).catch(() => {});
    throw e;
  }
  return taken;
}

/** Agents from before there were claims have none. Their threads' pages say whose they are, because a post in each would be a lot to read. */
export async function markOld(s: Settings) {
  const old = all(s).filter((r) => r.kind === "task" && !r.claimed);
  await Promise.all(
    old.map(async (r) => {
      for (const thread of threadsOf(s, r)) {
        const has = await holder(s, thread);
        if (has && has !== s.logins.tower) return;
        if (!has) await call(s.logins.tower, "PUT", `/api/topics/${thread}`, { meta: { ...(await page(s, thread)), tower: s.logins.tower } });
      }
      // Its supervisor may be writing down how it ended.
      await alone(s, () => {
        const now = get(s, r.id);
        if (now) save(s, { ...now, claimed: true });
      });
    }).map((marking) => marking.catch((e: Error) => console.error(`tower: couldn't mark an old thread: ${e.message}`))),
  );
}

export async function leave(s: Settings, threads: string[]) {
  for (const thread of threads) {
    if ((await holder(s, thread)) === s.logins.tower) await post(thread, `${s.name} leaves this.`, "dispatch", undefined, s.logins.tower, { claim: "leave" });
  }
}

/** Which of these posts are by another Tower's agent or in a thread that Tower has, or are claims themselves. */
export async function elsewhere(s: Settings, posts: Post[]): Promise<Set<number>> {
  const known = new Map<string, Promise<string | undefined>>();
  const found = new Set<number>();
  for (const p of posts) {
    if (p.meta?.claim) found.add(p.seq);
    // An agent belongs to the Tower that sent it, also when it posts somewhere else.
    if (p.meta?.tower) {
      if (p.meta.tower !== s.logins.tower) found.add(p.seq);
      continue;
    }
    if (!p.topic.startsWith(`${s.topic}/`)) continue;
    // An agent can also post in topics under its thread.
    const parts = p.topic.slice(s.topic.length + 1).split("/");
    for (let n = 1; n <= parts.length; n++) {
      const thread = `${s.topic}/${parts.slice(0, n).join("/")}`;
      if (!known.has(thread)) known.set(thread, holder(s, thread));
      const has = await known.get(thread);
      if (has && has !== s.logins.tower) found.add(p.seq);
    }
  }
  return found;
}
