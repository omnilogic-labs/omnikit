import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { call, endPass, issue, type Pass, seen } from "./board";
import { claim, leave, page, takeOver, threadsOf } from "./claims";
import { author, firstLine, type Post, post, read } from "./chirp";
import { freshMain } from "./fresh";
import { git, gitFor } from "./git";
import { startHidden } from "./hidden";
import { isMe, me } from "./names";
import { bring, isOurs, pick, settle, take, type Work, work } from "./ready";
import { all, alive, alone, askedToStop, askToStop, bornAt, forgetStop, get, lastRead, logFile, reap, release, type Run, save, saveRead, tickets } from "./runs";
import { told } from "./roles";
import { find, load, output, type Settings, toolEnv } from "./settings";
import { showAgents, showPrompt } from "./shown";

/**
 * How each CLI is started so that it keeps listening on stdin, how it carries on an earlier conversation, which event says
 * that it has taken in a message, by its id, and which ones show it at work (false) or done with a turn (true).
 */
const CLIS: Record<string, { cmd: (options: string[]) => string[]; back?: (session: string) => string[]; message: (text: string, id: string) => object; got?: (e: any) => string | undefined; over: (e: any) => boolean | undefined }> = {
  claude: {
    cmd: (o) => ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--replay-user-messages", "--dangerously-skip-permissions", ...o],
    back: (session) => ["--resume", session],
    message: (text, id) => ({ type: "user", uuid: id, message: { role: "user", content: [{ type: "text", text }] } }),
    got: (e) => (e.isReplay ? e.uuid : undefined),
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
/** How long one that has finished can take to be gone. */
const LEAVING = seconds("TOWER_LEAVING", 20);

function usage(s: Settings, command?: string): string {
  if (command === "land") {
    return `Usage: land <worktree> <thread> <ticket>... -- <options>

Starts one ${s.lanes.landing > 1 ? "" : "and only one "}agent that merges finished tickets' branches together, tests the result once and puts it on ${s.main}.
Takes ${s.land.min} to ${s.land.max} tickets, or fewer with --early. \`agents\` shows which are ready, and it doesn't matter
which machine they were done on.

  <worktree>  the path of a free worktree
  <thread>    a chirp topic under ${s.topic}
  --early     goes before the --, for work that shouldn't wait for more to be ready
  options     go to claude as they are. They have to name a --model, and \`route land\` picks one`;
  }
  if (command === "agents") {
    return `Usage: agents                 what is running, ready to land, or stopped
       agents stop <ticket>   stop the agent on a ticket. Its worktree stays as it is
       agents leave <ticket>  give up a ticket, so that another Tower can take it
       agents take <ticket>   take a ticket from a Tower whose machine is off. If an agent is still on it there, two will be`;
  }
  return `Usage: ${command ?? "claude|agy"} <ticket> <worktree> <thread> <options>

Starts ${command ?? "an agent"} on a ticket and returns at once. ${s.lanes.task} can run at a time. On a ticket it has
worked on before, it comes back with what it remembers.

  <ticket>    its number, or several that belong together, as in 12,13. They get one agent and one branch, and the
              first is what it goes by from then on. Everything the agent should know is in the ticket or the thread
  <worktree>  the path of a free worktree
  <thread>    a chirp topic under ${s.topic}. The agent posts there, and posts there reach it while it works
  options     go to ${command ?? "the CLI"} as they are. They have to name a --model, and \`route <ticket>\` picks one`;
}

/** The main branch here, and on origin if there is one. */
const mains = (s: Settings, cwd: string) =>
  [`refs/heads/${s.main}`, `refs/remotes/origin/${s.main}`].filter((ref) => git(cwd, "show-ref", "-q", "--verify", ref).ok);

/** Where landed work has to be. When that is origin, the branch here is brought up to it before each new worktree. */
const goal = (s: Settings, cwd: string) => mains(s, cwd).at(-1) ?? s.main;

/** A folder as this system writes it. Git on Windows says D:/x for D:\x. */
const folder = (path: string) => (existsSync(path) ? realpathSync(path) : path);

function checkWorktree(s: Settings, given: string): { path: string; branch: string } {
  if (!existsSync(given)) throw new Error(`there is no folder ${given}. Give the worktree's full path`);
  const path = realpathSync(resolve(given));
  const common = (dir: string) => folder(git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir").out);
  if (folder(git(path, "rev-parse", "--show-toplevel").out) !== path || common(path) !== common(s.repo)) {
    throw new Error(`${path} isn't a worktree of ${s.repo}`);
  }
  if (path === s.repo) throw new Error("that is the main checkout. Make a worktree for this");
  const branch = git(path, "branch", "--show-current").out;
  if (!branch) throw new Error(`${path} isn't on a branch`);
  return { path, branch };
}

export function taskText(s: Settings, r: Run): string {
  const show = s.ticket.map((a) => a.replaceAll("{ticket}", r.id)).join(" ");
  const text = told(s, "worker", { ticket: r.id, show, path: r.path, branch: r.branch, thread: r.thread });
  const others = r.also?.map((id) => `- ${id}: \`${s.ticket.map((a) => a.replaceAll("{ticket}", id)).join(" ")}\` prints it, and its thread is ${s.topic}/${id}`);
  return others?.length ? `${text}\n\nDo these tickets together with it, on the same branch. What is posted in their threads reaches you too:\n${others.join("\n")}` : text;
}

export function backText(s: Settings, r: Run, posts: string): string {
  const show = s.ticket.map((a) => a.replaceAll("{ticket}", r.id)).join(" ");
  const how = r.back?.status;
  const earlier = how === "gone" ? "hadn't finished when you were cut off" : how === "stuck" || how === "stopped" ? "hadn't finished when you stopped" : "finished earlier";
  const text = told(s, "back", { ticket: r.id, earlier, show, path: r.path, branch: r.branch, thread: r.thread });
  return posts ? `${text}\n\nPosted there since:\n\n${posts}` : text;
}

export function landText(s: Settings, r: Run): string {
  const list = (r.work ?? []).map((w) => `- ${w.tickets.join(" and ")}: branch ${w.branch}, at commit ${w.commit}, thread ${threadOf(s, w)}`).join("\n");
  return told(s, "lander", { tickets: list, path: r.path, branch: r.branch, thread: r.thread });
}

/** Where the agent that did this posted. */
const threadOf = (s: Settings, w: Work) => (isOurs(s, w) && get(s, w.tickets[0])?.thread) || `${s.topic}/${w.tickets[0]}`;

/** The conversation of the agent that was on a ticket before, for it to carry on. */
function earlier(s: Settings, id: string, cli: string): Run["back"] {
  const r = get(s, id);
  if (r?.kind !== "task" || r.cli !== cli || !CLIS[cli]?.back || !existsSync(logFile(s, id))) return;
  const session = [...readFileSync(logFile(s, id), "utf8").matchAll(/"session_id":"([\w-]+)"/g)].at(-1)?.[1];
  return session ? { session, status: r.status, since: r.ended ?? r.started, read: lastRead(s, id) } : undefined;
}

/** Whether an agent has finished, and could be brought back. */
export const resting = (r: Run) => r.kind === "task" && r.status !== "running" && Boolean(CLIS[r.cli]?.back);

/** What Tower has to know when it posts in the thread of an agent that has finished: nobody is listening there. */
export function unheard(s: Settings, topic: string): string | undefined {
  const runs = all(s);
  const r = runs.findLast((r) => r.kind === "task" && threadsOf(s, r).some((t) => topic === t || topic.startsWith(`${t}/`)));
  if (!r || r.status === "running") return;
  const free = existsSync(r.path) && !runs.some((o) => o.status === "running" && o.path === r.path) && git(r.path, "branch", "--show-current").out === r.branch;
  const again = [r.cli, tickets(r).join(","), free ? r.path : "<a free worktree>", r.thread, ...r.options].join(" ");
  const how = resting(r) ? "To bring it back with what it remembers and what was posted since" : "To have an agent on it again";
  return `The agent on ${tickets(r).join(" and ")} has finished and won't see this. ${how}: ${again}`;
}

/** Brings an agent back because {owner} wrote to it. They are waiting for an answer, so this doesn't wait for a lane. */
export async function wake(s: Settings, settingsPath: string, r: Run): Promise<Run> {
  const busy = all(s).some((o) => o.status === "running" && o.path === r.path);
  let worktree = r.path;
  if (busy || !existsSync(r.path) || git(r.path, "branch", "--show-current").out !== r.branch) {
    const name = `${r.id}-again-${Date.now().toString(36).slice(-5)}`.toLowerCase();
    const stale = await freshMain(s, settingsPath);
    if (stale) console.error(stale);
    const made = await output(s.claim.map((a) => a.replaceAll("{name}", name)), { cwd: s.repo, env: toolEnv(settingsPath), timeout: 300_000 });
    worktree = made.out.trim().split("\n").at(-1) ?? "";
    if (made.code !== 0 || !existsSync(worktree)) throw new Error(`no worktree for it: ${(made.err || made.out).trim().slice(0, 300)}`);
    // What it finished may not have landed yet.
    const { branch } = checkWorktree(s, worktree);
    if (branch !== r.branch && git(worktree, "rev-parse", "-q", "--verify", r.branch).ok && !git(worktree, "merge-base", "--is-ancestor", r.branch, "HEAD").ok) {
      git(worktree, "reset", "-q", "--hard", r.branch);
    }
  }
  const { id, kind, cli, options, thread, also } = r;
  return start(s, settingsPath, { id, kind, cli, options, thread, also, worktree }, true);
}

/** Waits for an agent that has finished to be gone, and says whether it is. */
async function gone(r: Run): Promise<boolean> {
  for (const until = Date.now() + LEAVING; alive(r) && Date.now() < until; ) await Bun.sleep(200);
  return !alive(r);
}

/**
 * Brings a worktree with nothing of its own in it up to origin's main branch, because the one here, which it was made from, can be
 * behind. One with work in it stays as it is. Returns why it couldn't, if so.
 */
function catchUp(s: Settings, path: string): string | undefined {
  if (!git(path, "remote").out.split("\n").includes("origin")) return;
  const tip = `refs/remotes/origin/${s.main}`;
  const fetched = gitFor(300_000, path, "fetch", "-q", "origin", `+refs/heads/${s.main}:${tip}`);
  if (!fetched.ok) return fetched.out || "git fetch took too long";
  if (git(path, "status", "--porcelain", "-uno").out || !git(path, "merge-base", "--is-ancestor", "HEAD", tip).ok) return;
  const moved = git(path, "merge", "-q", "--ff-only", tip);
  return moved.ok ? undefined : moved.out;
}

/** Throws if something here is in the way of starting this. */
function check(s: Settings, rest: Pick<Run, "id" | "kind" | "also" | "tickets">, path: string, now: boolean) {
  const running = all(s).filter((r) => r.status === "running");
  const busy = running.filter((r) => r.kind === rest.kind);
  const limit = s.lanes[rest.kind];
  const on = (r: Run) => (r.kind === "landing" ? `landing ${r.tickets?.join(", ")}` : tickets(r).join(" and "));
  const taken = tickets(rest).find((id) => running.some((r) => r.kind === "task" && tickets(r).includes(id)));
  if (taken) throw new Error(`an agent is already on ${taken}`);
  const same = running.find((r) => r.path === path);
  if (same) throw new Error(`the agent on ${on(same)} is using ${path}`);
  if (busy.length >= limit && !now) {
    throw new Error(`all ${limit} ${rest.kind} lane${limit > 1 ? "s are" : " is"} in use: ${busy.map(on).join("; ")}`);
  }
  if (rest.tickets) pick(s, rest.tickets);
}

/** Starts what looks after a run, to go on when this process and Tower have ended. */
function background(s: Settings, run: Run, cmd: string[], env: Record<string, string>): number {
  if (process.platform === "win32") return startHidden(cmd, run.path, env);
  const log = openSync(logFile(s, run.id), "a");
  const child = spawn(cmd[0], cmd.slice(1), { detached: true, stdio: ["ignore", log, log], env, cwd: run.path });
  closeSync(log);
  child.unref();
  if (!child.pid) throw new Error("the agent's process didn't start");
  return child.pid;
}

async function start(
  s: Settings,
  settingsPath: string,
  draft: Pick<Run, "id" | "kind" | "cli" | "options" | "thread" | "also" | "tickets"> & { worktree: string },
  now = false,
) {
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
  // Whatever is written down about it, two agents on a ticket would undo each other's work.
  const before = get(s, rest.id);
  if (before && before.status !== "running" && !(await gone(before))) throw new Error(`an agent is still on ${rest.id}, though it is down as ${before?.status}`);
  await alone(s, () => {
    reap(s);
    // Before anything is said on the board, and again below, when nobody else can take the lane.
    check(s, rest, where.path, now);
  });
  const behind = catchUp(s, where.path);
  // Someone the owner is waiting for starts anyway.
  if (behind && !now) throw new Error(`${where.path} couldn't be brought up to ${s.main} on origin: ${behind}`);
  if (rest.tickets) bring(s, rest.tickets);
  const claimed = await claim(s, threadsOf(s, rest));
  return alone(s, () => {
    reap(s);
    check(s, rest, where.path, now);
    const taken = rest.tickets && take(s, rest.tickets);
    const run: Run = { ...rest, ...where, work: taken, cursor, claimed: true, status: "running", started: Date.now(), back: earlier(s, rest.id, rest.cli) };
    forgetStop(s, run.id);
    const pid = background(s, run, [process.execPath, import.meta.path, "_run", run.id], toolEnv(settingsPath));
    save(s, { ...run, pid, born: bornAt(pid) });
    for (const w of taken ?? []) if (isOurs(s, w)) save(s, { ...(get(s, w.tickets[0]) as Run), status: "landing" });
    // What it had finished before isn't finished any more.
    if (run.kind === "task") settle(s);
    return run;
  }).catch(async (e) => {
    if (rest.kind === "landing") await alone(s, () => settle(s)).catch(() => {});
    await leave(s, claimed).catch(() => {});
    throw e;
  });
}

/** What still has to happen before the work counts as finished, if anything. */
function unfinished(s: Settings, r: Run): string | undefined {
  if (r.kind === "landing") {
    git(r.path, "fetch", "-q", "origin", s.main);
    if (landed(s, r).length === 0) return `None of those branches are on ${goal(s, r.path)} yet.`;
    return;
  }
  const dirty = git(r.path, "status", "--porcelain").out;
  if (dirty) return `There are uncommitted changes in ${r.path}:\n${dirty.split("\n").slice(0, 20).join("\n")}`;
  const branch = git(r.path, "branch", "--show-current").out;
  if (!branch) return `${r.path} isn't on a branch any more.`;
  if (ahead(s, r) && git(r.path, "remote").out.split("\n").includes("origin")) {
    // An agent that came back can have a new branch, with nothing on it that isn't already there under the old one.
    if (!git(r.path, "for-each-ref", "--contains", "HEAD", "refs/remotes/origin").out) return `The branch ${branch} hasn't been pushed.`;
  }
}

const ahead = (s: Settings, r: Run) => Number(git(r.path, "rev-list", "--count", "HEAD", "--not", ...mains(s, r.path)).out) > 0;

const landed = (s: Settings, r: Run) =>
  (r.work ?? []).filter((w) => git(r.path, "merge-base", "--is-ancestor", w.commit, goal(s, r.path)).ok);

/** Has the thread's page say what the ticket is and link to it. What someone has put there stays. */
async function introduce(s: Settings, settingsPath: string, id: string, thread: string) {
  const { out, err, code } = await output(s.about.map((a) => a.replaceAll("{ticket}", id)), { cwd: s.repo, env: toolEnv(settingsPath) });
  if (code !== 0) throw new Error(err.trim().slice(0, 300));
  const { title, url } = JSON.parse(out);
  await call(s.logins.tower, "PUT", `/api/topics/${thread}`, { meta: { description: title, link: url, ...(await page(s, thread)) } });
}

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
  const env = toolEnv(settingsPath, { ...identity, CHIRP_NAME: name, CHIRP_THREAD: r.thread, CHIRP_TOWER: me(s) }) as Record<string, string | undefined>;
  // Without this an agent can't send agents of its own through here.
  delete env.TOWER_SETTINGS;

  const [exe, ...args] = cli.cmd(r.options);
  let agent: ChildProcess;
  let exited = false;
  let over = false;
  let last = Date.now();
  const open = (back: string[] = []) => {
    let heard = false;
    agent = spawn(Bun.which(exe, { PATH: env.PATH }) ?? exe, [...args, ...back], {
      cwd: r.path,
      env,
      // Its own process group is how it is ended elsewhere. On Windows it shares this one's hidden console, which it can only do undetached and with pipes.
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["pipe", "pipe", process.platform === "win32" ? "pipe" : "inherit"],
    });
    agent.stderr?.on("data", (text) => appendFileSync(logFile(s, id), text));
    agent.on("error", (e) => {
      log(`${exe} didn't start: ${e.message}`);
      exited = true;
    });
    agent.on("exit", (code) => {
      log(`${exe} ended with ${code}`);
      if (!back.length || heard || stopping) exited = true;
      else {
        log("its earlier conversation is gone, so it starts afresh");
        relayed.clear();
        open();
        tell(taskText(s, r));
      }
    });
    agent.stdin?.on("error", () => {});
    createInterface({ input: agent.stdout! }).on("line", (line) => {
      console.log(line);
      last = Date.now();
      try {
        const event = JSON.parse(line);
        const taken = cli.got?.(event) ?? "";
        const read = relayed.get(taken);
        if (own && read) seen(own, read).catch((e) => log(`couldn't mark what it read: ${e.message}`));
        if (relayed.delete(taken)) noteRead();
        const at = cli.over(event);
        if (at === false) heard = true;
        over = at ?? over;
      } catch {}
    });
  };

  let said: string | undefined;
  /** The posts in each message to the agent, which may be busy for a while before it takes one in. */
  const relayed = new Map<string, number[]>();
  /** The last post that has been passed on to it, or didn't need to be. */
  let passed = r.cursor;
  let noted: number | undefined;
  const noteRead = () => {
    const read = Math.min(passed, ...[...relayed.values()].flat().map((seq) => seq - 1));
    if (read === noted) return;
    try {
      saveRead(s, id, read);
      noted = read;
    } catch (e) {
      log(`couldn't write down what it read: ${(e as Error).message}`);
    }
  };
  const tell = (text: string, posts: Post[] = []) => {
    log(`told it: ${firstLine(text)}`);
    over = false;
    said = undefined;
    last = Date.now();
    const id = crypto.randomUUID();
    if (posts.length && cli.got) relayed.set(id, posts.map((p) => p.seq));
    agent.stdin?.write(`${JSON.stringify(cli.message(text, id))}\n`);
  };
  const announce = (text: string) => post(r.thread, text, "dispatch", undefined, s.logins.tower).catch((e) => log(`couldn't post: ${e.message}`));

  let stopping = false;
  process.on("SIGTERM", () => {
    stopping = true;
  });

  const finish = async (status: Run["status"]) => {
    const on = landed(s, r);
    await alone(s, () => {
      if (r.kind === "landing") {
        // One whose agent has come back meanwhile has more to land.
        for (const w of on.filter((w) => isOurs(s, w))) {
          const t = get(s, w.tickets[0]) as Run;
          if (t.status === "landing") save(s, { ...t, status: "landed" });
        }
        release(s, r);
      }
      const branch = git(r.path, "branch", "--show-current").out || r.branch;
      save(s, { ...r, branch, commit: git(r.path, "rev-parse", "HEAD").out, status, ended: Date.now() });
      const problem = settle(s);
      if (problem) log(problem);
    });
    await showAgents(s).catch((e) => log(`couldn't show how it stands: ${e.message}`));
    // The Tower whose agent made it can't see what happened here.
    for (const w of (r.work ?? []).filter((w) => !isOurs(s, w))) {
      const text = on.includes(w) ? `${s.name} landed this on ${s.main}.` : `${s.name} was landing this, and it isn't on ${s.main}. It is ready to land again.`;
      await post(threadOf(s, w), text, "dispatch", undefined, s.logins.tower).catch((e) => log(`couldn't post: ${e.message}`));
    }
    // Nobody comes back to a landing, and its thread may be used for the next one. When that is a ticket's thread, the ticket keeps it.
    const kept = new Set(all(s).filter((o) => o.kind === "task").flatMap((o) => threadsOf(s, o)));
    if (r.kind === "landing") await leave(s, threadsOf(s, r).filter((t) => !kept.has(t))).catch((e) => log(`couldn't leave its thread: ${e.message}`));
    if (own) await endPass(s.logins.tower, name).catch((e) => log(`couldn't end its pass: ${e.message}`));
    agent.stdin?.end();
    for (let i = 0; i < 100 && !exited && !stopping; i++) await Bun.sleep(100);
    forgetStop(s, r.id);
    // Anything it left running goes with it.
    if (process.platform === "win32") Bun.spawnSync(["taskkill", "/T", "/F", "/PID", `${agent.pid}`], { stdout: "ignore", stderr: "ignore", windowsHide: true });
    else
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

  const pages = r.kind === "task" ? [[r.id, r.thread], ...(r.also ?? []).map((id) => [id, `${s.topic}/${id}`])] : [];
  const introduced = Promise.all(
    pages.map(([id, thread]) => introduce(s, settingsPath, id, thread).catch((e) => log(`couldn't put the ticket on its thread's page: ${e.message}`))),
  );
  /** Tells it what it is there for, and shows that to its owner. The page is written again after that, so the ticket goes on it first. */
  const begin = (text: string, posts: Post[] = [], missed = "") => {
    tell(missed || text, posts);
    const also = posts.length ? `\n\nWith it came what was posted since: ${posts.map((p) => `#${p.seq}`).join(", ")}` : "";
    introduced
      .then(() => showPrompt(s, r, text + also))
      .then(() => showAgents(s))
      .catch((e) => log(`couldn't show what it was told: ${e.message}`));
  };

  const threads = [...new Set([r.thread, ...threadsOf(s, r)])];
  /** Reads all its threads. One can have read further than another, and what is past the nearest comes with the next look. */
  const readAll = async (q: Record<string, string | number>) => {
    const got = await Promise.all(threads.map((topic) => read({ topic, recursive: 1, limit: 100, ...q }, login)));
    const cursor = Math.min(...got.map((g) => g.cursor));
    const posts = new Map(got.flatMap((g) => g.items).filter((p) => p.seq <= cursor).map((p) => [p.seq, p]));
    return { items: [...posts.values()].sort((a, b) => a.seq - b.seq), cursor };
  };

  let cursor = r.cursor;
  let asked = 0;
  let sentBack = 0;
  // The agent can also post with its login directly, and then its name is missing.
  const mine = (p: Post) => (own ? p.agent === name : p.meta?.from === name) || (p.agent === login && !p.meta?.from && STATUS.test(p.body));
  const others = (posts: Post[]) => posts.filter((p) => !mine(p) && !p.meta?.claim && !(p.agent === s.logins.tower && p.meta?.from === "dispatch"));
  const relay = (posts: Post[]) => posts.map((p) => `${author(p)} posted #${p.seq} in ${p.topic}:\n\n${p.body}`).join("\n\n---\n\n");

  if (r.kind === "landing") {
    open();
    begin(landText(s, r));
  } else if (r.back) {
    const { session, since, read } = r.back;
    const got = await readAll({ newest: 1 });
    cursor = got.cursor;
    open(cli.back?.(session));
    const missed = others(got.items).filter((p) => (read ? p.seq > read : p.created_at > since));
    passed = cursor;
    begin(backText(s, r, ""), missed, backText(s, r, relay(missed)));
  } else {
    open();
    begin(taskText(s, r));
  }
  noteRead();

  for (;;) {
    await Bun.sleep(POLL);
    stopping ||= askedToStop(s, r.id);
    const wasOver = over;
    const wasExited = exited;
    let posts: Post[] = [];
    try {
      const got = await readAll({ since: cursor });
      posts = got.items;
      cursor = Math.max(cursor, got.cursor);
    } catch (e) {
      log(`couldn't read the thread: ${(e as Error).message}`);
      if (!wasExited && !stopping) continue;
    }
    const toIt = others(posts);
    for (const p of posts.filter(mine)) {
      const status = p.body.match(STATUS)?.[1].toLowerCase();
      if (status) said = status;
      asked = 0;
    }

    if (stopping) await finish("stopped");
    if (toIt.length && !wasExited) tell(relay(toIt), toIt);
    if (!toIt.length || !wasExited) {
      passed = cursor;
      noteRead();
    }
    if (toIt.length && !wasExited) continue;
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
    ...running("task").map((r) => `  ${tickets(r).join(" and ")}: ${[r.cli, ...r.options].join(" ")}, ${minutes(r)}, ${r.path}, ${r.thread}`),
    `Landing lanes: ${running("landing").length} of ${s.lanes.landing} in use`,
    ...running("landing").map((r) => `  ${r.tickets?.join(", ")}: ${[r.cli, ...r.options].join(" ")}, ${minutes(r)}, ${r.path}, ${r.thread}`),
  ];
  try {
    const known = work(s);
    const list = (by?: string) => known.filter((w) => w.by === by).map((w) => w.tickets.join(" and ")).join(", ");
    lines.push(`Ready to land: ${list() || "none"} (${s.land.min} to ${s.land.max} land together)`);
    for (const by of new Set(known.map((w) => w.by))) if (by && !isMe(s, by)) lines.push(`${by} is landing ${list(by)}`);
  } catch (e) {
    lines.push((e as Error).message);
  }
  const ended = runs.filter((r) => ["stuck", "stopped", "gone"].includes(r.status));
  if (ended.length) lines.push("Stopped before finishing:", ...ended.map((r) => `  ${r.id}: ${r.status}, ${r.path}, ${r.thread}`));
  return lines.join("\n");
}

async function main(argv: string[]) {
  const [command, ...args] = argv;
  const settingsPath = find();
  const s = load(settingsPath);
  if (command === "_run" && process.platform === "win32") {
    // It was started without the log as its output.
    const write = (...text: unknown[]) => appendFileSync(logFile(s, args[0]), `${text.join(" ")}\n`);
    console.log = write;
    console.error = write;
  }
  if (command === "_run") return supervise(s, settingsPath, args[0]);
  const help = !args.length || ["--help", "-h", "help"].includes(args[0]);

  if (command === "agents") {
    if (args.length && help) return console.log(usage(s, command));
    const problem = await alone(s, () => {
      reap(s);
      return settle(s);
    });
    if (!args.length) return console.log(problem ? `${describe(s)}\n${problem}` : describe(s));
    if (args[0] === "leave" && args[1]) {
      const id = args[1].replace("#", "");
      const r = get(s, id);
      if (r && (r.status === "running" ? alive(r) : !(await gone(r)))) throw new Error(`an agent is still on ${id}. Stop it first`);
      await leave(s, threadsOf(s, r ?? { id, kind: "task", thread: s.topic }));
      return console.log(`${id} is free for another Tower`);
    }
    if (args[0] === "take" && args[1]) {
      const id = args[1].replace("#", "");
      const had = await takeOver(s, `${s.topic}/${id}`);
      return console.log(!had ? `nobody has ${id}, so it is free to start` : isMe(s, had) ? `${id} is yours already` : `${id} is yours now, and ${had} no longer has it`);
    }
    if (args[0] !== "stop" || !args[1]) throw new Error(usage(s, command));
    const r = get(s, args[1].replace("#", ""));
    if (!r || r.status !== "running" || !alive(r)) throw new Error(`no agent is on ${args[1]}`);
    askToStop(s, r);
    return console.log(`stopping the agent on ${r.id}`);
  }
  if (command === "land") {
    if (help) return console.log(usage(s, command));
    const cut = args.indexOf("--");
    const own = cut < 0 ? args : args.slice(0, cut);
    const early = own.includes("--early");
    const [worktree, thread, ...given] = own.filter((a) => a !== "--early");
    const landing = [...new Set(given.map((t) => t.replace("#", "")))];
    if (!landing.length) throw new Error(usage(s, command));
    if (landing.length > s.land.max) throw new Error(`at most ${s.land.max} tickets land together, and that is ${landing.length}`);
    if (landing.length < s.land.min && !early) {
      throw new Error(`${s.land.min} or more tickets land together, and that is ${landing.length}. If it can't wait, add --early before the --`);
    }
    const id = `landing-${new Date().toISOString().replace(/\D/g, "").slice(2, 14)}`;
    const options = cut < 0 ? [] : args.slice(cut + 1);
    const r = await start(s, settingsPath, { id, kind: "landing", cli: "claude", options, thread, tickets: landing, worktree });
    return console.log(`landing ${landing.join(", ")} in ${r.path}. It will post in ${r.thread}`);
  }
  if (command && command in CLIS) {
    if (help) return console.log(usage(s, command));
    const [ticket, worktree, thread, ...options] = args;
    const [id, ...also] = [...new Set(ticket.split(",").map((t) => t.trim().replace("#", "")))];
    if ([id, ...also].some((t) => !/^[A-Za-z0-9][\w.-]*$/.test(t))) throw new Error(`"${ticket}" isn't a ticket number`);
    if (!worktree || !thread) throw new Error(usage(s, command));
    const r = await start(s, settingsPath, { id, kind: "task", cli: command, options, thread, worktree, ...(also.length && { also }) });
    return console.log(`${command} is on ${tickets(r).join(" and ")} in ${r.path}. It will post in ${r.thread}`);
  }
  console.log(`${usage(s)}\n\n${usage(s, "land")}\n\n${usage(s, "agents")}`);
}

if (import.meta.main) {
  await main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
