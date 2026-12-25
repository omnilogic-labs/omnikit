import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { author, firstLine, haveRead, type Post, read } from "./chirp";
import { claimPost, markOld, spokenTo, threadsOf, whose } from "./claims";
import { describe, resting, STATUS, wake } from "./dispatch";
import { freshMain } from "./fresh";
import { between, byTower, calls, isMe, me, own, page, project, shares, towerOf, under } from "./names";
import { all, alone, reap, type Run } from "./runs";
import { load, output, type Settings, stateDir, toolEnv } from "./settings";
import { showAgents } from "./shown";
import { update } from "./update";

/** Tower's own, or the ones for whoever looks after the tickets, which `logic-tickets` starts this with. */
const role = process.argv[2] === "tickets" ? "tickets" : "tower";

/** Everything Tower reads stays in its context, so no answer is longer than this. The other one's context goes with its answer. */
const CAP = role === "tower" ? 4000 : 40_000;

export function cut(text: string): string {
  if (text.length <= CAP) return text;
  return `${text.slice(0, CAP)}\n[cut: ${(text.length - CAP).toLocaleString("en")} more characters. Ask for less.]`;
}

/** How long the Tower that was being talked to has for something said to all of them, before another one takes it. */
const FIRST = 1000 * Number(process.env.TOWER_FIRST ?? 30);
/** How often the clone this runs from is brought up to date. */
const UPDATE = 600_000;

/** Both read chirp. Only Tower speaks there. */
const allowed = (s: Settings, name: string) => {
  const tool = s.tools[name];
  return tool && (tool.for === role || (role === "tower" ? !tool.for : name === "chirp")) ? tool : undefined;
};

const send = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

const tools = (s: Settings) =>
  Object.entries(s.tools)
    .filter(([name]) => allowed(s, name))
    .map(([name, t]) => ({
      name,
      description: `${t?.about} Takes the command's arguments as a list, and --help explains them.`,
      inputSchema: { type: "object", properties: { args: { type: "array", items: { type: "string" } } }, required: ["args"] },
    }));

async function use(s: Settings, path: string, name: string, args: unknown): Promise<string> {
  const tool = allowed(s, name);
  if (!tool) throw new Error(`there is no ${name}`);
  if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) throw new Error("args has to be a list of strings");
  if (role === "tickets" && name === "chirp" && args[0] === "post") throw new Error("only Tower posts. Put it in your answer");
  const env = toolEnv(path, { CHIRP_AS: s.logins.tower, CHIRP_NAME: "tower", CHIRP_TOWER: me(s) });
  const stale = name === "wt" && !args.includes("--help") ? await freshMain(s, path) : undefined;
  const { out, err, code } = await output([...tool.run, ...args], { cwd: s.repo, env, timeout: 600_000 });
  const text = [out.trim(), err.trim(), stale].filter(Boolean).join("\n");
  return cut(code === 0 ? text || "ok" : `${text}\n[failed with ${code}]`);
}

const line = (p: Post) => `#${p.seq} ${author(p)} in ${p.topic}: ${firstLine(p.body)}`;

/** The agent whose thread a post is in, whether it is still at work or has finished. */
function agentIn(s: Settings): (p: Post) => Run | undefined {
  const runs = all(s).map((r) => ({ r, threads: threadsOf(s, r) }));
  return (p) => runs.findLast(({ threads }) => threads.some((t) => p.topic === t || p.topic.startsWith(`${t}/`)))?.r;
}

const fromMe = (s: Settings, p: Post) => byTower(p) && [s.logins.tower, ...s.names].includes(p.agent) && isMe(s, towerOf(p));

const fromOwner = (s: Settings, p: Post) => p.agent.toLowerCase() === s.owner.toLowerCase();

/** Whether a post mentions a Tower, whichever one. */
const callsOne = (s: Settings, p: Post) => new RegExp(`(^|[^\\w/])${page(s)}(?![\\w-])`, "i").test(p.body) || own(s).some((name) => calls(p, name));

/**
 * Whether a post is for this Tower, for any of them, or for none that this one speaks for.
 *
 * What is in another Tower's threads is that one's, and so is what its agents say anywhere, unless this one is mentioned by
 * its own name. In an agent's thread Tower hears only how the agent stands and what mentions it. What the owner says there is
 * between them and the agent, which comes back for it if it had finished. Towers hear each other where they talk,
 * and what one answers another anywhere.
 */
function reader(s: Settings, whose: Map<number, string>): (p: Post) => "me" | "any" | undefined {
  const agent = agentIn(s);
  return (p) => {
    if (p.meta?.claim || p.meta?.prompt) return;
    if (own(s).some((name) => calls(p, name) || (shares(s) && under(p, name)))) return "me";
    // To a Tower, @tower is the others.
    if (byTower(p) && (calls(p, page(s)) || under(p, between(s)))) return "me";
    const has = whose.get(p.seq);
    if (has ? !isMe(s, has) : byTower(p)) return;
    if (byTower(p) && p.meta.reply_to) return "me";
    const r = agent(p);
    const to = has || r || !shares(s) ? "me" : "any";
    if (calls(p, page(s))) return to;
    // It names another one, or is on that one's own page.
    if (to === "any" && (callsOne(s, p) || (p.topic !== page(s) && under(p, page(s))))) return;
    if (![s.topic, page(s), between(s)].some((topic) => under(p, topic))) return;
    if (r && !STATUS.test(p.body) && (r.status === "running" || (resting(r) && fromOwner(s, p)))) return;
    return to;
  };
}

/** Tower remembers nothing from the last time it was open, so this tells it where things stood. */
async function soFar(s: Settings, cursor: number): Promise<string> {
  const last = { recursive: 1, newest: 1 };
  const [work, paged] = await Promise.all([
    read({ topic: project(s), ...last, limit: 100 }, s.logins.tower),
    read({ topic: page(s), ...last, limit: 20 }, s.logins.tower),
  ]);
  const all = [...work.items, ...paged.items].filter((p) => p.seq <= cursor);
  const to = reader(s, await whose(s, all));
  // The first claim on something said to all of them counts.
  const taken = new Map(all.filter((p) => p.meta?.of).sort((a, b) => b.seq - a.seq).map((p) => [p.meta.of, towerOf(p)]));
  const heard = (p: Post) => to(p) === "me" || (to(p) === "any" && isMe(s, taken.get(p.seq) ?? me(s)));
  const posts = all.filter((p) => fromMe(s, p) || heard(p)).sort((a, b) => a.seq - b.seq);
  return `You have just started. What happened before is in the tickets and on chirp, and agents carried on without you.

${describe(s)}

The last posts, yours included:
${posts.slice(-20).map(line).join("\n") || "none"}

Pick up what was left open. ${s.owner} doesn't need to hear that you restarted.`;
}

/** Tells Tower about new posts, by their first line, for as long as it is open. */
async function listen(s: Settings, path: string) {
  const file = join(stateDir(s), "cursor");
  const push = (content: string) => send({ method: "notifications/claude/channel", params: { content } });
  const waking = new Set<string>();
  /** Brings back the agents that have finished and that the owner has written to. What was written reaches them from the thread. */
  const answer = (posts: Post[], whose: Map<number, string>) => {
    const agent = agentIn(s);
    for (const p of posts.filter((p) => isMe(s, whose.get(p.seq) ?? me(s)) && fromOwner(s, p) && !callsOne(s, p) && !STATUS.test(p.body))) {
      const r = agent(p);
      if (!r || !resting(r) || waking.has(r.id)) continue;
      waking.add(r.id);
      wake(s, path, r)
        .catch((e) => push(`${line(p)}\nThat was for the agent that finished ${r.id}, which couldn't be brought back: ${e.message}`))
        .finally(() => waking.delete(r.id));
    }
  };
  /** What was said to all of them and nobody has yet. If another one was being talked to, this one waits a little before it steps in. */
  const open = new Map<number, { p: Post; from: number }>();
  let cursor = existsSync(file) ? Number(readFileSync(file, "utf8")) : undefined;
  let toldSoFar = cursor === undefined;
  let marked = false;
  let updated = Date.now();
  for (;;) {
    if (s.update && Date.now() - updated > UPDATE) {
      updated = Date.now();
      update().then(({ why }) => why && console.error(`tower: couldn't update itself: ${why}`)).catch(() => {});
    }
    try {
      if (!marked) {
        await markOld(s);
        marked = true;
      }
      cursor ??= (await read({ topic: s.topic, newest: 1, limit: 1 }, s.logins.tower)).cursor;
      const [work, paged] = await Promise.all([
        read({ topic: project(s), recursive: 1, mentions: [page(s), ...own(s)].join(","), since: cursor, limit: 100 }, s.logins.tower),
        // Their page, where a post doesn't need to mention it.
        read({ topic: page(s), recursive: 1, since: cursor, limit: 100 }, s.logins.tower),
      ]);
      // One can have read further than the other. What is past the nearer one comes with the next look.
      const upTo = Math.min(work.cursor, paged.cursor);
      const posts = new Map([...work.items, ...paged.items].filter((p) => p.seq <= upTo).map((p) => [p.seq, p]));
      const has = await whose(s, [...posts.values()]);
      const to = reader(s, has);
      const heard = [...posts.values()].filter((p) => !fromMe(s, p) && to(p) === "me");
      for (const p of posts.values()) {
        if (fromMe(s, p) || to(p) !== "any" || open.has(p.seq)) continue;
        const other = await spokenTo(s, p);
        open.set(p.seq, { p, from: Date.now() + (other && !isMe(s, other) ? FIRST : 0) });
      }
      const settled: number[] = [];
      for (const [seq, { p, from }] of open) {
        if (Date.now() < from) continue;
        if (await claimPost(s, p)) heard.push(p);
        settled.push(seq);
      }
      answer([...posts.values()], has);
      heard.sort((a, b) => a.seq - b.seq);
      const lines = heard.map(line);
      const lost = await alone(s, () => reap(s));
      lines.push(...lost.map((r) => `The agent on ${r.id} has disappeared. Its worktree is ${r.path}`));
      if (!toldSoFar) lines.unshift(`${await soFar(s, cursor)}${lines.length ? "\n\nNew since then:" : ""}`);
      if (lines.length) push(lines.join("\n"));
      for (const p of heard.filter((p) => fromOwner(s, p))) haveRead(p, s.logins.tower).catch(() => {});
      for (const seq of settled) open.delete(seq);
      toldSoFar = true;
      cursor = Math.max(cursor, upTo);
      // If it closes now, it looks again at what nobody has.
      writeFileSync(file, `${Math.min(cursor, ...[...open.keys()].map((seq) => seq - 1))}`);
      await showAgents(s);
    } catch (e) {
      console.error(`tower: ${(e as Error).message}`);
    }
    await Bun.sleep(1000 * Number(process.env.TOWER_POLL ?? 5));
  }
}

if (import.meta.main) {
  // Only logic-tower sets this. A session that Claude has reopened on its own has lost the rest of what logic-tower gave it:
  // it doesn't hear posts, and its tools aren't limited. So it gets nothing from here, and takes no posts from the real one.
  const path = process.env.TOWER_SETTINGS;
  if (!path) {
    console.error("Start Tower with logic-tower.");
    process.exit(1);
  }
  const s = load(path);
  createInterface({ input: process.stdin })
    .on("line", async (line) => {
      const m = JSON.parse(line);
      if (m.method === "notifications/initialized" && role === "tower") listen(s, path);
      if (m.id === undefined) return;
      if (m.method === "initialize") {
        const capabilities = { tools: {}, experimental: { "claude/channel": {} } };
        send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities, serverInfo: { name: "tower", version: "1" } } });
      } else if (m.method === "tools/list") send({ id: m.id, result: { tools: tools(s) } });
      else if (m.method === "tools/call") {
        const done = (text: string, isError = false) => send({ id: m.id, result: { content: [{ type: "text", text }], isError } });
        // Read again each time, because the repo's settings can change while this is open.
        await (async () => use(load(path), path, m.params.name, m.params.arguments?.args ?? []))().then(done, (e) => done(e.message, true));
      } else if (m.method === "ping") send({ id: m.id, result: {} });
      else send({ id: m.id, error: { code: -32601, message: `no ${m.method}` } });
    })
    .on("close", () => process.exit(0));
}
