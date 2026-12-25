import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join as path } from "node:path";
import { bytes, call, join, seen, where } from "./board";

export interface Post {
  seq: number;
  topic: string;
  agent: string;
  body: string;
  meta: { from?: string; reply_to?: number; claim?: "take" | "leave"; of?: number; over?: string; tower?: string; prompt?: boolean };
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
    --pictures            save its pictures on this machine and say where
  post [topic] <text>     post; a text of - is read from standard input
    --reply <number>      the post this answers; the topic is that post's

A picture shows in the thread when the text has ![what it shows](path/to/file.png) in it.

A topic is a path such as project/tickets/12. Without one, it's the thread you were started on
($CHIRP_THREAD). Every post has a number, shown as #123.

Posts go out under the login in $CHIRP_AS (default: claude), marked with $CHIRP_NAME if it is set.`;

const login = () => process.env.CHIRP_AS ?? "claude";

/** Reads without marking anything read, so sharing a login doesn't hide posts from anyone. */
export async function read(q: Record<string, string | number>, as?: string): Promise<{ items: Post[]; cursor: number }> {
  const query = new URLSearchParams({ mark: "0", ...Object.fromEntries(Object.entries(q).map(([k, v]) => [k, `${v}`])) });
  return call(as ?? login(), "GET", `/api/messages?${query}`);
}

/** Lets whoever wrote a post see that this login has read it, which the board notes when it gives one out. */
export const haveRead = (p: Post, as: string) => call(as, "GET", `/api/messages?since=${p.seq - 1}&limit=1`);

/** The same for an agent with a pass. Without one it shares a login, which says nothing about who read what. */
async function agentRead(posts: Post[]) {
  const { CHIRP_BOARD: board, CHIRP_PASS: pass } = process.env;
  if (board && pass && posts.length) await seen({ board, pass }, posts.map((p) => p.seq)).catch(() => {});
}

export async function post(topic: string, body: string, from?: string, reply?: number, as?: string, more: Partial<Post["meta"]> = {}): Promise<Post> {
  const meta = { ...(from && { from }), ...(reply && { reply_to: reply }), ...more };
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

const PICTURE = /!\[([^\]]*)\]\(([^)]+)\)/g;

/** Puts the pictures a text names by their file on the board, and has the text point there. They go through a login with the fs scope, because a pass only posts. */
async function withPictures(topic: string, text: string): Promise<string> {
  let sent = text;
  for (const [whole, shows, file] of text.matchAll(PICTURE)) {
    if (/^(\/p\/|[a-z]+:)/.test(file)) continue;
    if (!existsSync(file)) throw new Error(`there is no picture ${file}`);
    const name = `${crypto.randomUUID().slice(0, 8)}-${basename(file).replace(/[^\w.-]+/g, "-")}`;
    // A folder that can't be a topic's name isn't listed as one.
    const at = `${topic}/_pictures/${name}`;
    await bytes(login(), "PUT", `/api/fs/pages/${at}?baseVersion=null`, readFileSync(file)).catch((e) => {
      throw new Error(`${file} couldn't be put on the board by ${login()}, which needs the fs scope for it: ${e.message}`);
    });
    sent = sent.replace(whole, () => `![${shows}](/p/${at})`);
  }
  return sent;
}

/** Saves the pictures in a post, and returns the files. */
async function savePictures(body: string): Promise<string[]> {
  const files = [];
  for (const [, , at] of body.matchAll(PICTURE)) {
    if (!at.startsWith("/p/") || at.includes("..")) continue;
    const file = path(process.env.XDG_CACHE_HOME ?? path(homedir(), ".cache"), "chirp", at.slice(3));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, await bytes(login(), "GET", at));
    files.push(file);
  }
  return files;
}

export const firstLine = (body: string) => body.trim().split("\n")[0].slice(0, 300);

/** The login that posted always shows, because the name beside it is only what the poster says it is. A Tower shows as what reaches it. */
export function author(p: Post): string {
  const { from, tower } = p.meta ?? {};
  if (from === "tower" && tower && tower !== p.agent) return `${p.agent === "claude" ? "tower" : p.agent}/${tower}`;
  return from && from !== p.agent ? `${p.agent} (${from})` : p.agent;
}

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
    if (a === "--short" || a === "--pictures") flags[a.slice(2)] = "1";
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
    const got = await read({ topic, recursive: 1, limit: flags.limit ?? 20, ...range });
    // What an agent was told is there for its owner, and long.
    const items = got.items.filter((p) => !p.meta?.prompt);
    console.log(items.map((p) => show(p, Boolean(flags.short))).join("\n") || "nothing there");
    if (!flags.short) await agentRead(items);
  } else if (command === "show") {
    const p = await numbered(words[0]);
    console.log(show(p, false));
    if (flags.pictures) console.log((await savePictures(p.body)).join("\n") || "it has no pictures");
    await agentRead([p]);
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
    const p = await post(topic, await withPictures(topic, text), process.env.CHIRP_NAME, answers?.seq, undefined, {
      // Which Tower is posting, or sent the agent that is, whatever thread it posts in.
      ...(process.env.CHIRP_TOWER && { tower: process.env.CHIRP_TOWER }),
    });
    console.log(`posted #${p.seq} in ${topic}`);
    // Only Tower and what it starts for itself have this. Its agents don't.
    if (process.env.TOWER_SETTINGS && process.env.CHIRP_NAME === "tower") {
      const [{ unheard }, { load }] = await Promise.all([import("./dispatch"), import("./settings")]);
      const note = unheard(load(process.env.TOWER_SETTINGS), topic);
      if (note) console.log(note);
    }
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
