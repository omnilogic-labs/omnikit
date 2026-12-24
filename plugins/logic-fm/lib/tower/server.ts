import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { author, firstLine, type Post, read } from "./chirp";
import { describe, STATUS } from "./dispatch";
import { all, alone, reap } from "./runs";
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
  const { out, err, code } = await output([...tool.run, ...args], { cwd: s.repo, env, timeout: 600_000 });
  const text = [out.trim(), err.trim()].filter(Boolean).join("\n");
  return cut(code === 0 ? text || "ok" : `${text}\n[failed with ${code}]`);
}

const line = (p: Post) => `#${p.seq} ${author(p)} in ${p.topic}: ${firstLine(p.body)}`;

/** In a running agent's thread Tower hears only how the agent stands. What anyone else says there is between them and the agent. */
function forTower(s: Settings): (p: Post) => boolean {
  const threads = all(s).flatMap((r) => (r.status === "running" && r.thread !== s.topic ? [r.thread] : []));
  return (p) => STATUS.test(p.body) || /(^|[^\w/])@tower\b/i.test(p.body) || !threads.some((t) => p.topic === t || p.topic.startsWith(`${t}/`));
}

/** Tower remembers nothing from the last time it was open, so this tells it where things stood. */
async function soFar(s: Settings, cursor: number): Promise<string> {
  const last = { recursive: 1, newest: 1, limit: 20 };
  const [work, page] = await Promise.all([
    read({ topic: s.topic, ...last }, s.logins.tower),
    read({ topic: "@tower", ...last }, s.logins.tower),
  ]);
  const posts = [...work.items, ...page.items].filter((p) => p.seq <= cursor && forTower(s)(p)).sort((a, b) => a.seq - b.seq);
  return `You have just started. What happened before is in the tickets and on chirp, and agents carried on without you.

${describe(s)}

The last posts, yours included:
${posts.slice(-20).map(line).join("\n") || "none"}

Pick up what was left open. ${s.owner} doesn't need to hear that you restarted.`;
}

/** Tells Tower about new posts, by their first line, for as long as it is open. */
async function listen(s: Settings) {
  const file = join(stateDir(s), "cursor");
  const push = (content: string) => send({ method: "notifications/claude/channel", params: { content } });
  let cursor = existsSync(file) ? Number(readFileSync(file, "utf8")) : undefined;
  let toldSoFar = cursor === undefined;
  for (;;) {
    try {
      cursor ??= (await read({ topic: s.topic, newest: 1, limit: 1 }, s.logins.tower)).cursor;
      const [work, page] = await Promise.all([
        read({ topic: s.topic, recursive: 1, mentions: "@tower", since: cursor, limit: 100 }, s.logins.tower),
        // Tower's own page, where a post doesn't need to mention it.
        read({ topic: "@tower", recursive: 1, since: cursor, limit: 100 }, s.logins.tower),
      ]);
      // One can have read further than the other. What is past the nearer one comes with the next look.
      const upTo = Math.min(work.cursor, page.cursor);
      const posts = new Map([...work.items, ...page.items].filter((p) => p.seq <= upTo).map((p) => [p.seq, p]));
      const lines = [...posts.values()]
        .sort((a, b) => a.seq - b.seq)
        .filter((p) => !(p.agent === s.logins.tower && p.meta?.from === "tower"))
        .filter(forTower(s))
        .map(line);
      const lost = await alone(s, () => reap(s));
      lines.push(...lost.map((r) => `The agent on ${r.id} has disappeared. Its worktree is ${r.path}`));
      if (!toldSoFar) lines.unshift(`${await soFar(s, cursor)}${lines.length ? "\n\nNew since then:" : ""}`);
      if (lines.length) push(lines.join("\n"));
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
      if (m.method === "notifications/initialized" && role === "tower") listen(s);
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
