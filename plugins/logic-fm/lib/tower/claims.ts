import { call } from "./board";
import { type Post, post, read } from "./chirp";
import { between, byTower, isMe, me, towerOf } from "./names";
import { all, alone, get, save } from "./runs";
import type { Settings } from "./settings";

/**
 * Several Towers can share a topic. Before one starts an agent it claims the ticket with a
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

/** The Tower that has a thread, if one does. */
export async function holder(s: Settings, thread: string): Promise<string | undefined> {
  let has: string | undefined = (await page(s, thread)).tower;
  for (let since = 0; ; ) {
    const { items } = await read({ topic: thread, since, limit: PAGE }, s.logins.tower);
    for (const p of items) {
      if (p.topic !== thread) continue;
      // One can also take it from another that is gone. If two do, that again goes to the first.
      if (p.meta?.claim === "take" && (!has || p.meta.over === has)) has = towerOf(p);
      else if (p.meta?.claim === "leave" && towerOf(p) === has) has = undefined;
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
  const taken: string[] = [];
  try {
    for (const thread of threads) {
      let has = await holder(s, thread);
      if (!has) {
        await post(thread, `${s.name} takes this.`, "dispatch", undefined, s.logins.tower, { claim: "take", tower: me(s) });
        taken.push(thread);
        has = await holder(s, thread);
      }
      if (!isMe(s, has)) {
        throw new Error(`${has} has ${thread}. Leave it, or ask on chirp for it to be handed over. Only if its machine is off and ${s.owner} wants it done here: agents take ${thread.slice(s.topic.length + 1)}`);
      }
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
        if (has && !isMe(s, has)) return;
        if (!has) await call(s.logins.tower, "PUT", `/api/topics/${thread}`, { meta: { ...(await page(s, thread)), tower: me(s) } });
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
    const has = await holder(s, thread);
    if (isMe(s, has)) await post(thread, `${s.name} leaves this.`, "dispatch", undefined, s.logins.tower, { claim: "leave", tower: has });
  }
}

/** Takes a thread from a Tower that can't give it up any more. Returns the one that had it. */
export async function takeOver(s: Settings, thread: string): Promise<string | undefined> {
  const has = await holder(s, thread);
  if (!has || isMe(s, has)) return has;
  await post(thread, `${s.name} takes this over from ${has}.`, "dispatch", undefined, s.logins.tower, { claim: "take", over: has, tower: me(s) });
  const now = await holder(s, thread);
  if (!isMe(s, now)) throw new Error(`${now} was quicker and has ${thread}`);
  return has;
}

/** The post that this one answers. */
async function answered(s: Settings, p: Post): Promise<Post | undefined> {
  if (!p.meta?.reply_to) return;
  const { items } = await read({ since: p.meta.reply_to - 1, limit: 1 }, s.logins.tower);
  return items.find((q) => q.seq === p.meta.reply_to);
}

/** The Tower that each of these posts belongs to, for the ones that belong to one. What a Tower answers another is the other's. */
export async function whose(s: Settings, posts: Post[]): Promise<Map<number, string>> {
  const known = new Map<string, Promise<string | undefined>>();
  const found = new Map<number, string>();
  for (const p of posts) {
    // An agent belongs to the Tower that sent it, also when it posts somewhere else.
    if (p.meta?.tower && !byTower(p)) {
      found.set(p.seq, p.meta.tower);
      continue;
    }
    if (byTower(p) && !isMe(s, towerOf(p))) {
      const to = await answered(s, p);
      if (to && byTower(to)) {
        found.set(p.seq, towerOf(to));
        continue;
      }
    }
    if (!p.topic.startsWith(`${s.topic}/`)) continue;
    // An agent can also post in topics under its thread.
    const parts = p.topic.slice(s.topic.length + 1).split("/");
    for (let n = 1; n <= parts.length; n++) {
      const thread = `${s.topic}/${parts.slice(0, n).join("/")}`;
      if (!known.has(thread)) known.set(thread, holder(s, thread));
      const has = await known.get(thread);
      if (has) found.set(p.seq, has);
    }
  }
  return found;
}

/** The Tower that was being talked to when a post was made, if one was: what is said to all of them is most likely for that one. */
export async function spokenTo(s: Settings, p: Post): Promise<string | undefined> {
  const from = (q?: Post) => (q && (q.meta?.tower || byTower(q)) ? towerOf(q) : undefined);
  const to = from(await answered(s, p));
  if (to) return to;
  const { items } = await read({ topic: p.topic, newest: 1, before: p.seq, limit: 50 }, s.logins.tower);
  return from(items.findLast(byTower));
}

/** Whether this Tower is the one to act on something said to all of them. As with a ticket, the first to say so has it. */
export async function claimPost(s: Settings, p: Post): Promise<boolean> {
  const first = async () => {
    for (let since = p.seq; ; ) {
      const { items } = await read({ topic: between(s), since, limit: PAGE }, s.logins.tower);
      const has = items.find((q) => q.meta?.claim === "take" && q.meta.of === p.seq);
      if (has || items.length < PAGE) return has && towerOf(has);
      since = items.at(-1)!.seq;
    }
  };
  if (!(await first())) await post(between(s), `${me(s)} has #${p.seq}.`, "dispatch", undefined, s.logins.tower, { claim: "take", of: p.seq, tower: me(s) });
  return isMe(s, await first());
}
