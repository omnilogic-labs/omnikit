import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { author, firstLine, haveRead, type Post, read } from "./chirp";
import { elsewhere, markOld, threadsOf } from "./claims";
import { describe, resting, STATUS, wake } from "./dispatch";
import { freshMain } from "./fresh";
import { all, alone, reap, type Run } from "./runs";
import { load, output, type Settings, stateDir, toolEnv } from "./settings";

/** Tower's own, or the ones for whoever looks after the tickets, which `logic-tickets` starts this with. */
const role = process.argv[2] === "tickets" ? "tickets" : "tower";

/** Everything Tower reads stays in its context, so no answer is longer than this. The other one's context goes with its answer. */
const CAP = role === "tower" ? 4000 : 40_000;

export function cut(text: string): string {
  if (text.length <= CAP) return text;
  return `${text.slice(0, CAP)}\n[cut: ${(text.length - CAP).toLocaleString("en")} more characters. Ask for less.]`;
}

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
  const env = toolEnv(path, { CHIRP_AS: s.logins.tower, CHIRP_NAME: "tower" });
  const stale = name === "wt" && !args.includes("--help") ? await freshMain(s, path) : undefined;
  const { out, err, code } = await output([...tool.run, ...args], { cwd: s.repo, env, timeout: 600_000 });
  const text = [out.trim(), err.trim(), stale].filter(Boolean).join("\n");
  return cut(code === 0 ? text || "ok" : `${text}\n[failed with ${code}]`);
}

const line = (p: Post) => `#${p.seq} ${author(p)} in ${p.topic}: ${firstLine(p.body)}`;

/** Its page on the board, and what mentions it. Each Tower on a board has a login of its own, and with it a page. */
const page = (s: Settings) => `@${s.logins.tower === "claude" ? "tower" : s.logins.tower}`;

const calls = (p: Post, name: string) => new RegExp(`(^|[^\\w/])${name.replaceAll(".", "\\.")}(?![\\w-])`, "i").test(p.body);

/**
 * Whether a post calls this Tower. In an agent's thread, `@tower` is the Tower that sent the agent, also when its login is
 * another and even when that is another Tower's login. Towers call each other by login wherever they are.
 */
function toTower(s: Settings, others: Set<number>): (p: Post) => boolean {
  const agent = agentIn(s);
  return (p) => {
    if (p.meta?.from === "tower") return calls(p, page(s));
    if (others.has(p.seq)) return page(s) !== "@tower" && calls(p, page(s));
    return calls(p, page(s)) || (calls(p, "@tower") && (p.meta?.tower === s.logins.tower || !!agent(p)));
  };
}

/** The agent whose thread a post is in, whether it is still at work or has finished. */
function agentIn(s: Settings): (p: Post) => Run | undefined {
  const runs = all(s).map((r) => ({ r, threads: threadsOf(s, r) }));
  return (p) => runs.findLast(({ threads }) => threads.some((t) => p.topic === t || p.topic.startsWith(`${t}/`)))?.r;
}

const fromTower = (s: Settings, p: Post) => p.agent === s.logins.tower && p.meta?.from === "tower";

const fromOwner = (s: Settings, p: Post) => p.agent.toLowerCase() === s.owner.toLowerCase();

/** The part of the board that is about this project. Towers talk to each other anywhere in it. */
const project = (s: Settings) => s.topic.split("/")[0];

const under = (p: Post, topic: string) => p.topic === topic || p.topic.startsWith(`${topic}/`);

/** What is in another Tower's threads is that one's to hear, unless it mentions this one. In an agent's thread Tower hears only how the agent stands. What the owner says there is between them and the agent, which comes back for it if it had finished. Outside the tickets it hears what another Tower says, mentioned or not. */
function forTower(s: Settings, others: Set<number>): (p: Post) => boolean {
  const agent = agentIn(s);
  const called = toTower(s, others);
  return (p) => {
    if (p.meta?.claim) return false;
    if (called(p)) return true;
    if (others.has(p.seq)) return false;
    if (!under(p, s.topic) && !under(p, page(s))) return p.meta?.from === "tower" && p.agent !== s.logins.tower;
    if (STATUS.test(p.body)) return true;
    const r = agent(p);
    return !r || (r.status !== "running" && !(resting(r) && fromOwner(s, p)));
  };
}

/** Tower remembers nothing from the last time it was open, so this tells it where things stood. */
async function soFar(s: Settings, cursor: number): Promise<string> {
  const last = { recursive: 1, newest: 1 };
  const [work, own] = await Promise.all([
    read({ topic: project(s), ...last, limit: 100 }, s.logins.tower),
    read({ topic: page(s), ...last, limit: 20 }, s.logins.tower),
  ]);
  const all = [...work.items, ...own.items].filter((p) => p.seq <= cursor);
  const heard = forTower(s, await elsewhere(s, all));
  const posts = all.filter((p) => fromTower(s, p) || heard(p)).sort((a, b) => a.seq - b.seq);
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
  const answer = (posts: Post[], others: Set<number>) => {
    const agent = agentIn(s);
    const called = toTower(s, others);
    for (const p of posts.filter((p) => !others.has(p.seq) && fromOwner(s, p) && !called(p) && !STATUS.test(p.body))) {
      const r = agent(p);
      if (!r || !resting(r) || waking.has(r.id)) continue;
      waking.add(r.id);
      wake(s, path, r)
        .catch((e) => push(`${line(p)}\nThat was for the agent that finished ${r.id}, which couldn't be brought back: ${e.message}`))
        .finally(() => waking.delete(r.id));
    }
  };
  let cursor = existsSync(file) ? Number(readFileSync(file, "utf8")) : undefined;
  let toldSoFar = cursor === undefined;
  let marked = false;
  for (;;) {
    try {
      if (!marked) {
        await markOld(s);
        marked = true;
      }
      cursor ??= (await read({ topic: s.topic, newest: 1, limit: 1 }, s.logins.tower)).cursor;
      const [work, own] = await Promise.all([
        read({ topic: project(s), recursive: 1, mentions: page(s), since: cursor, limit: 100 }, s.logins.tower),
        // Tower's own page, where a post doesn't need to mention it.
        read({ topic: page(s), recursive: 1, since: cursor, limit: 100 }, s.logins.tower),
      ]);
      // One can have read further than the other. What is past the nearer one comes with the next look.
      const upTo = Math.min(work.cursor, own.cursor);
      const posts = new Map([...work.items, ...own.items].filter((p) => p.seq <= upTo).map((p) => [p.seq, p]));
      const others = await elsewhere(s, [...posts.values()]);
      answer([...posts.values()], others);
      const heard = [...posts.values()]
        .sort((a, b) => a.seq - b.seq)
        .filter((p) => !fromTower(s, p))
        .filter(forTower(s, others));
      const lines = heard.map(line);
      const lost = await alone(s, () => reap(s));
      lines.push(...lost.map((r) => `The agent on ${r.id} has disappeared. Its worktree is ${r.path}`));
      if (!toldSoFar) lines.unshift(`${await soFar(s, cursor)}${lines.length ? "\n\nNew since then:" : ""}`);
      if (lines.length) push(lines.join("\n"));
      for (const p of heard.filter((p) => fromOwner(s, p))) haveRead(p, s.logins.tower).catch(() => {});
      toldSoFar = true;
      cursor = Math.max(cursor, upTo);
      writeFileSync(file, `${cursor}`);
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
        await use(s, path, m.params.name, m.params.arguments?.args ?? []).then(done, (e) => done(e.message, true));
      } else if (m.method === "ping") send({ id: m.id, result: {} });
      else send({ id: m.id, error: { code: -32601, message: `no ${m.method}` } });
    })
    .on("close", () => process.exit(0));
}
