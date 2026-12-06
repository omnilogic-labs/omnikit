import { atom, read, update } from "claude-code";
import type { EngineInterface, Register } from "claude-code";

import type { MailBand, WorkerEngine, WorkerFeed, WorkerJob } from "../types";
import {
  ARTIFACT_URL,
  MAIL_MAX,
  MAIL_POLL_MS,
  MAIL_RULE,
  deliveredText,
  isSingleOmsg,
  mailArgs,
  parseCount,
  parseHookStart,
  parseRecords,
  questionnaireTitle,
  runnerMailRecipient,
  type MailPaths,
} from "./mail";
import { headedDenial, headedLaunch, launchDenial, rawLaunch } from "./launch-guard";
import { looksUnclosed, removalDenial, removalStall, unclosedDenial } from "./stall-guard";
import { SWEEP_EVERY_MS, sweepable, sweptNote, sweptNotice, type SweepAgent } from "./sweep";
import { idleLanes, jobLines, ledgerLines, sweepPrompt, sweepReport } from "./worker-sweep";
import {
  CATCHUP_BYTES,
  READ_MAX,
  emptyFeed,
  itemLine,
  noticeText,
  parseLines,
  splitChunk,
  statusLine,
} from "./worker-stream";

// The plugin's name, as .claude-plugin/plugin.json gives it. The tool is listed
// as mcp__<plugin>__<name>; the tool.call matcher below spells the full name as
// a literal so the engine's scan can read it, and so do the two atom()
// references (jobs, mail); a rename changes those literals too.
const PLUGIN = "logic-fm";
const TOOL_NAME = "external_worker";
const TOOL = `mcp__${PLUGIN}__${TOOL_NAME}`;
const ROOT = `/tmp/${PLUGIN}/workers`;
const POLL_MS = 1000;
const DEFAULT_TIMEOUT_SEC = 1800;
// The Watch script caps a normal cycle at 120 seconds. Allow time to print its report.
const WATCH_TIMEOUT_MS = 150_000;
// A background Bash call is stopped at its `timeout` (10 minutes when left
// out, 2 hours at most), so the job's call passes one a minute past the
// worker's own limit, and that limit stops short of the cap.
const BASH_BG_MAX_MS = 7_200_000;
const MAX_TIMEOUT_SEC = BASH_BG_MAX_MS / 1000 - 60;
const ENGINES: readonly WorkerEngine[] = ["codex", "agy", "fake"];
// Workers always run unsandboxed with no approval prompts (bin/logic-launch
// enforces it): a git worktree's .git lives outside its cwd and workers need
// the network and somewhere outside cwd for their report, so a sandbox breaks
// commits, tools and reports. There is no sandbox setting.
const NO_SANDBOX =
  "external_worker has no sandbox setting: codex and agy workers always run unsandboxed with " +
  "no approval prompts. Leave sandbox out, and put any limits (review only, do not edit files) " +
  "in the task text.";
const RUNNER = `${PLUGIN}:external-runner`;
// How much of the task a transcript row shows; the job dir keeps all of it.
const TASK_PREVIEW = 80;

const jobs = atom({ plugin: "logic-fm", key: "jobs" } as const, []);
// Each job's live feed, by job id: parsed only while someone looks at the job.
const feeds = atom({ plugin: "logic-fm", key: "feeds" } as const, {} as Record<string, WorkerFeed>);
// Feeds kept, newest jobs first.
const FEEDS_KEPT = 10;
// How much of the stream's end the poll reads for the band's last line.
const TAIL_BYTES = 4096;

type WorkerInput = {
  task?: unknown;
  engine?: unknown;
  cwd?: unknown;
  model?: unknown;
  effort?: unknown;
  sandbox?: unknown;
  timeoutSec?: unknown;
  resume?: unknown;
};

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JOB_ID = /^[0-9a-f]{8}$/i;

// Single-quote a string for bash.
const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

const optional = (v: unknown) => (typeof v === "string" ? v.trim() : "");

// Which bash $.process.run starts. On Windows a bare `bash` from a native
// process is usually C:\Windows\System32\bash.exe, the WSL launcher: it
// hands the script to a Linux shell with "$1" already expanded to nothing and
// cannot read Windows paths. So the first call probes `bash` for an argument
// that survives, and when it does not, looks for Git Bash, the same shell the
// Bash tool uses there.
const BASH_PROBE = 'printf %s "$1"';
const BASH_PROBE_ARG = "omnilogic-bash-ok";
// One probe per session: session.start clears it, so a reload looks again.
let bashFound: Promise<string> | null = null;

async function passesProbe($: EngineInterface, exe: string): Promise<boolean> {
  try {
    const ran = await $.process.run([exe, "-c", BASH_PROBE, "_", BASH_PROBE_ARG]);
    return ran.exitCode === 0 && ran.stdout.trim() === BASH_PROBE_ARG;
  } catch {
    return false;
  }
}

// Where Git for Windows keeps bash.exe: the path Claude Code itself is told
// to use, the usual install folders, then next to whichever git is on PATH.
async function gitBashCandidates($: EngineInterface): Promise<string[]> {
  const env =
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const found: string[] = [];
  const add = (path: string | undefined) => {
    if (path !== undefined && path !== "" && !found.includes(path)) found.push(path);
  };
  add(env.CLAUDE_CODE_GIT_BASH_PATH);
  for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432]) {
    if (base) add(`${base}/Git/bin/bash.exe`);
  }
  if (env.LOCALAPPDATA) add(`${env.LOCALAPPDATA}/Programs/Git/bin/bash.exe`);
  add("C:/Program Files/Git/bin/bash.exe");
  try {
    const where = await $.process.run(["where", "git"]);
    for (const line of where.exitCode === 0 ? where.stdout.split("\n") : []) {
      const m = /^(.*)[\\/](?:cmd|bin|mingw64[\\/]bin)[\\/]git\.exe$/i.exec(line.trim());
      if (m) add(`${m[1]}/bin/bash.exe`);
    }
  } catch {
    // no `where`: not Windows, or git is not on PATH
  }
  return found;
}

function bashExe($: EngineInterface): Promise<string> {
  bashFound ??= (async () => {
    if (await passesProbe($, "bash")) return "bash";
    for (const candidate of await gitBashCandidates($)) {
      if (await passesProbe($, candidate)) return candidate;
    }
    // Nothing better: the caller's own error then says what bash printed.
    return "bash";
  })();
  return bashFound;
}

// What `bash -n` says when a quote, a backtick or a $( in the command is left
// open, or null when bash can parse it (or cannot be asked). Nothing runs.
async function leftOpen($: EngineInterface, command: string): Promise<string | null> {
  try {
    const ran = await $.process.run([await bashExe($), "-n"], { stdin: command, timeoutMs: 5000 });
    const said = /unexpected EOF[^\n]*/.exec(ran.stderr);
    return ran.exitCode !== 0 && said !== null ? said[0] : null;
  } catch {
    return null;
  }
}

const PANE = "workers";
const TAIL_LINES = 40;

// The job the /workers pane shows; a reload resets it to the newest job.
let selected: string | null = null;

function mmss(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(total / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}

// One short phrase for the last stream line. codex prints item.completed:<type>
// plus the item's text; agy prints {"event":...} objects; anything else is cut raw.
function summarize(line: string): string {
  const cut = (t: string) => t.replace(/\s+/g, " ").trim().slice(0, 60);
  if (line === "") return "starting";
  try {
    const ev = JSON.parse(line) as Record<string, unknown>;
    const type = typeof ev.type === "string" ? ev.type : "";
    if (type.startsWith("item.completed")) {
      const item = (ev.item ?? {}) as Record<string, unknown>;
      const text = typeof item.text === "string" ? item.text : "";
      return cut(`${type}:${String(item.type ?? "")} ${text}`);
    }
    if (typeof ev.event === "string") {
      const step = (ev.step_update ?? {}) as Record<string, unknown>;
      const text = typeof step.text_delta === "string" ? step.text_delta : "";
      return cut(`${ev.event} ${text}`);
    }
    if (type !== "") return cut(`${type} ${typeof ev.text === "string" ? ev.text : ""}`);
  } catch {
    // not JSON: fall through to the raw line
  }
  return cut(line);
}

// The one Bash command the external-runner agent runs to follow a job; the
// tool.check hook allows this exact string for the agent that launched the job.
const watchCommand = (root: string, dir: string) =>
  `bash ${q(`${root}/hooks/watch-worker.sh`)} ${q(dir)}`;

// The plugin files whose change on disk this session would not see until
// /reload-plugins: the agent definition loads once, like this module.
const LOADED_FILES = ["agents/external-runner.md", "hooks/register.tsx", "hooks/watch-worker.sh"];
let loaded: Map<string, string | null> | null = null;

async function snapshot($: EngineInterface): Promise<Map<string, string | null>> {
  const files = new Map<string, string | null>();
  for (const f of LOADED_FILES) files.set(f, await readText($, `${$.plugin.root}/${f}`));
  return files;
}

// A sentence for the tool result when the plugin changed since this session
// loaded it, else "".
async function staleWarning($: EngineInterface): Promise<string> {
  if (loaded === null) return "";
  const now = await snapshot($);
  const changed = LOADED_FILES.filter((f) => now.get(f) !== loaded?.get(f));
  if (changed.length === 0) return "";
  return (
    ` WARNING: ${PLUGIN} changed on disk since this session loaded it (${changed.join(", ")}); ` +
    "tell the user to run /reload-plugins so the external-runner agent and this tool match."
  );
}

// Module-local: timers die with a reload, so session.start re-arms them.
const timers = new Map<string, { cancel: () => void }>();

async function readText($: EngineInterface, path: string): Promise<string | null> {
  try {
    return await $.fs.read(path);
  } catch {
    return null;
  }
}

async function patchJob($: EngineInterface, id: string, patch: Partial<WorkerJob>): Promise<void> {
  await update($, jobs, (list) => list.map((j) => (j.id === id ? { ...j, ...patch } : j)));
}

async function addJob($: EngineInterface, job: WorkerJob): Promise<void> {
  await update($, jobs, (list) => [...list, job].slice(-50));
}

async function streamSize($: EngineInterface, path: string): Promise<number | null> {
  try {
    const st = await $.fs.stat(path);
    return st.kind === "file" ? st.size : null;
  } catch {
    return null;
  }
}

// The last complete line of the stream's last TAIL_BYTES: the band's summary.
async function tailLine($: EngineInterface, path: string, size: number): Promise<string> {
  const offset = Math.max(0, size - TAIL_BYTES);
  const text = await $.fs.read(path, { offset, length: size - offset }).catch(() => "");
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  return (lines.at(-1) ?? "").slice(0, 200);
}

// Whether someone looks at the job now: its runner's transcript is on screen,
// or the /workers pane is open on it.
async function looking($: EngineInterface, job: WorkerJob): Promise<boolean> {
  if (job.agentId !== null && viewed === job.agentId) return true;
  const shown = await read($, jobs);
  if ((selected ?? shown.at(-1)?.id) !== job.id) return false;
  const panes = await $.ui.panes().catch(() => []);
  return panes.some((p) => p.id === PANE && p.isPlaced);
}

// One tick at a time per job.
const feeding = new Set<string>();

// Parses what the job's stream added since its feed's offset (one bounded
// read), and when the runner's transcript is on screen sends the new items
// there as one notice the model never reads. A first look at a long stream
// starts CATCHUP_BYTES from its end.
async function feedTick($: EngineInterface, job: WorkerJob): Promise<void> {
  if (feeding.has(job.id)) return;
  feeding.add(job.id);
  try {
    const path = `${job.dir}/stream.jsonl`;
    const size = await streamSize($, path);
    if (size === null) return;
    let feed = (await read($, feeds))[job.id] ?? emptyFeed(Math.max(0, size - CATCHUP_BYTES));
    if (feed.offset > size) feed = emptyFeed(0);
    if (feed.offset < size) {
      const length = Math.min(READ_MAX, size - feed.offset);
      const got = await $.fs.read(path, { as: "bytes", offset: feed.offset, length });
      const bytes = (Uint8Array as unknown as { fromBase64: (s: string) => Uint8Array }).fromBase64(
        got.base64
      );
      const chunk = splitChunk(bytes, feed.offset, feed.aligned);
      feed = parseLines(
        { ...feed, offset: chunk.offset, aligned: chunk.aligned },
        job.engine,
        chunk.lines,
        await $.clock.now()
      );
    }
    if (job.agentId !== null && viewed === job.agentId) {
      const notice = noticeText(`${job.engine} job ${job.id}`, feed, await $.clock.now());
      if (notice !== null) {
        feed = { ...feed, shown: notice.shown };
        await $.session
          .append({
            agentId: job.agentId,
            message: {
              type: "system",
              name: "logic-fm.worker",
              content: [{ type: "text", text: notice.text }],
            },
          })
          .catch(() => undefined);
      }
    }
    const kept = new Set((await read($, jobs)).slice(-FEEDS_KEPT).map((j) => j.id));
    const before = (await read($, feeds))[job.id];
    if (before !== undefined && JSON.stringify(before) === JSON.stringify(feed)) return;
    await update($, feeds, (all) => {
      const next: Record<string, WorkerFeed> = {};
      for (const [id, f] of Object.entries(all)) if (kept.has(id)) next[id] = f;
      next[job.id] = feed;
      return next;
    });
  } catch {
    // Quiet: the next tick tries again.
  } finally {
    feeding.delete(job.id);
  }
}

function poll($: EngineInterface, id: string): void {
  if (timers.has(id)) return;
  const timer = $.clock.every(POLL_MS, () => {
    void (async () => {
      const job = (await read($, jobs)).find((j) => j.id === id);
      if (job === undefined || job.status !== "running") {
        timer.cancel();
        timers.delete(id);
        return;
      }
      // A stat each tick; the stream's end is read only when it grew.
      const path = `${job.dir}/stream.jsonl`;
      const size = (await streamSize($, path)) ?? 0;
      const grown =
        size === job.bytes ? {} : { bytes: size, lastLine: await tailLine($, path, size) };
      const exitText = await readText($, `${job.dir}/exit`);
      const now = await $.clock.now();
      const exitCode = exitText === null ? null : Number(exitText.trim());
      if (await looking($, job)) await feedTick($, job);

      if (exitCode === null) {
        // A job from a process that died (a resumed session) never writes exit.
        // Past its timeout plus a minute with no exit file, call it stale.
        const staleAfterMs = (job.timeoutSec + 60) * 1000;
        if (now - job.startedAt > staleAfterMs) {
          await patchJob($, id, {
            ...grown,
            status: "failed",
            error: "stale: no exit file past the timeout",
            endedAt: now,
          });
          timer.cancel();
          timers.delete(id);
          return;
        }
        if (size !== job.bytes) await patchJob($, id, grown);
        return;
      }

      const failed = !Number.isFinite(exitCode) || exitCode !== 0;
      await patchJob($, id, {
        ...grown,
        exitCode: Number.isFinite(exitCode) ? exitCode : null,
        status: failed ? "failed" : "done",
        error: failed ? `exit ${exitText?.trim() ?? "?"}` : null,
        endedAt: now,
      });
      timer.cancel();
      timers.delete(id);
      // One wake per job: the native task notification names the background
      // task's output file, which ends with run-worker.sh's cat of last.txt.
      $.ui.toast(
        `${job.engine} job ${id} ${failed ? "failed" : "finished"} (exit ${exitText?.trim() ?? "?"})`
      );
    })();
  });
  timers.set(id, timer);
}

// ---------- omsg mail (pure helpers in mail.ts) ----------

const mailBand = atom(
  { plugin: "logic-fm", key: "mail" } as const,
  {
    owner: 0,
  } as MailBand
);

// What session.start learned, kept per session in the plugin's store (shared
// by every session on the machine) so a reload finds it again.
type MailSession = MailPaths & { ruled: boolean };
const mailKey = (sessionId: string) => `mail.${sessionId}`;

// Module-local: a reload drops them, and session.start arms the timer again.
let mailTimer: { cancel: () => void } | null = null;
let lastNotify: number | null = null;
let lastOwnerNotify: number | null | undefined;

// Runs the plugin's omsg through bash (an extensionless script opens a dialog
// on Windows when run bare). Resolves its output, or null when it cannot run.
async function omsg(
  $: EngineInterface,
  args: readonly string[]
): Promise<{ exitCode: number; stdout: string; stderr: string } | null> {
  try {
    return await $.process.run([await bashExe($), `${$.plugin.root}/bin/omsg`, ...args]);
  } catch {
    return null;
  }
}

async function mtime($: EngineInterface, path: string): Promise<number | null> {
  if (path === "") return null;
  try {
    return (await $.fs.stat(path)).mtimeMs;
  } catch {
    return null;
  }
}

async function mailSession($: EngineInterface): Promise<MailSession | null> {
  const got = (await $.store.get(mailKey(await $.session.id()))) as MailSession | undefined;
  return got !== undefined && typeof got.name === "string" ? got : null;
}

// Hands text to this session as a prompt from the plugin: a turn of its own
// when the session is idle, queued behind the running turn otherwise, so one
// path serves both. (session.send to the session's own id is refused: the
// engine finds no live session by that id.) Mail is already marked read, so
// a dropped or refused prompt leaves a note for the next turn instead.
async function tell($: EngineInterface, text: string): Promise<void> {
  const entered = await $.prompt.submit({ text }).catch(() => null);
  if (entered === null || entered.drop !== undefined) {
    await $.session.append({ message: { type: "user", content: [{ type: "text", text }] } });
  }
}

async function refreshOwner($: EngineInterface): Promise<void> {
  const ran = await omsg($, ["--as", "owner", "count"]);
  const owner = ran === null || ran.exitCode !== 0 ? 0 : parseCount(ran.stdout);
  await update($, mailBand, () => ({ owner }));
}

// One look: the stats alone unless notify is newer than seen (mail for this
// session) or the owner's notify moved (the band's count).
async function checkMail($: EngineInterface): Promise<void> {
  const me = await mailSession($);
  if (me === null) return;
  const notify = await mtime($, me.notify);
  const seen = await mtime($, me.seen);
  if (notify !== null && notify > (seen ?? -Infinity) && notify !== lastNotify) {
    lastNotify = notify;
    const ran = await omsg($, ["--as", me.name, "read", "--json", "--max", String(MAIL_MAX)]);
    const records = ran === null || ran.exitCode !== 0 ? [] : parseRecords(ran.stdout);
    if (records.length > 0) {
      let more = 0;
      if (records.length >= MAIL_MAX) {
        const left = await omsg($, ["--as", me.name, "count"]);
        more = left === null ? 0 : parseCount(left.stdout);
      }
      await tell($, deliveredText(records, more));
    }
  }
  const owner = await mtime($, me.ownerNotify);
  if (owner !== lastOwnerNotify) {
    lastOwnerNotify = owner;
    await refreshOwner($);
  }
}

// A tick that starts while the last one is still running (a slow omsg
// subprocess) returns at once; the flag clears in finally so an error cannot
// leave it set.
let checking = false;
async function safeCheck($: EngineInterface): Promise<void> {
  if (checking) return;
  checking = true;
  try {
    await checkMail($);
  } catch {
    // Quiet: the next tick looks again.
  } finally {
    checking = false;
  }
}

// Registers this session with omsg, tells it the mail rule once, and starts
// looking for mail. Quiet when omsg is missing or fails.
async function mailStart($: EngineInterface): Promise<void> {
  const sessionId = await $.session.id();
  const ran = await omsg($, [
    "hook",
    "start",
    "--host",
    "claude",
    "--sid",
    sessionId,
    "--cwd",
    await $.session.root(),
  ]);
  const paths = ran === null || ran.exitCode !== 0 ? null : parseHookStart(ran.stdout);
  if (paths === null) return;
  const before = await mailSession($);
  const me: MailSession = { ...paths, ruled: before?.ruled === true };
  if (!me.ruled) {
    await $.session.append({
      message: { type: "user", content: [{ type: "text", text: MAIL_RULE }] },
    });
    me.ruled = true;
  }
  await $.store.set(mailKey(sessionId), me);
  if (mailTimer === null) mailTimer = $.clock.every(MAIL_POLL_MS, () => void safeCheck($));
  await safeCheck($);
}

// The band line for the owner's unread mail, or null at zero.
async function mailLine($: EngineInterface): Promise<string | null> {
  const { owner } = await read($, mailBand);
  return owner > 0 ? `Mail: ${owner} for you (/mail)` : null;
}

// Each running codex or agy job gets its own omsg name; fake jobs get none.
const workerMailName = (engine: WorkerEngine, id: string) =>
  engine === "fake" ? "" : `${engine}-${id}`;

// ---------- finished agents still listed (rules in sweep.ts) ----------

// When each subagent was last active, by id: one of its turns started or
// ended, or the person opened or left its transcript. An agent met with no
// time here gets the time it was met. Module-local: a reload starts over, so
// session.start meets the listed agents again.
const lastActive = new Map<string, number>();
// The agent whose transcript the person has on screen, as the band last heard.
let viewed: string | undefined;
let sweepTimer: { cancel: () => void } | null = null;
let sweeping = false;

async function active($: EngineInterface, agentId: string | undefined): Promise<void> {
  if (agentId !== undefined) lastActive.set(agentId, await $.clock.now());
}

// The band is drawn again when the person opens an agent's transcript or goes
// back to the main one: both ends of a visit count as that agent being active.
async function watching($: EngineInterface, agentId: string | undefined): Promise<void> {
  if (agentId === viewed) return;
  const left = viewed;
  viewed = agentId;
  await active($, left);
  await active($, agentId);
}

// The session's agents. Each one met for the first time, and the one on
// screen, is active as of `now`; times of agents no longer listed are dropped.
async function listed($: EngineInterface, now: number): Promise<SweepAgent[]> {
  const agents = await $.agent.list();
  const ids = new Set(agents.map((a) => a.id));
  for (const id of ids) if (!lastActive.has(id) || id === viewed) lastActive.set(id, now);
  for (const id of [...lastActive.keys()]) if (!ids.has(id)) lastActive.delete(id);
  return agents;
}

// Stops each finished agent the rules name with the TaskStop tool, one at a
// time, and lists the agents again before the next: a stop can wake or end
// another agent. An external-runner is kept while a worker job runs, since its
// job outlives a turn of its own.
async function sweep($: EngineInterface): Promise<void> {
  const working = (await read($, jobs)).some((j) => j.status === "running");
  const keep = (a: SweepAgent) => working && a.type === RUNNER;
  const tried = new Set<string>();
  const stopped: SweepAgent[] = [];
  for (;;) {
    const now = await $.clock.now();
    const agent = sweepable(await listed($, now), lastActive, now, keep).find(
      (a) => !tried.has(a.id)
    );
    if (agent === undefined) break;
    tried.add(agent.id);
    const ran = await $.tool.call({ tool: "TaskStop", task_id: agent.id }).catch(() => null);
    if (ran !== null && ran.deny === undefined && ran.isError !== true) stopped.push(agent);
  }
  if (stopped.length === 0) return;
  // The person gets a toast now and a notice kept in the detailed transcript.
  // The model reads its note at its next turn; no turn starts for it.
  const notice = sweptNotice(stopped);
  $.ui.toast(notice, { timeoutMs: 15_000 });
  await $.session
    .append({ message: { type: "system", content: [{ type: "text", text: notice }] } })
    .catch(() => undefined);
  await $.session
    .append({ message: { type: "user", content: [{ type: "text", text: sweptNote(stopped) }] } })
    .catch(() => undefined);
}

// One sweep at a time, and a failed one is quiet: the next looks again.
async function safeSweep($: EngineInterface): Promise<void> {
  if (sweeping) return;
  sweeping = true;
  try {
    await sweep($);
  } catch {
    // Quiet.
  } finally {
    sweeping = false;
  }
}

// ---------- /sweep (report rules in worker-sweep.ts) ----------

const sweepKey = (sessionId: string) => `sweep.last.${sessionId}`;

// Lists logic-wt lanes as name, state, last commit time and path.
const LANES =
  'wt="$1"; "$wt" list 2>/dev/null | while IFS="$(printf \'\\t\')" read -r name branch state ahead path; do ' +
  'printf "%s\\t%s\\t%s\\t%s\\n" "$name" "$state" "$(git -C "$path" log -1 --format=%ct 2>/dev/null || echo 0)" "$path"; done';

async function run($: EngineInterface, args: string[], cwd: string): Promise<string> {
  try {
    const script = 'cd "$1" || exit 1; shift; "$BASH" "$@"';
    const ran = await $.process.run([await bashExe($), "-c", script, "_", cwd, ...args], {
      timeoutMs: 60_000,
    });
    return ran.exitCode === 0 ? ran.stdout : "";
  } catch {
    return "";
  }
}

// The /sweep report: worker jobs, the ledger head and disk line when the
// session's repo has a coordinator, and idle lanes.
async function sweepNow($: EngineInterface): Promise<string> {
  const now = await $.clock.now();
  const sid = await $.session.id();
  const since = ((await $.store.get(sweepKey(sid))) as number | undefined) ?? 0;
  const root = await $.session.root();
  const list = await read($, jobs);
  const outputAt: Record<string, number | null> = {};
  const summary: Record<string, string> = {};
  for (const j of list) {
    if (j.status === "running") outputAt[j.id] = await mtime($, `${j.dir}/stream.jsonl`);
    else if ((j.endedAt ?? 0) > since) {
      const last = (await readText($, `${j.dir}/last.txt`)) ?? "";
      summary[j.id] = (last.split("\n").find((l) => l.trim() !== "") ?? "").trim().slice(0, 100);
    }
  }
  const parts = [jobLines(list, { outputAt, summary }, now, since)];
  if ((await mtime($, `${root}/.agents/coordinator.md`)) !== null) {
    const ledger = `${$.plugin.root}/skills/coordinator/scripts/ledger`;
    parts.push(ledgerLines(await run($, [ledger, "status"], root)));
  }
  parts.push(
    idleLanes(await run($, ["-c", LANES, "_", `${$.plugin.root}/bin/logic-wt`], root), now / 1000)
  );
  await $.store.set(sweepKey(sid), now);
  return sweepReport(parts);
}

export const register: Register = (on) => {
  on("session.start", async ($, e, next) => {
    const started = await next(e);
    bashFound = null;
    loaded = await snapshot($);
    await $.tool.register({
      name: TOOL_NAME,
      description:
        `Do not call this from the main conversation: dispatch the ${RUNNER} agent instead, ` +
        "which calls it, follows the job as a visible subagent and replies with the final " +
        "message. Starts an external coding worker (codex exec, agy -p, or the harmless fake " +
        "engine) on a self-contained task, in the background, and returns a job id, output " +
        "directory and a Watch command that follows the job until it ends. Workers always run " +
        "unsandboxed with no approval prompts (through logic-codex / logic-agy); there is no " +
        "sandbox setting, so put limits such as review only or do not edit in the task text.",
      inputSchema: {
        type: "object",
        properties: {
          task: { type: "string", description: "The full, self-contained task for the worker." },
          engine: {
            type: "string",
            enum: ["codex", "agy", "fake"],
            description: "Which worker runs the task. fake is a harmless stand-in for testing.",
          },
          cwd: {
            type: "string",
            description:
              "Absolute directory the worker runs in (for example a git worktree). Defaults to the session's project root.",
          },
          model: { type: "string", description: "Optional model override for the engine." },
          effort: {
            type: "string",
            description: "Optional reasoning effort (codex model_reasoning_effort, agy --effort).",
          },
          timeoutSec: {
            type: "number",
            description: `Optional wall-clock limit in seconds (default ${DEFAULT_TIMEOUT_SEC}, at most ${MAX_TIMEOUT_SEC}).`,
          },
          resume: {
            type: "string",
            description:
              "codex only: continue an earlier codex session instead of starting a new one, with task as " +
              "the next prompt. Pass its thread id, or the 8-character id of an earlier external_worker " +
              "job (which also supplies its cwd when cwd is not given).",
          },
        },
        required: ["task", "engine"],
      },
      isDeferred: false,
    });
    await $.command.register({
      name: "workers",
      description: "Show external worker jobs and the newest one's live feed",
      argumentHint: "[job id]",
    });
    for (const job of await read($, jobs)) if (job.status === "running") poll($, job.id);
    await $.command.register({
      name: "mail",
      description: "Read the owner's omsg mail, or reply and send as the owner",
      argumentHint: "[reply <id> <text> | send <to> <text>]",
    });
    await $.command.register({
      name: "sweep",
      description:
        "Report finished and stale worker jobs, the ledger head and disk, and idle lanes; hand it to the session",
      argumentHint: "[quiet]",
    });
    // omsg starts Bun; the first prompt does not wait on it.
    void mailStart($).catch(() => undefined);
    // Never cancelled: a /clear ends the session with no start after it, and
    // the agents it left listed still want sweeping. Agents already listed (a
    // reload, a resumed session) are met now, so the first sweep can stop them.
    if (sweepTimer === null) sweepTimer = $.clock.every(SWEEP_EVERY_MS, () => void safeSweep($));
    void (async () => listed($, await $.clock.now()))().catch(() => undefined);
    return started;
  });

  // A turn of a subagent's starting or ending is that agent being active.
  on("turn.start", async ($, e, next) => {
    await active($, e.agentId).catch(() => undefined);
    return next(e);
  });
  on("turn.complete", async ($, e, next) => {
    await active($, e.agentId).catch(() => undefined);
    return next(e);
  });

  on("command.run", { command: "workers" }, async ($, e) => {
    const list = await read($, jobs);
    const arg = e.args.trim();
    if (arg !== "" && !list.some((j) => j.id === arg)) {
      return { text: `No worker job ${arg}. Jobs: ${list.map((j) => j.id).join(", ") || "none"}.` };
    }
    selected = arg === "" ? (list.at(-1)?.id ?? null) : arg;
    await $.ui.open({ id: PANE, title: "Workers" });
    return { text: "Workers pane opened." };
  });

  // The coordinator's periodic watch and the person's on-demand check: one report,
  // also handed to the session as a prompt unless the argument is "quiet".
  on("command.run", { command: "sweep" }, async ($, e) => {
    const report = await sweepNow($);
    void safeSweep($);
    if (e.args.trim() !== "quiet") await tell($, sweepPrompt(report));
    return { text: report };
  });

  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    await watching($, e.props.view?.agentId).catch(() => undefined);
    const running = (await read($, jobs)).filter((j) => j.status === "running");
    const mail = await mailLine($);
    if (e.props.hasSurvey || (running.length === 0 && mail === null)) return next(e);
    const now = await $.clock.now();
    const { Box, Text } = $.ui.resolve(e);
    return (
      <Box flexDirection="column">
        {mail !== null && <Text dimColor>{mail}</Text>}
        {running.map((j) => (
          <Text key={j.id} dimColor>
            {j.engine} {j.id} {mmss(now - j.startedAt)} {summarize(j.lastLine)}
          </Text>
        ))}
      </Box>
    );
  });

  on("ui.render", { component: "Pane", requestId: "workers" }, async ($, e) => {
    const list = await read($, jobs);
    const { Box, Text } = $.ui.resolve(e);
    const job = list.find((j) => j.id === selected) ?? list.at(-1);
    if (job === undefined) {
      return (
        <Box flexDirection="column">
          <Text dimColor>No worker jobs yet.</Text>
        </Box>
      );
    }
    // A running job's feed moves with the poll; a finished one's is caught up here.
    const feed = (await read($, feeds))[job.id];
    if (job.status !== "running") void feedTick($, job);
    const room = Math.max(1, Math.min(TAIL_LINES, (e.viewport?.rows ?? 24) - 6));
    const tail = (feed?.items ?? []).slice(-room);
    const now = await $.clock.now();
    const code = job.status === "running" ? "" : ` (exit ${job.exitCode ?? "?"})`;
    return (
      <Box flexDirection="column">
        <Text>
          {job.engine} {job.id} {job.status}
          {code} {mmss((job.endedAt ?? now) - job.startedAt)}
        </Text>
        <Text dimColor>{job.task}</Text>
        {list.length > 1 && (
          <Text dimColor>jobs: {list.map((j) => j.id).join(" ")} (/workers &lt;id&gt;)</Text>
        )}
        {feed !== undefined && <Text>{statusLine(feed, job.endedAt ?? now)}</Text>}
        {tail.length === 0 && <Text dimColor>No output yet.</Text>}
        {tail.map((item, i) => (
          <Text key={`${feed?.seq ?? 0}-${i}`} dimColor={item.kind !== "say"}>
            {itemLine(item)}
          </Text>
        ))}
      </Box>
    );
  });

  // A worker feed notice in the runner's transcript: every line, not just the first.
  on("ui.render", { plugin: "logic-fm", component: "worker" }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e);
    const [head = "", ...rest] = e.props.text.split("\n");
    return (
      <Box flexDirection="column">
        <Text dimColor>{head}</Text>
        {rest.map((l, i) => (
          <Text key={String(i)} dimColor={!l.startsWith("  said: ")}>
            {l}
          </Text>
        ))}
      </Box>
    );
  });

  // Show a short task on the call's transcript row, not the whole prompt.
  on("ui.render", { component: "ToolUse" }, (_$, e, next) => {
    const input = (e.props.input ?? {}) as WorkerInput;
    if (e.props.tool !== TOOL) return next(e);
    if (typeof input.task !== "string" || input.task.length <= TASK_PREVIEW) return next(e);
    const task = `${input.task.replace(/\s+/g, " ").slice(0, TASK_PREVIEW)}... (${input.task.length} chars)`;
    return next({ ...e, props: { ...e.props, input: { ...input, task } } });
  });

  // A runner's Bash exceptions apply only to its own Watch and Mail address.
  // Other callers keep the existing launch guards and single-omsg permission.
  on("tool.check", { tool: "Bash" }, async ($, e, next) => {
    const command = (e.input as { command?: unknown } | undefined)?.command;
    if (typeof command !== "string") return next(e);
    if (e.agentId !== undefined) {
      const sessionId = await $.session.id();
      const own = (await read($, jobs)).filter(
        (job) => job.sessionId === sessionId && job.agentId === e.agentId
      );
      if (own.some((job) => watchCommand($.plugin.root, job.dir) === command)) {
        return { decision: "allow", reason: "external_worker Watch command" };
      }
      const recipient = runnerMailRecipient(command);
      if (
        recipient !== null &&
        own.some((job) => workerMailName(job.engine, job.id) === recipient)
      ) {
        return { decision: "allow", reason: "external_worker Mail command" };
      }
      if (
        own.length > 0 ||
        (await $.agent.list().catch(() => [])).some((a) => a.id === e.agentId && a.type === RUNNER)
      ) {
        return {
          decision: "deny",
          reason:
            "Use the Watch command exactly as printed or a literal omsg send to your job's Mail name.",
        };
      }
    }
    // codex and agy start only through logic-codex / logic-agy (always
    // unsandboxed, logged); a raw launch is denied, whoever asks.
    const raw = rawLaunch(command);
    if (raw !== null) return { decision: "deny", reason: launchDenial(raw) };
    // Browsers never run headed: a visible window on the owner's desktop is forbidden.
    if (headedLaunch(command)) return { decision: "deny", reason: headedDenial };
    // The engine holds these for a person even in bypass mode, where an
    // unattended agent then waits for hours: refuse at once, with the form that passes.
    const stall = removalStall(command);
    if (stall !== null) return { decision: "deny", reason: removalDenial(stall) };
    const open = looksUnclosed(command) ? await leftOpen($, command) : null;
    if (open !== null) return { decision: "deny", reason: unclosedDenial(open) };
    const decided = await next(e);
    return decided.decision === "ask" && isSingleOmsg(command)
      ? { ...decided, decision: "allow", reason: "a single omsg call" }
      : decided;
  });

  on("tool.call", { tool: "mcp__logic-fm__external_worker" }, async ($, e, next) => {
    // The main loop's own call runs a job nobody can watch; send it to the agent.
    if (e.agentId === undefined && next.origin.plugin === "engine") {
      return {
        deny:
          `Do not call external_worker from the main conversation. Dispatch the ${RUNNER} ` +
          "agent with engine, task and cwd (and model, effort or timeoutSec if needed); it " +
          "starts the job, shows its progress, and replies with the final message.",
      };
    }
    const input = e as unknown as WorkerInput;
    const task = typeof input.task === "string" ? input.task : "";
    const engine = input.engine as WorkerEngine;
    if (task.trim() === "") return { deny: "external_worker needs a non-empty task." };
    if (!ENGINES.includes(engine)) {
      return { deny: `external_worker engine must be one of ${ENGINES.join(", ")}.` };
    }
    // "none" is what every worker gets anyway; any other value is refused.
    if (input.sandbox !== undefined && optional(input.sandbox) !== "none")
      return { deny: NO_SANDBOX };
    const model = optional(input.model);
    const effort = optional(input.effort);
    let cwd = optional(input.cwd);
    let resume = optional(input.resume);
    if (resume !== "") {
      if (engine !== "codex")
        return { deny: "external_worker resume works with engine codex only." };
      if (JOB_ID.test(resume)) {
        // An earlier job, from any session: its thread id is in the first
        // stream line, its cwd on the second line of params.
        const found = await $.process.run([
          await bashExe($),
          "-c",
          'for d in "$1"/*/"$2"; do [ -f "$d/params" ] || continue; sed -n 2p "$d/params"; ' +
            'grep -m1 -o \'"thread_id":"[^"]*"\' "$d/stream.jsonl" | cut -d\'"\' -f4; exit 0; done; exit 1',
          "_",
          ROOT,
          resume,
        ]);
        const [jobCwd = "", thread = ""] = found.stdout.split("\n").map((l) => l.trim());
        if (found.exitCode !== 0 || !THREAD_ID.test(thread)) {
          return { deny: `external_worker found no codex thread for job ${resume} under ${ROOT}.` };
        }
        resume = thread;
        cwd ||= jobCwd;
      } else if (!THREAD_ID.test(resume)) {
        return {
          deny: "external_worker resume must be a codex thread id or an 8-character job id.",
        };
      }
    }
    cwd ||= await $.session.root();
    const timeoutSec =
      typeof input.timeoutSec === "number" && input.timeoutSec > 0
        ? Math.min(Math.floor(input.timeoutSec), MAX_TIMEOUT_SEC)
        : DEFAULT_TIMEOUT_SEC;
    if ([cwd, model, effort].some((v) => v.includes("\n"))) {
      return { deny: "external_worker cwd, model and effort must be single lines." };
    }

    const sessionId = await $.session.id();
    const id = crypto.randomUUID().slice(0, 8);
    let dir = `${ROOT}/${sessionId}/${id}`;
    const mailName = workerMailName(engine, id);
    const mailLine = mailName === "" ? "" : `\nMail: ${mailName}`;

    // Job dirs hold task text, which may carry secrets: create them 700.
    // bash prints the dir back as the path to use from here on. On Windows,
    // Git Bash maps /tmp to %TEMP% while $.fs maps it to C:\tmp, so the job
    // files and run-worker.sh would see two different directories; pwd -W
    // gives C:/Users/.../Temp/..., which both read. Elsewhere it is plain pwd.
    const made = await $.process.run([
      await bashExe($),
      "-c",
      'umask 077 && mkdir -p -- "$1" && cd -- "$1" && { pwd -W 2> /dev/null || pwd; }',
      "_",
      dir,
    ]);
    if (made.exitCode !== 0) {
      return {
        deny:
          `external_worker could not create ${dir}: ${made.stderr.trim()}. ` +
          "On Windows this needs Git Bash; set CLAUDE_CODE_GIT_BASH_PATH to its bash.exe if it is not found.",
      };
    }
    dir = made.stdout.trim() || dir;

    const startedAt = await $.clock.now();
    const job: WorkerJob = {
      id,
      sessionId,
      engine,
      cwd,
      task: task.slice(0, 200),
      dir,
      taskId: null,
      agentId: e.agentId ?? null,
      timeoutSec,
      bytes: 0,
      lastLine: "",
      status: "running",
      exitCode: null,
      error: null,
      startedAt,
      endedAt: null,
    };

    await $.fs.write(`${dir}/task.txt`, task);
    await $.fs.write(
      `${dir}/params`,
      [engine, cwd, String(timeoutSec), model, effort, resume, mailName].join("\n") + "\n"
    );

    // A missing cwd fails the job here, without spending a background task.
    let cwdOk = false;
    try {
      cwdOk = (await $.fs.stat(cwd)).kind === "dir";
    } catch {
      cwdOk = false;
    }
    if (!cwdOk) {
      const error = `cwd does not exist or is not a directory: ${cwd}`;
      await $.fs.write(`${dir}/stderr.log`, `run-worker: ${error}\n`);
      await $.fs.write(`${dir}/last.txt`, `(no final message; exit 2)\n${error}\n`);
      await $.fs.write(`${dir}/exit`, "2\n");
      await addJob($, { ...job, status: "failed", exitCode: 2, error, endedAt: startedAt });
      return { result: `external_worker job ${id} failed: ${error}. Output: ${dir}.` };
    }

    const ran = await $.tool.call({
      tool: "Bash",
      command: `bash ${q(`${$.plugin.root}/hooks/run-worker.sh`)} ${q(dir)}`,
      description: `${engine} worker job ${id}`,
      run_in_background: true,
      timeout: (timeoutSec + 60) * 1000,
    });
    if (ran.deny !== undefined || ran.isError) {
      const error =
        ran.deny !== undefined ? `Bash call denied: ${ran.deny}` : `Bash call failed: ${ran.text}`;
      await addJob($, { ...job, status: "failed", error, endedAt: startedAt });
      return ran.deny !== undefined
        ? { deny: ran.deny }
        : { result: `external_worker job ${id} ${error}` };
    }
    const result = ran.result as { backgroundTaskId?: string } | undefined;
    const taskId = result?.backgroundTaskId ?? null;
    await addJob($, { ...job, taskId });
    poll($, id);

    return {
      result:
        `Started ${engine} job ${id} as background task ${taskId ?? "(none)"} in ${cwd}. ` +
        "Relay the job id, Output dir and Mail name if present. Then use Bash in the foreground " +
        `with timeout: ${WATCH_TIMEOUT_MS} and run_in_background: false. ` +
        "Each Watch returns on job exit, " +
        "after a batch of worker messages or after up to 120 seconds of silence. Relay the latest messages, " +
        "command, elapsed time and stream age from each report before starting the next Watch. " +
        "If Bash backgrounds Watch, Read that Watch task's output file, including when its completion notice arrives. " +
        "Keep the turn open during recovery and recover its report before starting another Watch. " +
        "If the task ends without a readable report, rerun Watch. " +
        `Relay diagnostics before the final-message marker on DONE or STALE.${await staleWarning($)}\n` +
        `Output dir: ${dir}\n` +
        `Watch: ${watchCommand($.plugin.root, dir)}${mailLine}`,
    };
  }).catch(() => ({
    deny: "external_worker failed to start the job (hook error or timeout); see the debug log.",
  }));

  // ---------- omsg mail ----------

  on("command.run", { command: "mail" }, async ($, e) => {
    const args = mailArgs(e.args);
    if (typeof args === "string") return { text: args };
    const ran = await omsg($, args);
    if (ran === null) return { text: `omsg could not run; is the ${PLUGIN} plugin installed?` };
    await refreshOwner($).catch(() => undefined);
    const out = ran.stdout.trim();
    if (ran.exitCode !== 0)
      return { text: `omsg failed (exit ${ran.exitCode}): ${ran.stderr.trim() || out}` };
    return { text: out || (args[2] === "read" ? "No mail." : "Sent.") };
  });

  on("session.end", async ($, e, next) => {
    mailTimer?.cancel();
    mailTimer = null;
    await omsg($, ["hook", "end", "--host", "claude", "--sid", e.sessionId]);
    await $.store.delete(mailKey(e.sessionId)).catch(() => undefined);
    return next(e);
  });

  // A published questionnaire is mailed to the owner with its link.
  on("tool.call", { tool: "Artifact" }, async ($, e, next) => {
    const res = await next(e);
    const input = e as unknown as { action?: string; file_path?: unknown; asset?: boolean };
    const file = typeof input.file_path === "string" ? input.file_path : "";
    if (res.deny !== undefined || res.isError || input.asset === true) return res;
    if ((input.action ?? "publish") !== "publish" || !file.endsWith(".html")) return res;
    void (async () => {
      const me = await mailSession($);
      if (me === null) return;
      const title = questionnaireTitle(await $.fs.read(file));
      const url = ARTIFACT_URL.exec(res.text ?? JSON.stringify(res.result ?? ""))?.[0];
      if (title === null || url === undefined) return;
      await omsg($, ["--as", me.name, "send", "owner", `Answer: ${title} ${url}`]);
    })().catch(() => undefined);
    return res;
  });
};
