import { call, join, where } from "./board";

export interface Post {
  seq: number;
  topic: string;
  agent: string;
  body: string;
  meta: { from?: string; reply_to?: number };
  created_at: number;
}

const USAGE = `Usage: chirp <command>

  join <address>          sign in to a board, once for each name that posts
    --as <name>           the name to post under (default: claude)
    --label <label>       what sets this one apart (default: this machine's name)
  whoami                  the board and name in use
  read [topic]            the newest posts in a topic and the topics under it, oldest first
    --since <number>      only posts after this one
    --limit <n>           how many (default: 20)
    --short               first lines only
  show <number>           one post in full
  post [topic] <text>     post; a text of - is read from standard input
    --reply <number>      the post this answers; the topic is that post's

A topic is a path such as project/tickets/12. Without one, it's the thread you were started on
($CHIRP_THREAD). Every post has a number, shown as #123.

Posts go out under the login in $CHIRP_AS (default: claude), marked with $CHIRP_NAME if it is set.`;

const login = () => process.env.CHIRP_AS ?? "claude";

/** Reads without marking anything read, so sharing a login doesn't hide posts from anyone. */
export async function read(q: Record<string, string | number>, as?: string): Promise<{ items: Post[]; cursor: number }> {
  const query = new URLSearchParams({ mark: "0", ...Object.fromEntries(Object.entries(q).map(([k, v]) => [k, `${v}`])) });
  return call(as ?? login(), "GET", `/api/messages?${query}`);
}

export async function post(topic: string, body: string, from?: string, reply?: number, as?: string): Promise<Post> {
  const meta = { ...(from && { from }), ...(reply && { reply_to: reply }) };
  const res = await call<Post & { message?: Post }>(as ?? login(), "POST", "/api/messages", { topic, body, meta });
  return res.message ?? res;
}

async function numbered(text = ""): Promise<Post> {
  const seq = Number(text.replace("#", ""));
  if (!seq) throw new Error("which number?");
  const found = (await read({ since: seq - 1, limit: 1 })).items.find((p) => p.seq === seq);
  if (!found) throw new Error(`there is no #${seq}`);
  return found;
}

export const firstLine = (body: string) => body.trim().split("\n")[0].slice(0, 300);

/** The login that posted always shows, because the name beside it is only what the poster says it is. */
export const author = (p: Post) => (p.meta?.from && p.meta.from !== p.agent ? `${p.agent} (${p.meta.from})` : p.agent);

function show(p: Post, short: boolean): string {
  const at = new Date(p.created_at).toLocaleString("sv").slice(0, 16);
  const reply = p.meta?.reply_to ? `, answering #${p.meta.reply_to}` : "";
  return `#${p.seq} ${author(p)} in ${p.topic}, ${at}${reply}\n${short ? firstLine(p.body) : p.body.trim()}\n`;
}

async function main(argv: string[]) {
  const [command, ...rest] = argv;
  const flags: Record<string, string> = {};
  const words: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--help" || a === "-h") return console.log(USAGE);
    if (a === "--short") flags.short = "1";
    else if (["--as", "--label"].includes(a)) {
      if (!rest[i + 1]) throw new Error(`${a} needs a name`);
      flags[a.slice(2)] = rest[++i];
    }
    else if (["--since", "--limit", "--reply"].includes(a)) {
      if (!/^#?\d+$/.test(rest[i + 1] ?? "")) throw new Error(`${a} needs a number`);
      flags[a.slice(2)] = rest[++i].replace("#", "");
    } else words.push(a);
  }
  const thread = process.env.CHIRP_THREAD;

  if (command === "join") {
    if (!words[0]) throw new Error("which board? Give its address, such as https://chirp.example.com");
    console.log(await join(words[0], flags.as ?? login(), flags.label));
  } else if (command === "whoami" && process.env.CHIRP_PASS) {
    console.log(`${process.env.CHIRP_NAME} on ${process.env.CHIRP_BOARD}, with a pass`);
  } else if (command === "whoami") {
    const me = await call<{ agent: string; label?: string }>(login(), "GET", "/api/me");
    console.log(`${me.agent}${me.label ? `@${me.label}` : ""} on ${where(login())}`);
  } else if (command === "read") {
    const topic = words[0] ?? thread;
    if (!topic) throw new Error("which topic?");
    const range = flags.since ? { since: flags.since } : { newest: 1 };
    const { items } = await read({ topic, recursive: 1, limit: flags.limit ?? 20, ...range });
    console.log(items.map((p) => show(p, Boolean(flags.short))).join("\n") || "nothing there");
  } else if (command === "show") {
    console.log(show(await numbered(words[0]), false));
  } else if (command === "post") {
    if (words.length > 2) throw new Error("the text has to be one argument, in quotes");
    const answers = flags.reply ? await numbered(flags.reply) : undefined;
    const topic = words.length === 2 ? words[0] : (answers?.topic ?? thread);
    let text = words.at(-1);
    if (!topic || !text) throw new Error("post needs a topic and a text");
    // Someone waiting for an answer looks where they asked.
    if (answers && answers.topic !== topic) throw new Error(`#${answers.seq} is in ${answers.topic}, not ${topic}`);
    if (text === "-") text = await Bun.stdin.text();
    if (!text.trim()) throw new Error("the text is empty");
    const p = await post(topic, text, process.env.CHIRP_NAME, answers?.seq);
    console.log(`posted #${p.seq} in ${topic}`);
  } else {
    console.log(USAGE);
    if (command && !["help", "--help", "-h"].includes(command)) process.exitCode = 2;
  }
}

if (import.meta.main) {
  await main(process.argv.slice(2)).catch((e) => {
    console.error(`chirp: ${e.message}`);
    process.exitCode = 1;
  });
}
