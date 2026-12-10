// The external-runner's Watch command (plugins/logic-fm/hooks/watch-worker.sh):
// it returns soon after the worker says something, with everything said in
// the batch window, and only at its cap when the worker is silent.
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  statSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASH =
  process.platform === "win32"
    ? join(process.env.ProgramFiles ?? "C:/Program Files", "Git/bin/bash.exe")
    : (Bun.which("bash") ?? "bash");
const SCRIPT = join(import.meta.dir, "../plugins/logic-fm/hooks/watch-worker.sh");
const PROBES = join(import.meta.dir, "fixtures/watch-probes").replaceAll("\\", "/");
const EPOCH = 1_800_000_000;
const json = (v: unknown) => JSON.stringify(v);
const step = (s: Record<string, unknown>) => json({ event: "step_update", step_update: s });
const agySaid = (text: string) =>
  step({ step_index: 4, state: "ACTIVE", step_type: "agent_response", text_delta: text });

const said = (text: string) =>
  json({ type: "item.completed", item: { type: "agent_message", text } });
const ran = (command: string, exit: number | null, started = false) =>
  json({
    type: started ? "item.started" : "item.completed",
    item: { type: "command_execution", command: `/bin/bash -lc '${command}'`, exit_code: exit },
  });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "watch-worker-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function job(engine: string, lines: string[], cwd = dir) {
  writeFileSync(join(dir, "params"), `${engine}\n${cwd}\n1800\n`);
  writeFileSync(join(dir, "stream.jsonl"), lines.map((l) => `${l}\n`).join(""));
}

const add = (...lines: string[]) =>
  appendFileSync(join(dir, "stream.jsonl"), lines.map((l) => `${l}\n`).join(""));

function watch(env: {
  batch: number;
  max: number;
  skipMaxArg?: boolean;
  path?: string;
  virtualPolls?: boolean;
  traceScan?: boolean;
  epoch?: number;
}) {
  const args = env.skipMaxArg ? [] : [String(env.max)];
  const p = Bun.spawnSync(
    [BASH, "-c", '. "$WATCH_PROBES/setup.sh"; . "$0" "$@"', SCRIPT, dir, ...args],
    {
      env: {
        ...process.env,
        WATCH_PROBES: PROBES,
        WATCH_TEST_PATH: env.path ?? "",
        WATCH_TEST_POLLS: env.virtualPolls ? "1" : "",
        WATCH_TEST_SCAN: env.traceScan ? "1" : "",
        WATCH_TEST_EPOCH: env.epoch?.toString() ?? "",
        WATCH_BATCH: String(env.batch),
        WATCH_MAX: String(env.max),
      },
      stdout: "pipe",
      stderr: "pipe",
    }
  );
  expect(p.stderr.toString()).toBe("");
  expect(p.exitCode).toBe(0);
  return { out: p.stdout.toString() };
}

const status = (out: string) => out.trim().split("\n").at(-1)?.split(":")[0];
const polls = () => readFileSync(join(dir, "polls"), "utf8").trimEnd().split("\n");

test("messages in the batch window come back in one UPDATE, with the current command", () => {
  job("codex", [said("  First finding.  "), ran("cargo test", null, true)]);
  writeFileSync(join(dir, "next-event"), said("Second finding,\nover two lines.") + "\n");
  const { out } = watch({ batch: 2, max: 60, virtualPolls: true });
  expect(status(out)).toBe("UPDATE");
  expect(out).toContain("worker said:\n  First finding.\n  Second finding,\n  over two lines.\n");
  expect(out).toContain("now running: cargo test");
  expect(polls()).toEqual(["poll", "poll"]);
});

test("a silent worker returns only at the cap, without tool chatter as messages", () => {
  job("codex", [ran("ls", null, true), ran("ls", 0)]);
  const { out } = watch({ batch: 30, max: 2, skipMaxArg: true, virtualPolls: true });
  expect(status(out)).toBe("RUNNING");
  expect(out).not.toContain("worker said:");
  expect(out).toContain("last command: ls (exit 0)");
  expect(out).toContain("1 commands, 0 edits since the last report");
  expect(polls()).toEqual(["poll", "poll"]);
});

test("a large unread stream yields at its deadline and resumes from its cursor", () => {
  job("codex", [said("Already reported")]);
  watch({ batch: 0, max: 0 });
  const cursor = () => Number(readFileSync(join(dir, "watch.seen"), "utf8"));
  let before = cursor();
  const stream = join(dir, "stream.jsonl");
  const row = ran("inspect", 0) + "\n";
  appendFileSync(stream, row.repeat(150_000));
  writeFileSync(join(dir, "expire-after-page"), "");

  for (let cycle = 0; cycle < 2; cycle++) {
    const { out } = watch({ batch: 30, max: 2, virtualPolls: true, traceScan: true });
    expect(status(out)).toBe("RUNNING");
    const after = cursor();
    expect(after).toBeGreaterThan(before);
    expect(after).toBeLessThan(statSync(stream).size);
    const count = (after - before) / Buffer.byteLength(row);
    expect(out).toContain(`${count} new events, 0 new worker messages`);
    expect(out).toContain(`Scanned through byte ${after} of`);
    before = after;
  }
});

test("the call cap still applies when a message starts a longer batch", () => {
  job("codex", [said("still working")]);
  const { out } = watch({ batch: 30, max: 1, virtualPolls: true });
  expect(status(out)).toBe("UPDATE");
  expect(out).toContain("still working");
  expect(polls()).toEqual(["poll"]);
});

test("each call reports only what came after the previous one", () => {
  job("codex", [said("old news")]);
  expect(watch({ batch: 1, max: 5 }).out).toContain("old news");
  add(said("new news"));
  const { out } = watch({ batch: 1, max: 5 });
  expect(out).toContain("new news");
  expect(out).not.toContain("old news");
});

test("agy reply pieces print as one message; tool steps alone do not end the call", () => {
  job("agy", [
    step({ step_index: 2, state: "DONE", step_type: "agent_response", usage: {} }),
    step({
      step_index: 3,
      state: "DONE",
      step_type: "tool",
      tool_name: "run_command",
      tool_info: {
        parameters: { CommandLine: "git status" },
        output: "Command exited with code 0.",
      },
    }),
    agySaid("The plan "),
    agySaid("is written."),
  ]);
  const { out } = watch({ batch: 1, max: 30 });
  expect(status(out)).toBe("UPDATE");
  expect(out).toContain("worker said:\n  The plan is written.\n");
  expect(out).toContain("last command: git status (exit 0)");
});

test("an exit file ends the call at once with the final message", () => {
  job("codex", [said("all done")]);
  writeFileSync(join(dir, "exit"), "0\n");
  writeFileSync(join(dir, "last.txt"), "FINAL\n");
  const { out } = watch({ batch: 30, max: 60, virtualPolls: true });
  expect(out).toContain("all done");
  expect(out.endsWith("DONE exit 0\n--- final message ---\nFINAL\n")).toBe(true);
  expect(existsSync(join(dir, "polls"))).toBe(false);
});

test.each(["already finished", "finishes during the scan"])(
  "a large backlog yields DONE with recent evidence when the job %s",
  (when) => {
    job("codex", []);
    const row = ran("inspect", 0) + "\n";
    appendFileSync(join(dir, "stream.jsonl"), row.repeat(150_000));
    add(said("Final finding"));
    writeFileSync(join(dir, "last.txt"), "FINAL\n");
    writeFileSync(join(dir, when === "already finished" ? "exit" : "exit-after-page"), "0\n");
    const { out } = watch({ batch: 30, max: 30, traceScan: true, virtualPolls: true });
    // Either state needs one complete usage pass, including the final message.
    expect(readFileSync(join(dir, "usage.rows"), "utf8").trim().split("\n")).toEqual(["150001"]);
    // The activity preview can read one in-flight page and one terminal page.
    const skipped = out.match(/Terminal report skips (\d+) unread bytes/);
    expect(Number(skipped?.[1])).toBeGreaterThanOrEqual(
      statSync(join(dir, "stream.jsonl")).size - 2 * 65536 - 1
    );
    expect(out).toContain("150000 commands");
    expect(out).toContain("Repeated: `inspect` x150000\n");
    expect(out).toContain("Final finding");
    expect(out.endsWith("DONE exit 0\n--- final message ---\nFINAL\n")).toBe(true);
  },
  0 // The operation count is the bound, independent of host speed.
);

test("silent returns carry the previous Codex activity and the real age of the stream", () => {
  job("codex", [said("Starting checks"), ran("echo 'Ã©'\ngit diff", null, true)]);
  const start = new Date((EPOCH - 124) * 1000);
  const update = new Date((EPOCH - 17) * 1000);
  utimesSync(join(dir, "params"), start, start);
  utimesSync(join(dir, "stream.jsonl"), update, update);
  const first = watch({ batch: 0, max: 5, epoch: EPOCH });
  expect(first.out).toContain("Elapsed: 02:04 | Last stream update: 00:17 ago");
  expect(first.out).toContain("now running: echo 'Ã©' git diff");
  for (let cycle = 0; cycle < 2; cycle += 1) {
    const { out } = watch({ batch: 0, max: 0, epoch: EPOCH });
    expect(status(out)).toBe("RUNNING");
    expect(out).toContain("0 new events, 0 new worker messages");
    expect(out).toContain("latest worker messages:\n  Starting checks");
    expect(out).toContain("last observed command: echo 'Ã©' git diff (running)");
    expect(out).toContain("0 commands, 0 edits since the last report");
    expect(out).toContain("Last stream update: 00:17 ago");
  }
});

test("a partial UTF-8 line is held until its newline and consumed just once", () => {
  job("codex", [said("dÃ©jÃ  vu")]);
  const line = said("æ–° progress");
  appendFileSync(join(dir, "stream.jsonl"), line);
  const first = watch({ batch: 0, max: 0 });
  expect(first.out).toContain("dÃ©jÃ  vu");
  expect(first.out).not.toContain("æ–° progress");
  expect(Number(readFileSync(join(dir, "watch.seen"), "utf8"))).toBe(
    Buffer.byteLength(said("dÃ©jÃ  vu") + "\n")
  );
  appendFileSync(join(dir, "stream.jsonl"), "\n");
  const second = watch({ batch: 0, max: 0 });
  expect(second.out).toContain("worker said:\n  æ–° progress");
  expect(second.out).not.toContain("dÃ©jÃ  vu");
});

test("agy retains a command and combines message deltas across Watch cycles", () => {
  job("agy", [
    step({
      step_index: 3,
      state: "ACTIVE",
      step_type: "tool",
      tool_name: "run_command",
      tool_info: { parameters: { CommandLine: "git diff" } },
    }),
    agySaid("The change"),
  ]);
  expect(watch({ batch: 0, max: 0 }).out).toContain("now running: git diff");
  add(
    agySaid(" "),
    agySaid("is ready."),
    step({
      step_index: 3,
      state: "DONE",
      step_type: "tool",
      tool_name: "run_command",
      tool_info: { output: "Command exited with code 1." },
    })
  );
  const next = watch({ batch: 0, max: 0 });
  expect(next.out).toContain("worker said:\n  is ready.");
  expect(next.out).toContain("last command: git diff (exit 1)");
  const silent = watch({ batch: 0, max: 0 });
  expect(silent.out).toContain("latest worker messages:\n  The change is ready.");
  expect(silent.out).toContain("last observed command: git diff (exit 1)");
});

test.each(["missing", "empty"])(
  "reports elapsed without inventing a stream update for a %s stream",
  (kind) => {
    job("codex", []);
    utimesSync(join(dir, "params"), EPOCH, EPOCH);
    if (kind === "missing") rmSync(join(dir, "stream.jsonl"));
    const { out } = watch({ batch: 0, max: 0, epoch: EPOCH });
    expect(status(out)).toBe("RUNNING");
    expect(out).toContain("Elapsed: 00:00 | Last stream update: none yet");
    expect(out).toContain("0 new events, 0 new worker messages");
    expect(out).toContain("worker messages: none recorded");
    expect(out).toContain("last observed command: none recorded");
  }
);

function git(cwd: string, ...args: string[]) {
  const p = Bun.spawnSync(["git", "-C", cwd, "-c", "commit.gpgsign=false", ...args]);
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
  return p.stdout.toString().trim();
}

function dirtyWorktree() {
  const repo = join(dir, "repo");
  mkdirSync(repo);
  git(repo, "init");
  git(repo, "config", "user.name", "Watch Test");
  git(repo, "config", "user.email", "watch@example.test");
  writeFileSync(join(repo, "tracked.txt"), "base\n");
  git(repo, "add", "tracked.txt");
  git(repo, "commit", "-m", "base");
  const cwd = join(dir, "job worktree");
  git(repo, "worktree", "add", "--detach", cwd);
  git(cwd, "commit", "--allow-empty", "-m", "worktree");
  expect(git(cwd, "rev-parse", "HEAD")).not.toBe(git(repo, "rev-parse", "HEAD"));
  appendFileSync(join(cwd, "tracked.txt"), "modified\n");
  git(cwd, "add", "tracked.txt");
  appendFileSync(join(cwd, "tracked.txt"), "modified again\n");
  mkdirSync(join(cwd, "new files"));
  writeFileSync(join(cwd, "new files", "first.txt"), "new\n");
  writeFileSync(join(cwd, "new files", "second.txt"), "new\n");
  return { cwd, head: git(cwd, "rev-parse", "HEAD") };
}

test.each([
  "STALE after Watch",
  "DONE 124 after Watch",
  "DONE 124 on first Watch",
  "STALE after legacy Watch",
  "STALE dead runner on first Watch",
])("%s includes terminal diagnostics before the status", (scenario) => {
  const { cwd, head } = dirtyWorktree();
  const lines = [said("Preserve this context"), ran("git diff", null, true)];
  job("codex", lines, cwd);
  const stale = scenario.startsWith("STALE");
  if (scenario.endsWith("after Watch")) {
    const prior = watch({ batch: 0, max: 0 });
    expect(prior.out).toContain("worker said:\n  Preserve this context");
  } else if (scenario.endsWith("legacy Watch")) {
    const bytes = Buffer.byteLength(lines.join("\n") + "\n");
    writeFileSync(join(dir, "watch.seen"), `${bytes}\n`);
  }
  const dead = scenario === "STALE dead runner on first Watch";
  const marker = dead ? "STALE: runner is gone" : stale ? "STALE: no exit file" : "DONE exit 124";
  if (dead) {
    writeFileSync(join(dir, "runner.pid"), "2147483647 old-start\n");
  } else if (stale) {
    const start = new Date((EPOCH - 1930) * 1000);
    utimesSync(join(dir, "params"), start, start);
  } else {
    writeFileSync(join(dir, "exit"), "124\n");
    writeFileSync(join(dir, "last.txt"), "Final worker text\n");
  }
  writeFileSync(join(dir, "stderr.log"), "Last worker error\n");
  const { out } = watch({ batch: 30, max: 60, epoch: stale ? EPOCH : undefined });
  const evidence = out.slice(0, out.indexOf(marker));
  expect(evidence).toContain("latest worker messages:\n  Preserve this context");
  expect(evidence).toContain("last observed command: git diff (running)");
  expect(evidence).toMatch(/Branch: \(detached HEAD\), 1 commit ahead of (main|master)\n/);
  expect(evidence).toContain(
    `HEAD: ${head} worktree\nPushed: no, HEAD is on no remote branch\nUncommitted paths: 3\n`
  );
  expect(evidence).toContain("stderr tail:\nLast worker error");
  if (stale) expect(status(out)).toBe("STALE");
  else expect(out.endsWith("DONE exit 124\n--- final message ---\nFinal worker text\n")).toBe(true);
});

test("a timeout with unavailable git state still prints the terminal result", () => {
  job("codex", [], join(dir, "missing worktree"));
  writeFileSync(join(dir, "exit"), "124\n");
  const { out } = watch({ batch: 30, max: 60 });
  expect(out).toContain(
    `Checkout: unavailable (not a git checkout: ${join(dir, "missing worktree")})\nDONE exit 124\n`
  );
});

test("bounded reports retain the latest messages", () => {
  job("codex", [said("first"), said("second"), said("x".repeat(5_000)), said("last")]);
  const { out } = watch({ batch: 0, max: 0 });
  expect(out).toContain("4 new events, 4 new worker messages");
  expect(out).not.toContain("first");
  expect(out).toContain("second");
  expect(out).toContain(" [cut]\n  last");
  expect(out.length).toBeLessThan(1_500);
});

function coreTools() {
  const path = join(dir, "bin");
  mkdirSync(path);
  for (const name of [
    "awk",
    "cat",
    "cut",
    "date",
    "grep",
    "head",
    "mv",
    "realpath",
    "sed",
    "sleep",
    "stat",
    "tail",
    "tr",
    "wc",
  ]) {
    if (process.platform === "win32") {
      // Launch Git's utilities in place so Windows can load their adjacent DLLs.
      writeFileSync(join(path, name), `#!/bin/bash\nexec /usr/bin/${name} "$@"\n`, { mode: 0o755 });
    } else {
      const executable = Bun.which(name);
      if (!executable) throw new Error(`Missing ${name}`);
      symlinkSync(executable, join(path, name));
    }
  }
  return path;
}

test("the raw fallback keeps evidence after the first Watch", async () => {
  const path = coreTools();
  job("codex", [said("observed message"), ran("git diff", 0)]);
  expect(status((await watch({ batch: 0, max: 0, path })).out)).toBe("UPDATE");
  const { out } = await watch({ batch: 0, max: 0, path });
  expect(out).toContain("0 new events (raw JSON)");
  expect(out).toContain("observed message");
  expect(out).toContain("git diff");
});

test("a zero-second raw Watch continues a long event without swallowing the following message", async () => {
  const path = coreTools();
  const long = json({ type: "tool_output", output: "x".repeat(80_000) });
  job("codex", [long, said("Next event")]);
  const poll = () => watch({ batch: 0, max: 0, path });
  expect(status((await poll()).out)).toBe("RUNNING");
  expect(readFileSync(join(dir, "watch.seen"), "utf8").trim()).toBe("0");
  expect((await poll()).out).toContain("1 new events (raw JSON)");
  expect((await poll()).out).toContain("Next event");
});

test("a slow parser yields at the cap without GNU timeout", async () => {
  const path = coreTools();
  const makeGates = Bun.spawnSync([BASH, "-c", 'mkfifo "$1/ready" "$1/block"', "gates", path]);
  expect(makeGates.exitCode).toBe(0);
  // The parser announces its PID, then blocks waiting for input. Replace
  // the fallback timer's sleep with one that fires when the parser is ready.
  const timer = join(path, "sleep");
  const sleepTool = join(path, "original-sleep");
  renameSync(timer, sleepTool);
  writeFileSync(
    timer,
    '#!/bin/bash\ncd "${0%/*}"\nIFS= read -r pid < ready && printf "%s\\n" "$pid" > expired\n',
    { mode: 0o755 }
  );
  writeFileSync(
    join(path, "jq"),
    '#!/bin/bash\ncd "${0%/*}"\nprintf "%s\\n" "$$" > ready\nIFS= read -r _ < block\n',
    { mode: 0o755 }
  );
  job("codex", [said("Start " + "x".repeat(100_000))]);
  const { out } = await watch({ batch: 0, max: 30, path });
  const parser = readFileSync(join(path, "expired"), "utf8").trim();
  expect(parser).toMatch(/^[1-9]\d*$/);
  const stopped = Bun.spawnSync([BASH, "-c", '! kill -0 "$1" 2>/dev/null', "probe", parser]);
  expect(stopped.exitCode).toBe(0);
  rmSync(timer);
  renameSync(sleepTool, timer);
  expect(out).toContain("Start ");
  expect(status(out)).toBe("UPDATE");
  rmSync(join(path, "jq"));
  symlinkSync(Bun.which("jq")!, join(path, "jq"));
  add(said("Parser recovered"));
  const next = await watch({ batch: 0, max: 5, path });
  expect(next.out).toContain("1 new events, 1 new worker messages");
  expect(next.out).toContain("worker said:\n  Parser recovered");
});

test("Watch says once whether the job's mail name is registered", () => {
  const omsg = join(import.meta.dir, "../plugins/logic-fm/bin/omsg");
  const saved = { dir: process.env.OMSG_DIR, grace: process.env.WATCH_MAIL_GRACE };
  process.env.OMSG_DIR = join(dir, "mail");
  try {
    const name = "codex-abcd1234";
    const params = (mail: string) =>
      writeFileSync(join(dir, "params"), `codex\n${dir}\n1800\n\n\n\n${mail}\n`);
    job("codex", [said("started")]);
    params(name);
    // Within the grace period an unregistered name says nothing yet.
    expect(watch({ batch: 0, max: 0 }).out).not.toContain("ail: ");

    process.env.WATCH_MAIL_GRACE = "0";
    const missing = watch({ batch: 0, max: 0 });
    expect(missing.out).toContain(
      `mail: unavailable (${name} is not registered with omsg; do not send it mail)`
    );
    expect(watch({ batch: 0, max: 0 }).out).not.toContain("ail: ");

    rmSync(join(dir, "mail.state"));
    const sid = "11111111-2222-3333-4444-555555555555";
    const reserve = Bun.spawnSync(
      [
        BASH,
        omsg,
        "hook",
        "reserve",
        "--host",
        "codex",
        "--sid",
        sid,
        "--cwd",
        dir,
        "--alias",
        name,
      ],
      { env: { ...process.env } }
    );
    expect(reserve.exitCode).toBe(0);
    expect(watch({ batch: 0, max: 0 }).out).toContain(`Mail: ${name} is registered`);
  } finally {
    for (const [k, v] of [
      ["OMSG_DIR", saved.dir],
      ["WATCH_MAIL_GRACE", saved.grace],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// The usage lines of a finished job, read from its stream (hooks/worker-usage.awk).
const FIXTURES = join(import.meta.dir, "fixtures/worker-usage");
function finished(engine: string, fixture: string | string[], seconds = 754) {
  job(engine, []);
  const stream = join(dir, "stream.jsonl");
  if (typeof fixture === "string") copyFileSync(join(FIXTURES, fixture), stream);
  else writeFileSync(stream, fixture.map((l) => `${l}\n`).join(""));
  writeFileSync(join(dir, "exit"), "0\n");
  writeFileSync(join(dir, "last.txt"), "FINAL\n");
  const end = new Date(EPOCH * 1000);
  const start = new Date(end.getTime() - seconds * 1000);
  utimesSync(join(dir, "params"), start, start);
  utimesSync(join(dir, "exit"), end, end);
}
const usage = (out: string) =>
  out.split("\n").filter((l) => /^(Usage|Repeated|Largest outputs): /.test(l));

const CODEX_USAGE = [
  "Usage: model calls n/a, 1 turn, 8 commands, 4.2M input (97% cached), 21.9K output, 9.3K reasoning, 12:34 elapsed",
  "Repeated: `./x bar --branch` x3, `git status --short` x2",
  "Largest outputs: `cat AGENTS.md docs/build.md` 25.9K, `./x bar --branch` 6.8K, `./x bar --branch` 6.8K",
];
const AGY_USAGE = [
  "Usage: 5 model calls, 1 turn, 4 commands, 176.6K input (68% cached), 2.4K output, 806 reasoning, 12:34 elapsed",
  "Repeated: `cargo test -p core` x3",
  "Largest outputs: `read_file /work/docs/plan.md` 18.3K, `cargo test -p core` 4.6K, `cargo test -p core` 2.3K",
];

test.each([
  ["codex", CODEX_USAGE],
  ["agy", AGY_USAGE],
])("a finished %s job reports its usage before DONE", (engine, expected) => {
  finished(engine, `${engine}.jsonl`);
  const { out } = watch({ batch: 30, max: 60 });
  expect(out).toContain(`${expected.join("\n")}\nDONE exit 0\n`);
});

test("usage needs no jq", async () => {
  const path = coreTools();
  finished("codex", "codex.jsonl");
  const { out } = await watch({ batch: 30, max: 60, path });
  expect(out).toContain("new events (raw JSON)");
  expect(usage(out)).toEqual(CODEX_USAGE);
});

test("usage counts codex token_count calls and unwraps double-quoted shells", () => {
  const total = (input: number, output: number) =>
    json({
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: input,
            cached_input_tokens: input / 2,
            output_tokens: output,
            reasoning_output_tokens: 0,
          },
        },
      },
    });
  const command = (line: string) =>
    json({
      type: "item.completed",
      item: { type: "command_execution", command: line, exit_code: 0 },
    });
  finished("codex", [
    total(1000, 10),
    command('/bin/bash -lc "git  status"'),
    total(3000, 30),
    command('bash -c "git status"'),
    command(`/bin/bash -lc 'echo "hi"'`),
    command(`/bin/bash -lc 'echo "hi"'`),
  ]);
  const lines = usage(watch({ batch: 30, max: 60 }).out);
  expect(lines[0]).toBe(
    "Usage: 2 model calls, 0 turns, 4 commands, 3.0K input (50% cached), 30 output, 0 reasoning, 12:34 elapsed"
  );
  expect(lines[1]).toBe('Repeated: `git status` x2, `echo "hi"` x2');
  expect(lines[2]).toBe("Largest outputs: none");
});

test("a stale job without token reports says n/a", () => {
  job("fake", [json({ type: "item", text: "step 1" })]);
  const start = new Date((EPOCH - 1930) * 1000);
  utimesSync(join(dir, "params"), start, start);
  const { out } = watch({ batch: 30, max: 60, epoch: EPOCH });
  expect(status(out)).toBe("STALE");
  expect(usage(out)[0]).toBe(
    "Usage: model calls n/a, turns n/a, 0 commands, tokens n/a, 32:10 elapsed"
  );
});
