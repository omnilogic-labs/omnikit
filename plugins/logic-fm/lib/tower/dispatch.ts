import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, existsSync, openSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { endPass, issue, type Pass } from "./board";
import { author, firstLine, type Post, post, read } from "./chirp";
import { all, alive, alone, bornAt, get, logFile, reap, release, type Run, save } from "./runs";
import { find, guide, load, type Settings, toolEnv } from "./settings";

/** How each CLI is started so that it keeps listening on stdin, and which events show it at work (false) or done with a turn (true). */
const CLIS: Record<string, { cmd: (options: string[]) => string[]; message: (text: string) => object; over: (e: any) => boolean | undefined }> = {
  claude: {
    cmd: (o) => ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions", ...o],
    message: (text) => ({ type: "user", message: { role: "user", content: [{ type: "text", text }] } }),
    over: (e) => (e.type === "result" ? true : e.type === "assistant" ? false : undefined),
  },
  agy: {
    // -p= has to come last, or it takes the next option as its prompt.
    cmd: (o) => ["agy", "--input-format", "stream-json", "--output-format", "stream-json", "--dangerously-skip-permissions", "--new-project", ...o, "-p="],
    message: (text) => ({ event: "user", message: { role: "user", content: [{ type: "text", text }] } }),
    over: (e) => (e.event === "result" ? true : e.event === "step_update" ? false : undefined),
  },
};

const seconds = (name: string, fallback: number) => 1000 * Number(process.env[name] ?? fallback);
const POLL = seconds("TOWER_POLL", 5);
/** How long a finished turn can go without a word before the agent is asked how it stands. */
const QUIET = seconds("TOWER_QUIET", 30);
/** The same after a working: post, when it may be waiting for something long. */
const WORKING = seconds("TOWER_WORKING", 1200);

function usage(s: Settings, command?: string): string {
  if (command === "land") {
    return `Usage: land <worktree> <thread> <ticket> <ticket> <ticket>... -- <options>

Starts one ${s.lanes.landing > 1 ? "" : "and only one "}agent that merges finished tickets' branches together, tests the result once and puts it on ${s.main}.
Takes ${s.land.min} to ${s.land.max} tickets. \`agents\` shows which are ready.

  <worktree>  the path of a free worktree
  <thread>    a chirp topic under ${s.topic}
  options     go to claude as they are. They have to name a --model, and \`route land\` picks one`;
  }
  if (command === "agents") {
    return `Usage: agents                 what is running, ready to land, or stopped
       agents stop <ticket>   stop the agent on a ticket. Its worktree stays as it is`;
  }
  return `Usage: ${command ?? "claude|agy"} <ticket> <worktree> <thread> <options>

Starts ${command ?? "an agent"} on a ticket and returns at once. ${s.lanes.task} can run at a time.

  <ticket>    its number. Everything the agent should know is in the ticket or the thread
  <worktree>  the path of a free worktree
  <thread>    a chirp topic under ${s.topic}. The agent posts there, and posts there reach it while it works
  options     go to ${command ?? "the CLI"} as they are. They have to name a --model, and \`route <ticket>\` picks one`;
}

function git(cwd: string, ...args: string[]): { ok: boolean; out: string } {
  const r = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
  return { ok: r.exitCode === 0, out: (r.exitCode === 0 ? r.stdout : r.stderr).toString().trim() };
}

/** Where finished work has to be: the main branch here, and on origin if there is one. */
const mains = (s: Settings, cwd: string) =>
  [`refs/heads/${s.main}`, `refs/remotes/origin/${s.main}`].filter((ref) => git(cwd, "show-ref", "-q", "--verify", ref).ok);

function checkWorktree(s: Settings, given: string): { path: string; branch: string } {
  if (!existsSync(given)) throw new Error(`there is no folder ${given}. Give the worktree's full path`);
  const path = realpathSync(resolve(given));
  const common = (dir: string) => git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir").out;
  if (git(path, "rev-parse", "--show-toplevel").out !== path || common(path) !== common(s.repo)) {
    throw new Error(`${path} isn't a worktree of ${s.repo}`);
  }
  if (path === s.repo) throw new Error("that is the main checkout. Make a worktree for this");
  const branch = git(path, "branch", "--show-current").out;
  if (!branch) throw new Error(`${path} isn't on a branch`);
  return { path, branch };
}

/** What this repo wants every agent to know. */
function forAll(s: Settings): string {
  const { agents } = guide(s);
  return agents && `\n\n${agents}`;
}

export function taskText(s: Settings, r: Run): string {
  const show = s.ticket.map((a) => a.replaceAll("{ticket}", r.id)).join(" ");
  return `Do ticket ${r.id}. \`${show}\` prints it.

You're in ${r.path}, a worktree of your own on the branch ${r.branch}.

Your thread is ${r.thread} on chirp, the message board. \`chirp read\` and \`chirp post "..."\` use it unless you name another. Read it first, since someone may have worked on this before you. ${s.owner} and Tower, who sent you, follow it, and what they post there reaches you while you work. Tower doesn't hear what ${s.owner} says to you there, so if it changes the ticket, put it on the ticket.

Begin a post with one of these, and make its first line say the main thing, because that line is all Tower sees unless it opens the post:
- working: something worth knowing along the way
- question: something only they can answer. Then end your turn, and the answer will come to you
- stuck: you can't go on, and why. This ends your work here
- done: what changed, or the answer if the ticket asks a question. This ends your work here

If you changed anything, commit and push your branch before you post done:. Leave it as it is: don't rebase it onto ${s.main}, merge ${s.main} into it or test it again against ${s.main}. It will be merged together with other finished branches, and the result is tested once, then.${forAll(s)}`;
}

export function landText(s: Settings, r: Run, finished: Run[]): string {
  return `Land these finished tickets on ${s.main} together:
${finished.map((f) => `- ${f.id}: branch ${f.branch}, thread ${f.thread}`).join("\n")}

You're in ${r.path}, a worktree of your own on the branch ${r.branch}.

Merge all the branches here, on top of the latest ${s.main}, with merge commits. Test the combined result once, then put it on ${s.main}, both on origin and in this repo's own ${s.main} branch. If one of them breaks the rest and the fix isn't small, leave that one out, post why in its thread, and land the others.

Your thread is ${r.thread} on chirp, the message board. \`chirp read\` and \`chirp post "..."\` use it unless you name another. What ${s.owner} and Tower, who sent you, post there reaches you while you work.

Begin a post with one of these, and make its first line say the main thing, because that line is all Tower sees unless it opens the post:
- working: something worth knowing along the way
- question: something only they can answer. Then end your turn, and the answer will come to you
- stuck: you can't go on, and why. This ends your work here
- done: which tickets landed and which didn't. This ends your work here${forAll(s)}`;
}

async function start(s: Settings, settingsPath: string, draft: Pick<Run, "id" | "kind" | "cli" | "options" | "thread" | "tickets"> & { worktree: string }) {
  const { worktree, ...rest } = draft;
  if (!s.tools[draft.cli]) throw new Error(`${draft.cli} is turned off in ${settingsPath}`);
  if (rest.thread !== s.topic && !rest.thread.startsWith(`${s.topic}/`)) {
    throw new Error(`the thread has to be under ${s.topic}, or nobody would hear the agent`);
  }
  // Otherwise it would get whatever its CLI happens to default to.
  if (!rest.options.some((o) => /^--model(=|$)/.test(o))) {
    throw new Error(`say which model, with ${rest.kind === "landing" ? "-- " : ""}--model. \`route ${rest.kind === "landing" ? "land" : rest.id}\` picks one`);
  }
  const where = checkWorktree(s, worktree);
  // Under the agent's own login, so that one that can't post isn't started.
  const { cursor } = await read({ topic: rest.thread, newest: 1, limit: 1 }, s.logins[draft.cli] ?? draft.cli);
  return alone(s, () => {
    reap(s);
    const running = all(s).filter((r) => r.status === "running");
    const busy = running.filter((r) => r.kind === rest.kind);
    const limit = s.lanes[rest.kind];
    const on = (r: Run) => (r.kind === "landing" ? `landing ${r.tickets?.join(", ")}` : r.id);
    if (running.some((r) => r.id === rest.id)) throw new Error(`an agent is already on ${rest.id}`);
    const same = running.find((r) => r.path === where.path);
    if (same) throw new Error(`the agent on ${on(same)} is using ${where.path}`);
    if (busy.length >= limit) {
      throw new Error(`all ${limit} ${rest.kind} lane${limit > 1 ? "s are" : " is"} in use: ${busy.map(on).join("; ")}`);
    }
    for (const id of rest.tickets ?? []) {
      const r = get(s, id);
      if (r?.status !== "ready") throw new Error(`${id} isn't ready to land (${r?.status ?? "no agent has been on it"})`);
    }
    const run: Run = { ...rest, ...where, cursor, status: "running", started: Date.now() };
    const log = openSync(logFile(s, run.id), "a");
    const child = spawn(process.execPath, [import.meta.path, "_run", run.id], {
      detached: true,
      stdio: ["ignore", log, log],
      env: toolEnv(settingsPath),
      cwd: where.path,
    });
    closeSync(log);
    child.unref();
    if (!child.pid) throw new Error("the agent's process didn't start");
    save(s, { ...run, pid: child.pid, born: bornAt(child.pid) });
    for (const id of run.tickets ?? []) save(s, { ...(get(s, id) as Run), status: "landing" });
    return run;
  });
}

/** What still has to happen before the work counts as finished, if anything. */
function unfinished(s: Settings, r: Run): string | undefined {
  if (r.kind === "landing") {
    git(r.path, "fetch", "-q", "origin", s.main);
    if (landed(s, r).length === 0) return `None of those branches are on ${mains(s, r.path).join(" and ")} yet.`;
    return;
  }
  const dirty = git(r.path, "status", "--porcelain").out;
  if (dirty) return `There are uncommitted changes in ${r.path}:\n${dirty.split("\n").slice(0, 20).join("\n")}`;
  const branch = git(r.path, "branch", "--show-current").out;
  if (!branch) return `${r.path} isn't on a branch any more.`;
  if (ahead(s, r) && git(r.path, "remote").out.split("\n").includes("origin")) {
    const pushed = git(r.path, "rev-parse", `refs/remotes/origin/${branch}`);
    if (!pushed.ok || pushed.out !== git(r.path, "rev-parse", "HEAD").out) return `The branch ${branch} hasn't been pushed.`;
  }
}

const ahead = (s: Settings, r: Run) => Number(git(r.path, "rev-list", "--count", "HEAD", "--not", ...mains(s, r.path)).out) > 0;

const landed = (s: Settings, r: Run) =>
  (r.tickets ?? []).filter((id) => {
    const branch = get(s, id)?.branch;
    return branch && mains(s, r.path).every((ref) => git(r.path, "merge-base", "--is-ancestor", branch, ref).ok);
  });

export const STATUS = /^\W*(working|question|stuck|done)\W*:/i;

/** Runs in the background for as long as the agent does. */
async function supervise(s: Settings, settingsPath: string, id: string) {
  let run = get(s, id);
  // The process that started this one saves its number just after starting it.
  for (let i = 0; i < 50 && run?.pid !== process.pid; i++) {
    await Bun.sleep(100);
    run = get(s, id);
  }
  if (!run || run.pid !== process.pid) throw new Error(`nothing says to run ${id}`);
  const r = run;
  const cli = CLIS[r.cli];
  const login = s.logins[r.cli] ?? r.cli;
  const name = `${s.name}-${r.id}`.toLowerCase();
  const log = (text: string) => console.log(`[${new Date().toISOString()}] ${text}`);
  const own: Pass | undefined = await issue(s.logins.tower, name, s.topic).catch((e) => {
    log(`it posts with the ${login} login, because it has no pass of its own: ${e.message}`);
    return undefined;
  });
  const identity: Record<string, string> = own ? { CHIRP_PASS: own.pass, CHIRP_BOARD: own.board } : { CHIRP_AS: login };
  const env = toolEnv(settingsPath, { ...identity, CHIRP_NAME: name, CHIRP_THREAD: r.thread }) as Record<string, string | undefined>;
  // Without this an agent can't send agents of its own through here.
  delete env.TOWER_SETTINGS;

  const [exe, ...args] = cli.cmd(r.options);
  const agent: ChildProcess = spawn(Bun.which(exe, { PATH: env.PATH }) ?? exe, args, { cwd: r.path, env, detached: true, stdio: ["pipe", "pipe", "inherit"] });
  let exited = false;
  let over = false;
  let last = Date.now();
  agent.on("error", (e) => {
    log(`${exe} didn't start: ${e.message}`);
    exited = true;
  });
  agent.on("exit", (code) => {
    log(`${exe} ended with ${code}`);
    exited = true;
  });
  agent.stdin?.on("error", () => {});
  createInterface({ input: agent.stdout! }).on("line", (line) => {
    console.log(line);
    last = Date.now();
    try {
      over = cli.over(JSON.parse(line)) ?? over;
    } catch {}
  });

  let said: string | undefined;
  const tell = (text: string) => {
    log(`told it: ${firstLine(text)}`);
    over = false;
    said = undefined;
    last = Date.now();
    agent.stdin?.write(`${JSON.stringify(cli.message(text))}\n`);
  };
  const announce = (text: string) => post(r.thread, text, "dispatch", undefined, s.logins.tower).catch((e) => log(`couldn't post: ${e.message}`));

  let stopping = false;
  process.on("SIGTERM", () => {
    stopping = true;
  });

  const finish = async (status: Run["status"]) => {
    await alone(s, () => {
      if (r.kind === "landing") {
        for (const t of landed(s, r)) save(s, { ...(get(s, t) as Run), status: "landed" });
        release(s, r);
      }
      const branch = git(r.path, "branch", "--show-current").out || r.branch;
      save(s, { ...r, branch, status, ended: Date.now() });
    });
    if (own) await endPass(s.logins.tower, name).catch((e) => log(`couldn't end its pass: ${e.message}`));
    agent.stdin?.end();
    for (let i = 0; i < 100 && !exited && !stopping; i++) await Bun.sleep(100);
    // Anything it left running goes with it.
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      try {
        process.kill(-(agent.pid as number), signal);
        await Bun.sleep(2000);
      } catch {
        break;
      }
    }
    log(`finished: ${status}`);
    process.exit(0);
  };

  let cursor = r.cursor;
  let asked = 0;
  let sentBack = 0;
  const finished = (r.tickets ?? []).map((t) => get(s, t) as Run);
  tell(r.kind === "landing" ? landText(s, r, finished) : taskText(s, r));

  for (;;) {
    await Bun.sleep(POLL);
    const wasOver = over;
    const wasExited = exited;
    let posts: Post[] = [];
    try {
      const got = await read({ topic: r.thread, recursive: 1, since: cursor, limit: 100 }, login);
      posts = got.items;
      cursor = Math.max(cursor, got.cursor);
    } catch (e) {
      log(`couldn't read the thread: ${(e as Error).message}`);
      if (!wasExited && !stopping) continue;
    }
    // The agent can also post with its login directly, and then its name is missing.
    const mine = (p: Post) => (own ? p.agent === name : p.meta?.from === name) || (p.agent === login && !p.meta?.from && STATUS.test(p.body));
    const others = posts.filter((p) => !mine(p) && !(p.agent === s.logins.tower && p.meta?.from === "dispatch"));
    for (const p of posts.filter(mine)) {
      const status = p.body.match(STATUS)?.[1].toLowerCase();
      if (status) said = status;
      asked = 0;
    }

    if (stopping) await finish("stopped");
    if (others.length && !wasExited) {
      tell(others.map((p) => `${author(p)} posted #${p.seq} in ${p.topic}:\n\n${p.body}`).join("\n\n---\n\n"));
      continue;
    }
    if (!wasOver && !wasExited) continue;

    if (said === "done") {
      const problem = unfinished(s, r);
      if (!problem) await finish(r.kind === "landing" ? "landed" : ahead(s, r) ? "ready" : "answered");
      else if (!wasExited && sentBack++ < 2) tell(`${problem}\n\nFix that, then post done: again.`);
      else {
        await announce(`stuck: it says it's done, but it isn't. ${problem}`);
        await finish("stuck");
      }
    } else if (said === "stuck") await finish("stuck");
    else if (wasExited) {
      await announce(`stuck: the agent on ${r.id} ended without saying how it went. Its worktree is as it left it.`);
      await finish("stuck");
    } else if (said !== "question" && Date.now() - last > (said === "working" ? WORKING : QUIET)) {
      if (asked++ < 2) tell("Post to your thread how it stands, beginning with working:, question:, stuck: or done:.");
      else {
        await announce(`stuck: the agent on ${r.id} stopped and isn't answering. Its worktree is as it left it.`);
        await finish("stuck");
      }
    }
  }
}

export function describe(s: Settings): string {
  const runs = all(s);
  const minutes = (r: Run) => `${Math.round((Date.now() - r.started) / 60_000)} min`;
  const by = (status: string) => runs.filter((r) => r.status === status);
  const running = (kind: string) => by("running").filter((r) => r.kind === kind);
  const lines = [
    `Task lanes: ${running("task").length} of ${s.lanes.task} in use`,
    ...running("task").map((r) => `  ${r.id}: ${[r.cli, ...r.options].join(" ")}, ${minutes(r)}, ${r.path}, ${r.thread}`),
    `Landing lanes: ${running("landing").length} of ${s.lanes.landing} in use`,
    ...running("landing").map((r) => `  ${r.tickets?.join(", ")}: ${[r.cli, ...r.options].join(" ")}, ${minutes(r)}, ${r.path}, ${r.thread}`),
    `Ready to land: ${by("ready").map((r) => r.id).join(", ") || "none"} (${s.land.min} to ${s.land.max} land together)`,
  ];
  const ended = runs.filter((r) => ["stuck", "stopped", "gone"].includes(r.status));
  if (ended.length) lines.push("Stopped before finishing:", ...ended.map((r) => `  ${r.id}: ${r.status}, ${r.path}, ${r.thread}`));
  return lines.join("\n");
}

async function main(argv: string[]) {
  const [command, ...args] = argv;
  const settingsPath = find();
  const s = load(settingsPath);
  if (command === "_run") return supervise(s, settingsPath, args[0]);
  const help = !args.length || ["--help", "-h", "help"].includes(args[0]);

  if (command === "agents") {
    if (args.length && help) return console.log(usage(s, command));
    await alone(s, () => reap(s));
    if (!args.length) return console.log(describe(s));
    if (args[0] !== "stop" || !args[1]) throw new Error(usage(s, command));
    const r = get(s, args[1].replace("#", ""));
    if (!r || r.status !== "running" || !alive(r)) throw new Error(`no agent is on ${args[1]}`);
    process.kill(r.pid as number, "SIGTERM");
    return console.log(`stopping the agent on ${r.id}`);
  }
  if (command === "land") {
    if (help) return console.log(usage(s, command));
    const cut = args.indexOf("--");
    const [worktree, thread, ...given] = cut < 0 ? args : args.slice(0, cut);
    const tickets = [...new Set(given.map((t) => t.replace("#", "")))];
    if (tickets.length < s.land.min || tickets.length > s.land.max) {
      throw new Error(`${s.land.min} to ${s.land.max} tickets land together, and that is ${tickets.length}`);
    }
    const id = `landing-${new Date().toISOString().replace(/\D/g, "").slice(2, 14)}`;
    const options = cut < 0 ? [] : args.slice(cut + 1);
    const r = await start(s, settingsPath, { id, kind: "landing", cli: "claude", options, thread, tickets, worktree });
    return console.log(`landing ${tickets.join(", ")} in ${r.path}. It will post in ${r.thread}`);
  }
  if (command && command in CLIS) {
    if (help) return console.log(usage(s, command));
    const [ticket, worktree, thread, ...options] = args;
    const id = ticket.replace("#", "");
    if (!/^[A-Za-z0-9][\w.-]*$/.test(id)) throw new Error(`"${ticket}" isn't a ticket number`);
    if (!worktree || !thread) throw new Error(usage(s, command));
    const r = await start(s, settingsPath, { id, kind: "task", cli: command, options, thread, worktree });
    return console.log(`${command} is on ${id} in ${r.path}. It will post in ${r.thread}`);
  }
  console.log(`${usage(s)}\n\n${usage(s, "land")}\n\n${usage(s, "agents")}`);
}

if (import.meta.main) {
  await main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
