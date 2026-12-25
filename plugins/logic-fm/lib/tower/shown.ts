import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { call } from "./board";
import { post } from "./chirp";
import { page, threadsOf } from "./claims";
import { me, shares } from "./names";
import { all, type Run, type Status } from "./runs";
import { type Settings, stateDir } from "./settings";

/** What an agent's thread shows of it: the post with what it was told, and how it stood when its page was last written. */
interface Shown {
  prompt: number;
  started: number;
  status?: Status;
}

const file = (s: Settings, id: string) => join(stateDir(s), "runs", `${id}.shown`);

function shown(s: Settings, id: string): Shown | undefined {
  try {
    return JSON.parse(readFileSync(file(s, id), "utf8"));
  } catch {
    return undefined;
  }
}

/** Posts what an agent is told in its thread, for its owner. Agents and Towers aren't given it when they read the thread. */
export async function showPrompt(s: Settings, r: Run, text: string) {
  const { seq } = await post(r.thread, `${[r.cli, ...r.options].join(" ")}\n\n${text}`, "dispatch", undefined, s.logins.tower, { prompt: true });
  writeFileSync(file(s, r.id), JSON.stringify({ prompt: seq, started: r.started } satisfies Shown));
}

function option(r: Run, name: string): string | undefined {
  const i = r.options.findIndex((o) => o === name || o.startsWith(`${name}=`));
  return r.options[i]?.startsWith(`${name}=`) ? r.options[i].slice(name.length + 1) : r.options[i + 1 || r.options.length];
}

/** Has the pages of agents' threads say which agent is on them and how it stands. Only what has changed is written. */
export async function showAgents(s: Settings) {
  const runs = all(s);
  const ticketed = new Set(runs.filter((r) => r.kind === "task").flatMap((r) => threadsOf(s, r)));
  for (const r of runs) {
    const was = shown(s, r.id);
    if (!was || was.started !== r.started || was.status === r.status) continue;
    const agent = {
      cli: r.cli,
      model: option(r, "--model"),
      effort: option(r, "--effort"),
      ...(shares(s) && { tower: me(s) }),
      worktree: basename(r.path),
      branch: r.branch,
      status: r.status,
      started: r.started,
      ended: r.ended,
      prompt: was.prompt,
    };
    // A landing can be in a ticket's thread, which goes on showing the agent that did the ticket.
    const threads = threadsOf(s, r).filter((t) => r.kind === "task" || !ticketed.has(t));
    for (const thread of threads) await call(s.logins.tower, "PUT", `/api/topics/${thread}`, { meta: { ...(await page(s, thread)), agent } });
    writeFileSync(file(s, r.id), JSON.stringify({ ...was, status: r.status } satisfies Shown));
  }
}
