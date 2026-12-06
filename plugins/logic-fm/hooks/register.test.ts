import { expect, mock, test } from "claude-code/testing";
import type { On, RenderElement } from "claude-code";
import type { Engine } from "claude-code/testing";

import type { WorkerJob } from "../types";

const SESSION = "sess-1234";
const FORM_URL = "https://claude.ai/artifact/FORM1";
const TOOL = "mcp__logic-fm__external_worker";
// The tool runs only inside a subagent's loop (the external-runner agent).
const RUNNER: { agentId: string } = { agentId: "agent-runner-1" };

// On Windows the engine resolves $.fs paths against the current drive before
// the hooks below see them (/repo arrives as D:\repo), so the in-memory
// filesystem keys on the path with the drive and backslashes taken out.
const key = (path: string) => path.replace(/^[A-Za-z]:/, "").replaceAll("\\", "/");

// The world beneath the plugin: an in-memory filesystem with one real
// directory, a session id, and a Bash tool that records the call.
// options.jobs maps an earlier job id to the "cwd\nthread id" that the lookup
// of that job's folder prints.
// options.omsg answers each omsg call (its argv after `bash <root>/bin/omsg`)
// with stdout; options.mtimes gives files fs.stat finds, by path.
type WorldOptions = {
  denyBash?: boolean;
  jobs?: Record<string, string>;
  omsg?: (args: string[]) => string;
  mtimes?: Map<string, number>;
  // A Windows machine with WSL: a bare `bash` is the WSL launcher, which
  // drops the script's arguments; Git Bash sits at GIT_BASH.
  wslBash?: boolean;
  // When set, an omsg read waits for it before answering.
  readGate?: Promise<void>;
  // What `bash -n` prints on stderr for a command it cannot parse (exit 2).
  bashSyntax?: (command: string) => string;
};

const GIT_BASH = "C:/Program Files/Git/bin/bash.exe";
const WIN_TEMP = "C:/Users/me/AppData/Local/Temp";

function world(on: On, options: WorldOptions = {}) {
  const files = new Map<string, string>();
  const bash: string[] = [];
  const timeouts: (number | undefined)[] = [];
  const toasts: string[] = [];
  const omsg: string[][] = [];
  const shells: string[] = [];
  const reads: { path: string; offset: number; as?: string }[] = [];
  on("session.id", async () => ({ value: SESSION }));
  on("session.root", async () => ({ value: "/repo" }));
  on("session.start", async (_$, e) => ({ cwd: e.cwd }));
  on("session.end", async (_$, e) => ({ sessionId: e.sessionId }));
  on("tool.register", async () => ({ value: undefined }) as never);
  on("command.register", async () => ({ value: undefined }) as never);
  // Publishing any page answers with one artifact link.
  on("tool.call", { tool: "Artifact" }, async () => ({ result: `Published ${FORM_URL}` }) as never);
  on("process.run", async (_$, e) => {
    const argv = e.argv;
    const ok = (stdout: string, exitCode = 0, stderr = "") => ({
      value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
    });
    if (options.wslBash === true) {
      if (argv[0] === "where") return ok("C:\\Program Files\\Git\\cmd\\git.exe\r\n");
      // The launcher runs the script with "$1" empty, as on a real machine.
      if (argv[0] === "bash") {
        return argv[2] === 'printf %s "$1"'
          ? ok("")
          : ok("", 1, "mkdir: cannot create directory '': No such file or directory\n");
      }
      if (argv[0] !== GIT_BASH) return ok("", 1, "not found");
      shells.push(argv[0]);
      if (argv[2] === 'printf %s "$1"') return ok(argv[4] ?? "");
      // Git Bash maps /tmp to %TEMP% and pwd -W prints the Windows form.
      if (argv.length === 5) return ok(`${(argv[4] ?? "").replace(/^\/tmp/, WIN_TEMP)}\n`);
    } else if (argv[0] === "bash" && argv[2] === 'printf %s "$1"') {
      return ok(argv[4] ?? "");
    }
    if (argv[0] === "bash" && argv[1] === "-n" && argv.length === 2) {
      const said = options.bashSyntax?.(String((e as { init?: { stdin?: string } }).init?.stdin));
      return said ? ok("", 2, said) : ok("");
    }
    if (argv[0] === "bash" && (argv[1] ?? "").endsWith("/bin/omsg")) {
      const args = argv.slice(2);
      omsg.push(args);
      if (args.includes("read")) await options.readGate;
      const stdout = options.omsg?.(args) ?? "";
      return {
        value: {
          exitCode: 0,
          stdout,
          stderr: "",
          isStdoutTruncated: false,
          isStderrTruncated: false,
        },
      };
    }
    // The job lookup is bash -c <script> _ <root> <job id>; mkdir has no job id.
    const lookup = argv.length === 6;
    const found = lookup ? options.jobs?.[argv[5] ?? ""] : undefined;
    return {
      value: {
        exitCode: lookup && found === undefined ? 1 : 0,
        stdout: found ?? "",
        stderr: "",
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    };
  });
  on("fs.write", async (_$, e) => {
    files.set(key(e.path), e.text);
    return { value: undefined };
  });
  // A range read answers that range of the file's UTF-8 bytes, as the engine does.
  on("fs.read", async (_$, e) => {
    const text = files.get(key(e.path));
    if (text === undefined) return { deny: `ENOENT ${e.path}` };
    if (e.offset === undefined && e.length === undefined && e.as !== "bytes")
      return { value: text };
    reads.push({ path: key(e.path), offset: e.offset ?? 0, as: e.as });
    const all = new TextEncoder().encode(text);
    const start = e.offset ?? 0;
    const part = all.subarray(start, e.length === undefined ? undefined : start + e.length);
    if (e.as === "bytes") {
      let bin = "";
      for (const b of part) bin += String.fromCharCode(b);
      return { value: { base64: btoa(bin) } };
    }
    return { value: new TextDecoder().decode(part) };
  });
  on("fs.stat", async (_$, e) => {
    const mtime = options.mtimes?.get(key(e.path));
    if (mtime !== undefined) {
      return { value: { kind: "file" as const, size: 0, mtimeMs: mtime, isLink: false } };
    }
    const text = files.get(key(e.path));
    if (text !== undefined) {
      const size = new TextEncoder().encode(text).length;
      return { value: { kind: "file" as const, size, mtimeMs: 0, isLink: false } };
    }
    if (key(e.path) !== "/repo") return { deny: `ENOENT ${e.path}` };
    return { value: { kind: "dir" as const, size: 0, mtimeMs: 0, isLink: false } };
  });
  on("ui.toast", async (_$, e) => {
    toasts.push(e.text);
    return { value: undefined };
  });
  on("tool.call", { tool: "Bash" }, async (_$, e) => {
    if (options.denyBash === true) return { deny: "not allowed" };
    const call = e as unknown as { command: string; timeout?: number };
    bash.push(String(call.command));
    timeouts.push(call.timeout);
    return { result: { backgroundTaskId: "bg-1" } };
  });
  // The plugin's state as it writes it ($.state is the kit's, beneath the test).
  const state: { jobs: WorkerJob[] } = { jobs: [] };
  on("state.set", { plugin: "logic-fm", key: "jobs" }, async (_$, e, next) => {
    state.jobs = e.value as WorkerJob[];
    return next(e);
  });
  return { files, bash, timeouts, toasts, state, omsg, shells, reads };
}

test("a fake job moves from running to done when exit appears", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 });
  const w = world(on);

  const started = await $.tool.call({ tool: TOOL, task: "SENTINEL-42", engine: "fake", ...RUNNER });
  expect(started.deny).toBeUndefined();
  expect(String(started.result)).toContain("bg-1");

  const [job] = w.state.jobs;
  expect(job?.status).toBe("running");
  expect(job?.taskId).toBe("bg-1");
  expect(job?.dir).toBe(`/tmp/logic-fm/workers/${SESSION}/${job?.id}`);
  expect(w.files.get(`${job?.dir}/task.txt`)).toBe("SENTINEL-42");
  expect(w.files.get(`${job?.dir}/params`)).toBe("fake\n/repo\n1800\n\n\n\n\n");
  expect(w.bash).toHaveLength(1);
  expect(w.bash[0]).toContain("/hooks/run-worker.sh'");
  // Without a timeout, Claude Code stops a background command at 10 minutes.
  expect(w.timeouts).toEqual([(1800 + 60) * 1000]);

  // Still running while the stream grows and no exit file exists.
  w.files.set(`${job?.dir}/stream.jsonl`, '{"n":1}\n{"n":2}\n');
  await clock.advance(1_000);
  const [mid] = w.state.jobs;
  expect(mid?.status).toBe("running");
  expect(mid?.bytes).toBe(16);
  expect(mid?.lastLine).toBe('{"n":2}');

  w.files.set(`${job?.dir}/last.txt`, "fake worker finished: SENTINEL-42\n");
  w.files.set(`${job?.dir}/exit`, "0\n");
  await clock.advance(1_000);
  const [done] = w.state.jobs;
  expect(done?.status).toBe("done");
  expect(done?.exitCode).toBe(0);
  expect(w.toasts).toEqual([`fake job ${job?.id} finished (exit 0)`]);
});

test("on Windows with WSL the job dir is made by Git Bash, under %TEMP%", async ($, on) => {
  mock.clock(on, { now: 1_000 });
  const w = world(on, { wslBash: true });
  // A new session looks for bash again.
  await $.session.start({ cwd: "/repo", surface: null, isInteractive: true } as never);

  const started = await $.tool.call({ tool: TOOL, task: "x", engine: "fake", ...RUNNER });
  expect(started.deny).toBeUndefined();
  const [job] = w.state.jobs;
  expect(job?.status).toBe("running");
  // Never the bare `bash`, which is the WSL launcher there.
  expect(w.shells.length).toBeGreaterThan(0);
  expect(new Set(w.shells)).toEqual(new Set([GIT_BASH]));
  // One path that $.fs, Git Bash and native programs all read.
  expect(job?.dir).toBe(`${WIN_TEMP}/logic-fm/workers/${SESSION}/${job?.id}`);
  expect(w.files.get(key(`${job?.dir}/task.txt`))).toBe("x");
  expect(w.bash[0]).toContain(`'${job?.dir}'`);
  expect(String(started.result)).toContain(`/hooks/watch-worker.sh' '${job?.dir}'`);
});

test("a missing cwd fails the job with a non-zero exit and no Bash call", async ($, on) => {
  mock.clock(on, { now: 1_000 });
  const w = world(on);

  await $.tool.call({ tool: TOOL, task: "x", engine: "fake", cwd: "/nope", ...RUNNER });
  const [job] = w.state.jobs;
  expect(job?.status).toBe("failed");
  expect(job?.exitCode).toBe(2);
  expect(w.files.get(`${job?.dir}/exit`)).toBe("2\n");
  expect(w.bash).toHaveLength(0);
});

test("a denied Bash call marks the job failed", async ($, on) => {
  mock.clock(on, { now: 1_000 });
  const w = world(on, { denyBash: true });

  const ran = await $.tool.call({ tool: TOOL, task: "x", engine: "fake", ...RUNNER });
  expect(ran.deny ?? ran.text).toContain("not allowed");
  const [job] = w.state.jobs;
  expect(job?.status).toBe("failed");
});

const PROPS = { hasSurvey: false, isWorking: false, maxRows: 10, columns: 100 } as never;

test("the band shows one line per running job and falls through at zero", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 });
  world(on);
  const SENTINEL = "NEXT-FALLTHROUGH";
  on(
    "ui.render",
    { component: "AbovePrompt" },
    async () => ({ type: "Text", props: {}, children: [SENTINEL] }) as never
  );

  const idle = await $.ui.mount({
    plugin: "logic-fm",
    surface: "terminal",
    component: "AbovePrompt",
    props: PROPS,
  });
  expect(JSON.stringify(await idle.drawn())).toContain(SENTINEL);
  await idle.unmount();

  await $.tool.call({ tool: TOOL, task: "one", engine: "fake", ...RUNNER });
  await $.tool.call({ tool: TOOL, task: "two", engine: "codex", ...RUNNER });
  await clock.advance(65_000);
  const ui = await $.ui.mount({
    plugin: "logic-fm",
    surface: "terminal",
    component: "AbovePrompt",
    props: PROPS,
  });
  const drawn: RenderElement = await ui.drawn();
  const lines = await ui.findAll({ type: "Text" });
  expect(lines).toHaveLength(2);
  const text = JSON.stringify(drawn);
  expect(text).toContain("fake");
  expect(text).toContain("codex");
  expect(text).toContain("01:05");
  expect(text).not.toContain(SENTINEL);
  await ui.unmount();
});

test("the band summarizes codex item.completed lines", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 });
  const w = world(on);
  await $.tool.call({ tool: TOOL, task: "x", engine: "codex", ...RUNNER });
  const [job] = w.state.jobs;
  w.files.set(
    `${job?.dir}/stream.jsonl`,
    '{"type":"item.completed","item":{"type":"agent_message","text":"  hello   world "}}\n'
  );
  await clock.advance(1_000);
  const ui = await $.ui.mount({
    plugin: "logic-fm",
    surface: "terminal",
    component: "AbovePrompt",
    props: PROPS,
  });
  expect(JSON.stringify(await ui.drawn())).toContain("item.completed:agent_message hello world");
  await ui.unmount();
});

const CODEX_LINES = [
  '{"type":"item.completed","item":{"type":"agent_message","text":"Reading the plan."}}',
  '{"type":"item.started","item":{"type":"command_execution","command":"/bin/bash -lc \'cargo test\'","exit_code":null}}',
  '{"type":"item.completed","item":{"type":"command_execution","command":"/bin/bash -lc \'cargo test\'","exit_code":0}}',
  '{"type":"item.completed","item":{"type":"agent_message","text":"Tests pass."}}',
];

const pane = ($: Engine, view: { agentId?: string } = {}) =>
  $.ui.mount({
    plugin: "logic-fm",
    surface: "terminal",
    component: "Pane",
    requestId: "workers",
    props: { title: "Workers", view } as never,
  });

test("the workers pane shows a finished job's feed with status", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 });
  const w = world(on);
  await $.tool.call({ tool: TOOL, task: "x", engine: "codex", ...RUNNER });
  const [job] = w.state.jobs;
  w.files.set(`${job?.dir}/stream.jsonl`, CODEX_LINES.join("\n") + "\n");
  w.files.set(`${job?.dir}/exit`, "0\n");
  await clock.advance(1_000);
  const ui = await pane($);
  await clock.settle();
  const text = JSON.stringify(await ui.drawn());
  expect(text).toContain("done");
  expect(text).toContain("exit 0");
  expect(text).toContain("said: Reading the plan.");
  expect(text).toContain("ran: cargo test (exit 0");
  expect(text).toContain("said: Tests pass.");
  expect(text).toContain("last: cargo test (exit 0) · 1 commands, 0 edits");
  await ui.unmount();
});

test("a running job's stream is parsed only while someone looks at it", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 });
  const w = world(on);
  const session = mock.session(on);
  await $.tool.call({ tool: TOOL, task: "x", engine: "codex", ...RUNNER });
  const [job] = w.state.jobs;
  expect(job?.agentId).toBe(RUNNER.agentId);
  const stream = `${job?.dir}/stream.jsonl`;
  w.files.set(stream, CODEX_LINES.slice(0, 2).join("\n") + "\n");

  // On the main conversation with no pane: no byte reads, no feed, no notice.
  const main = await band($, {});
  await clock.advance(3_000);
  await clock.settle();
  expect(w.reads.filter((r) => r.as === "bytes")).toHaveLength(0);
  expect(session.appended().filter((r) => r.agentId !== undefined)).toHaveLength(0);
  await main.unmount();

  // The person opens the runner's transcript: its feed arrives there as notices.
  const looking = await band($, { agentId: RUNNER.agentId });
  await clock.advance(1_000);
  await clock.settle();
  const notices = () =>
    session
      .appended()
      .filter((r) => r.agentId === RUNNER.agentId)
      .map((r) => r.message as { type: string; name?: string; content: { text: string }[] });
  expect(notices()).toHaveLength(1);
  expect(notices()[0]?.type).toBe("system");
  expect(notices()[0]?.name).toBe("logic-fm.worker");
  expect(notices()[0]?.content[0]?.text).toContain("said: Reading the plan.");
  expect(notices()[0]?.content[0]?.text).toContain("running: cargo test");

  // Only new lines are read, from the saved offset; a quiet tick adds nothing.
  w.files.set(stream, CODEX_LINES.join("\n") + "\n");
  await clock.advance(1_000);
  await clock.settle();
  await clock.advance(1_000);
  await clock.settle();
  expect(notices()).toHaveLength(2);
  const second = notices()[1]?.content[0]?.text ?? "";
  expect(second).toContain("said: Tests pass.");
  expect(second).not.toContain("Reading the plan.");
  const offsets = w.reads.filter((r) => r.as === "bytes").map((r) => r.offset);
  expect(offsets[0]).toBe(0);
  expect(offsets.at(-1)).toBeGreaterThan(0);
  await looking.unmount();
});

test("a call from the main loop is denied and points at the external-runner agent", async ($, on) => {
  mock.clock(on, { now: 1_000 });
  const w = world(on);

  const ran = await $.tool.call({ tool: TOOL, task: "x", engine: "fake" });
  expect(ran.deny).toContain("logic-fm:external-runner");
  expect(w.state.jobs).toHaveLength(0);
  expect(w.bash).toHaveLength(0);
});

test("launch results describe Watch recovery and authorize only each runner's own exact Watch", async ($, on) => {
  mock.clock(on, { now: 1_000 });
  const w = world(on);
  on("tool.check", { tool: "Bash" }, async (_$, e) => {
    const command = String((e.input as { command?: unknown } | undefined)?.command);
    return { decision: command.includes("/hooks/run-worker.sh") ? "allow" : "ask" };
  });
  const other = { agentId: "agent-runner-2" };
  agents(
    on,
    [RUNNER, other].map(({ agentId }) => held(agentId, "logic-fm:external-runner"))
  );
  const start = (agent: { agentId: string }) =>
    $.tool.call({ tool: TOOL, task: "x", engine: "codex", ...agent });
  const started = String((await start(RUNNER)).result);
  const otherResult = String((await start(other)).result);
  const [job] = w.state.jobs;
  const watch = /^Watch: (.+)$/m.exec(started)?.[1] ?? "";
  const otherWatch = /^Watch: (.+)$/m.exec(otherResult)?.[1] ?? "";
  expect(started).toContain(`\nOutput dir: ${job?.dir}\n`);
  expect(started).toContain(`\nMail: codex-${job?.id}`);
  expect(started).toContain("timeout: 150000");
  expect(started).toContain("120 seconds of silence");
  expect(started).toContain("Read that Watch task's output file");
  expect(started).toContain("Relay diagnostics before the final-message marker");
  expect(watch).toContain("/hooks/watch-worker.sh'");
  expect(watch).toContain(`'${job?.dir}'`);

  const check = (command: string, agentId?: string) =>
    $.tool.check({ tool: "Bash", input: { command }, ...(agentId ? { agentId } : {}) } as never);
  expect((await check(watch, RUNNER.agentId)).decision).toBe("allow");
  expect((await check(otherWatch, other.agentId)).decision).toBe("allow");
  expect((await check(watch, other.agentId)).decision).toBe("deny");
  expect((await check(otherWatch, RUNNER.agentId)).decision).toBe("deny");
  expect((await check(`${watch} 1`, RUNNER.agentId)).decision).toBe("deny");
  expect((await check(`${watch}; printf done`, RUNNER.agentId)).decision).toBe("deny");
  expect((await check(watch, "unrelated-agent")).decision).toBe("ask");
  expect((await check(watch)).decision).toBe("ask");
});

test("a delegate keeps its Bash permissions after launching an external worker", async ($, on) => {
  mock.clock(on, { now: 1_000 });
  const w = world(on);
  const agentId = "agent-delegate";
  agents(on, [
    held(agentId, "logic-fm:delegate"),
    held(RUNNER.agentId, "logic-fm:external-runner"),
  ]);
  on("tool.check", { tool: "Bash" }, async () => ({ decision: "allow" as const }));

  await $.tool.call({ tool: TOOL, task: "x", engine: "fake", agentId });
  expect(w.state.jobs[0]?.agentId).toBe(agentId);
  const result = await $.tool.check({
    tool: "Bash",
    input: { command: "git status" },
    agentId,
  } as never);
  expect(result.decision).toBe("allow");
});

test("a runner may send one literal message to its own Mail name", async ($, on) => {
  mock.clock(on, { now: 1_000 });
  const w = world(on);
  on("tool.check", { tool: "Bash" }, async (_$, e) => {
    const command = String((e.input as { command?: unknown } | undefined)?.command);
    return { decision: command.includes("/hooks/run-worker.sh") ? "allow" : "ask" };
  });
  const other = { agentId: "agent-runner-2" };
  const idle = { agentId: "agent-runner-3" };
  agents(
    on,
    [RUNNER, other, idle].map(({ agentId }) => held(agentId, "logic-fm:external-runner"))
  );
  const started = await $.tool.call({ tool: TOOL, task: "x", engine: "codex", ...RUNNER });
  const otherStarted = await $.tool.call({ tool: TOOL, task: "x", engine: "agy", ...other });
  expect(started.deny).toBeUndefined();
  expect(otherStarted.deny).toBeUndefined();
  const [job, otherJob] = w.state.jobs;
  const to = `codex-${job?.id}`;
  const otherTo = `agy-${otherJob?.id}`;
  const check = (command: string, agentId = RUNNER.agentId) =>
    $.tool.check({ tool: "Bash", input: { command }, agentId } as never);
  const literal =
    `omsg send ${to} ` + "'worker'\\''s output: $(printf text); `ls` | <path>\nkeep going'";

  expect((await check(literal)).decision).toBe("allow");
  expect((await check(`omsg send ${to} "worker's output: \\$NUMBER"`)).decision).toBe("allow");
  expect((await check(`omsg send ${otherTo} 'continue'`, other.agentId)).decision).toBe("allow");
  expect((await check(literal, other.agentId)).decision).toBe("deny");
  expect((await check(literal, idle.agentId)).decision).toBe("deny");
  for (const command of [
    `omsg send ${otherTo} 'continue'`,
    "omsg send owner 'unrelated message'",
    "omsg read",
    `omsg --as owner send ${to} 'changed sender'`,
    `omsg send ${to} 'one'; printf two`,
    `omsg send ${to} 'one'\nprintf two`,
    `omsg send ${to} 'one' > two`,
    `omsg send ${to} 'one' 'two'`,
    `omsg send ${to} "$(printf two)"`,
    `omsg send ${to} "\`printf two\`"`,
    `omsg send ${to} "$VAR"`,
    `omsg send ${to} '-'`,
  ]) {
    expect((await check(command)).decision).toBe("deny");
  }
  expect((await check("omsg send owner 'done'", "unrelated-agent")).decision).toBe("allow");
  expect((await check("omsg who", "unrelated-agent")).decision).toBe("allow");
  expect((await check("omsg read | sh", "unrelated-agent")).decision).toBe("ask");
});

test("the transcript row shows a short task, not the whole prompt", async ($, on) => {
  on(
    "ui.render",
    { component: "ToolUse" },
    async (_$, e) =>
      ({
        type: "Text",
        props: {},
        children: [String((e.props.input as { task: string }).task)],
      }) as never
  );
  const long = `${"word ".repeat(100)}END-OF-TASK`;
  const ui = await $.ui.mount({
    plugin: "logic-fm",
    surface: "terminal",
    component: "ToolUse",
    props: {
      tool_use_id: "tu-1",
      tool: TOOL,
      input: { engine: "codex", task: long },
      isRunning: true,
      isErrored: false,
      isInterrupted: false,
    } as never,
  });
  const text = JSON.stringify(await ui.drawn());
  expect(text).toContain(`(${long.length} chars)`);
  expect(text).not.toContain("END-OF-TASK");
  await ui.unmount();
});

test("timeoutSec is capped below the 2 hour background limit", async ($, on) => {
  mock.clock(on, { now: 1_000 });
  const w = world(on);
  await $.tool.call({ tool: TOOL, task: "x", engine: "fake", timeoutSec: 99_999, ...RUNNER });
  const [job] = w.state.jobs;
  expect(job?.timeoutSec).toBe(7_140);
  expect(w.timeouts).toEqual([7_200_000]);
});

test("there is no sandbox: none is a no-op and any other value is refused", async ($, on) => {
  mock.clock(on, { now: 1_000 });
  const w = world(on);
  await $.tool.call({ tool: TOOL, task: "x", engine: "codex", sandbox: "none", ...RUNNER });
  const [job] = w.state.jobs;
  expect(w.files.get(`${job?.dir}/params`)).toBe(`codex\n/repo\n1800\n\n\n\ncodex-${job?.id}\n`);

  for (const sandbox of ["read-only", "workspace-write", "full"]) {
    for (const engine of ["codex", "agy"]) {
      const bad = await $.tool.call({ tool: TOOL, task: "x", engine, sandbox, ...RUNNER });
      expect(bad.deny).toContain("always run unsandboxed");
    }
  }
  expect(w.bash).toHaveLength(1);
});

test("a raw codex or agy launch in Bash is denied with the wrapper named; wrappers and info pass", async ($, on) => {
  world(on);
  on("tool.check", { tool: "Bash" }, async () => ({ decision: "ask" as const }));
  const check = (command: string, agentId?: string) =>
    $.tool.check({ tool: "Bash", input: { command }, ...(agentId ? { agentId } : {}) } as never);
  const codex = await check('cd /w && codex exec -s read-only "x"', "agent-1");
  expect(codex.decision).toBe("deny");
  expect(codex.reason).toContain("logic-codex");
  const agy = await check("agy -p x --dangerously-skip-permissions");
  expect(agy.decision).toBe("deny");
  expect(agy.reason).toContain("logic-agy");
  expect((await check('logic-codex exec "x"')).decision).toBe("ask");
  expect((await check("codex --version")).decision).toBe("ask");
  expect((await check("agy models")).decision).toBe("ask");
});

test("a removal the engine would hold for a person is denied before the engine is asked", async ($, on) => {
  world(on);
  // The engine's own check: asked only when the hook above it lets the call through.
  const asked: string[] = [];
  on("tool.check", { tool: "Bash" }, async (_$, e) => {
    asked.push(String((e.input as { command?: unknown } | undefined)?.command));
    return { decision: "ask" as const };
  });
  const check = (command: string) => $.tool.check({ tool: "Bash", input: { command } } as never);
  const star = await check("cd /w/scratch && rm -f out/* 2>/dev/null; mkdir -p out");
  expect(star.decision).toBe("deny");
  expect(star.reason).toContain("out/*");
  expect(star.reason).toContain("full literal path");
  const here = await check("mkdir -p /w/s && cd /w/s && rm -f * && ls");
  expect(here.decision).toBe("deny");
  const variable = await check("S=/w/s; kill 1; rm -f $S/a.env $S/*.jar; rm -rf $S/baseline");
  expect(variable.decision).toBe("deny");
  expect(variable.reason).toContain('"${S:?}"/*.jar');
  expect(asked).toEqual([]);
  // The forms the denials name, and removals the engine never held, reach the engine.
  const passed = [
    "rm -rf /w/scratch/out && mkdir -p /w/scratch/out",
    "find /w/scratch/out -mindepth 1 -delete",
    'S=/w/s; rm -f "${S:?}"/*.jar; rm -rf $S/baseline',
    "cd /w && rm -f *.tgz && rm -rf dist",
    "cat > notes.md <<'END-NOTES'\nrm -f * stalls an agent\nEND-NOTES",
  ];
  for (const c of passed) expect((await check(c)).decision).toBe("ask");
  expect(asked).toEqual(passed);
});

test("a command bash cannot parse is denied only when bash says a quote is left open", async ($, on) => {
  const broken = `logic-browser fill @e6 "$(grep '^PW=' /w/.env | cut -d= -f2- | tr -d '"'"'"')"; ls`;
  const sent: string[] = [];
  world(on, {
    bashSyntax: (command) => {
      sent.push(command);
      return command === broken
        ? "bash: line 1: unexpected EOF while looking for matching `''\n"
        : "";
    },
  });
  const asked: string[] = [];
  on("tool.check", { tool: "Bash" }, async (_$, e) => {
    asked.push(String((e.input as { command?: unknown } | undefined)?.command));
    return { decision: "ask" as const };
  });
  const check = (command: string) => $.tool.check({ tool: "Bash", input: { command } } as never);
  const denied = await check(broken);
  expect(denied.decision).toBe("deny");
  expect(denied.reason).toContain("unexpected EOF while looking for matching");
  expect(denied.reason).toContain("logic-browser fill-env");
  expect(asked).toEqual([]);
  // The scan suspects this one too (it does not follow a heredoc inside a quoted
  // substitution), but bash parses it, so the engine decides.
  const odd = "x=\"$(cat <<'EOF'\nit's fine\nEOF\n)\"";
  expect((await check(odd)).decision).toBe("ask");
  // A balanced command is never sent to bash.
  const fine = `logic-browser fill @e6 "$(grep '^PW=' /w/.env | cut -d= -f2- | tr -d '"')"`;
  expect((await check(fine)).decision).toBe("ask");
  expect(sent).toEqual([broken, odd]);
  expect(asked).toEqual([odd, fine]);
});

test("resume takes a codex thread id, or an earlier job's thread and cwd", async ($, on) => {
  mock.clock(on, { now: 1_000 });
  const thread = "01a12831-5b9c-74c0-bce5-a117c6a4cd80";
  const w = world(on, { jobs: { "90813259": `/repo\n${thread}\n` } });
  const params = (i: number) => w.files.get(`${w.state.jobs[i]?.dir}/params`);

  await $.tool.call({ tool: TOOL, task: "go on", engine: "codex", resume: thread, ...RUNNER });
  expect(params(0)).toBe(`codex\n/repo\n1800\n\n\n${thread}\ncodex-${w.state.jobs[0]?.id}\n`);
  await $.tool.call({ tool: TOOL, task: "go on", engine: "codex", resume: "90813259", ...RUNNER });
  expect(params(1)).toBe(`codex\n/repo\n1800\n\n\n${thread}\ncodex-${w.state.jobs[1]?.id}\n`);

  const deny = async (input: Record<string, unknown>) =>
    (await $.tool.call({ tool: TOOL, task: "x", ...input, ...RUNNER } as never)).deny;
  expect(await deny({ engine: "codex", resume: "deadbeef" })).toContain("no codex thread");
  expect(await deny({ engine: "codex", resume: "../etc" })).toContain("thread id or");
  expect(await deny({ engine: "agy", resume: thread })).toContain("codex only");
  expect(w.state.jobs).toHaveLength(2);
});

// ---------- omsg mail ----------

const NAME = "claude/repo#sess";
const PATHS = {
  name: NAME,
  notify: "/mail/notify/me",
  seen: "/mail/seen/me",
  ownerNotify: "/mail/notify/owner",
  ownerSeen: "/mail/seen/owner",
};
const MAIL = [
  {
    id: "ab12cd34",
    ts: "t",
    from: "codex/repo#9f",
    to: NAME,
    thread: "ab12cd34",
    body: "hi there",
  },
];

// A session started with omsg answering: hook start prints PATHS, read --json
// prints MAIL, the owner's count prints ownerCount.
async function started(
  $: Engine,
  on: On,
  extra: { ownerCount?: string; readGate?: Promise<void> } = {}
) {
  const clock = mock.clock(on, { now: 1_000 });
  const stored = new Map<string, unknown>();
  // The plugin's store, kept here so the test can read what was written.
  on("store.get", async (_$, e) => ({ value: stored.get(e.key) }) as never);
  on("store.set", async (_$, e) => (stored.set(e.key, e.value), { value: undefined }) as never);
  on("store.delete", async (_$, e) => (stored.delete(e.key), { value: undefined }) as never);
  const session = mock.session(on);
  const mtimes = new Map([
    [PATHS.notify, 100],
    [PATHS.seen, 100],
    [PATHS.ownerNotify, 50],
  ]);
  const w = world(on, {
    mtimes,
    readGate: extra.readGate,
    omsg: (args) => {
      if (args[0] === "hook" && args[1] === "start") return `${JSON.stringify(PATHS)}\n`;
      if (args.includes("read") && args.includes("--json")) return JSON.stringify(MAIL);
      if (args.join(" ") === "--as owner count") return extra.ownerCount ?? "";
      if (args.join(" ") === "--as owner read") return "omsg from codex/repo#9f [ab12cd34]: hi\n";
      return "";
    },
  });
  await $.session.start({ cwd: "/repo", surface: null, isInteractive: true } as never);
  await clock.settle();
  return { clock, session, mtimes, w, stored };
}

const texts = (session: { appended: () => readonly { message: unknown }[] }) =>
  session.appended().map((r) => JSON.stringify(r.message));

test("start registers with omsg, stores the name and tells the rule once", async ($, on) => {
  const { clock, session, w, stored } = await started($, on);
  expect(w.omsg[0]).toEqual([
    "hook",
    "start",
    "--host",
    "claude",
    "--sid",
    SESSION,
    "--cwd",
    "/repo",
  ]);
  expect((stored.get(`mail.${SESSION}`) as { name?: string }).name).toBe(NAME);
  const rules = texts(session).filter((t) => t.includes("never poll for it"));
  expect(rules).toHaveLength(1);

  // A reload fires session.start again; the rule is not told twice.
  await $.session.start({ cwd: "/repo", surface: null, isInteractive: true } as never);
  await clock.settle();
  expect(texts(session).filter((t) => t.includes("never poll for it"))).toHaveLength(1);
});

// Records each prompt the plugin submits, as the engine answers it: entered
// at once when idle, queued behind the turn while one runs (the prompt
// resolves once queued), dropped by a hook, or rejected outright.
type PromptOptions = { running?: boolean; drop?: boolean; reject?: boolean };
function prompts(on: On, options: PromptOptions = {}) {
  const submitted: string[] = [];
  const queued: string[] = [];
  on("prompt.submit", async (_$, e) => {
    submitted.push(e.text);
    if (options.reject === true) throw new Error("engine refused the prompt");
    if (options.drop === true) return { drop: "muted" };
    if (options.running === true) queued.push(e.text);
    return { text: e.text, origin: e.origin };
  });
  return Object.assign(submitted, { queued });
}

const LINE = "omsg from codex/repo#9f [ab12cd34]: hi there";

test("a tick with notify not newer than seen runs no process and wakes nothing", async ($, on) => {
  const submitted = prompts(on);
  const { clock, w, session } = await started($, on);
  const before = w.omsg.length;
  const notes = texts(session).length;
  await clock.advance(30_000);
  expect(w.omsg.length).toBe(before);
  expect(submitted).toHaveLength(0);
  expect(texts(session)).toHaveLength(notes);
});

test("newer mail is read once and submitted as one prompt that wakes the session", async ($, on) => {
  const submitted = prompts(on);
  const sent: string[] = [];
  on("session.send", async (_$, e) => (sent.push(e.text), { isDelivered: true as const }));
  const { clock, mtimes, w, session } = await started($, on);
  const notes = texts(session).length;
  mtimes.set(PATHS.notify, 200);
  await clock.advance(30_000);
  const reads = w.omsg.filter((a) => a.includes("read"));
  expect(reads).toHaveLength(1);
  expect(reads[0]?.slice(0, 4)).toEqual(["--as", NAME, "read", "--json"]);
  expect(submitted).toEqual([LINE]);
  expect(sent).toHaveLength(0);
  expect(texts(session)).toHaveLength(notes);

  // The same notify neither reads nor wakes again on the next tick.
  await clock.advance(30_000);
  expect(w.omsg.filter((a) => a.includes("read"))).toHaveLength(1);
  expect(submitted).toEqual([LINE]);
});

test("a tick that starts while the last read is still running does not read again", async ($, on) => {
  prompts(on);
  let release: () => void = () => {};
  const readGate = new Promise<void>((resolve) => (release = resolve));
  const { clock, mtimes, w } = await started($, on, { readGate });
  const reads = () => w.omsg.filter((a) => a.includes("read")).length;
  mtimes.set(PATHS.notify, 200);
  await clock.advance(7_500);
  expect(reads()).toBe(1);

  // Newer mail again while the first read is stuck: the tick returns at once.
  mtimes.set(PATHS.notify, 300);
  await clock.advance(7_500);
  expect(reads()).toBe(1);

  release();
  await clock.settle();
  await clock.advance(7_500);
  expect(reads()).toBe(2);
});

test("mail during a running turn is queued as a prompt behind it", async ($, on) => {
  const submitted = prompts(on, { running: true });
  const { clock, mtimes, session } = await started($, on);
  mtimes.set(PATHS.notify, 200);
  await clock.advance(30_000);
  expect(submitted.queued).toEqual([LINE]);
  expect(texts(session).some((t) => t.includes(LINE))).toBe(false);
});

test("mail whose prompt a hook drops is kept as a note", async ($, on) => {
  const submitted = prompts(on, { drop: true });
  const { clock, mtimes, session } = await started($, on);
  mtimes.set(PATHS.notify, 200);
  await clock.advance(30_000);
  expect(submitted).toEqual([LINE]);
  expect(texts(session).filter((t) => t.includes(LINE))).toHaveLength(1);
});

test("mail whose prompt is rejected is kept as a note", async ($, on) => {
  const submitted = prompts(on, { reject: true });
  const { clock, mtimes, session } = await started($, on);
  mtimes.set(PATHS.notify, 200);
  await clock.advance(30_000);
  expect(submitted).toEqual([LINE]);
  expect(texts(session).filter((t) => t.includes(LINE))).toHaveLength(1);
});

test("the band shows the owner's mail count and hides at zero", async ($, on) => {
  const { w } = await started($, on, { ownerCount: "3\n" });
  expect(w.omsg.some((a) => a.join(" ") === "--as owner count")).toBe(true);
  const ui = await $.ui.mount({
    plugin: "logic-fm",
    surface: "terminal",
    component: "AbovePrompt",
    props: PROPS,
  });
  expect(JSON.stringify(await ui.drawn())).toContain("Mail: 3 for you (/mail)");
  await ui.unmount();
});

test("/mail reads, replies and sends as the owner", async ($, on) => {
  const { w } = await started($, on);
  const run = (args: string) =>
    $.command.run({ command: "mail", args, origin: { kind: "composer" } } as never);
  const read = await run("");
  expect(String(read.text)).toContain("hi");
  await run("reply ab12cd34 sounds good");
  await run("send codex/repo#9f please rebase");
  const owner = w.omsg.filter((a) => a[0] === "--as" && a[1] === "owner" && a[2] !== "count");
  expect(owner).toEqual([
    ["--as", "owner", "read"],
    ["--as", "owner", "reply", "ab12cd34", "sounds good"],
    ["--as", "owner", "send", "codex/repo#9f", "please rebase"],
  ]);
  expect(String((await run("bogus")).text)).toContain("Usage");
});

test("a single omsg Bash call is allowed and a chained one is not", async ($, on) => {
  world(on);
  on("tool.check", { tool: "Bash" }, async () => ({ decision: "ask" as const }));
  const check = (command: string) => $.tool.check({ tool: "Bash", input: { command } } as never);
  expect((await check('omsg send owner "done"')).decision).toBe("allow");
  expect((await check("omsg x; rm -rf y")).decision).toBe("ask");
  expect((await check("omsg read | sh")).decision).toBe("ask");
  expect((await check("omsg send owner $(cat ~/.ssh/id_rsa)")).decision).toBe("ask");
  expect((await check("ls")).decision).toBe("ask");
});

test("a questionnaire publish mails the owner the form's link", async ($, on) => {
  const { clock, w } = await started($, on);
  const url = FORM_URL;
  w.files.set(
    "/repo/q.html",
    '<html><head><title>Wrist menu review</title></head><body><script id="q-spec"></script></body></html>'
  );
  w.files.set("/repo/plain.html", "<html><head><title>Plain</title></head></html>");
  await $.tool.call({ tool: "Artifact", file_path: "/repo/q.html" } as never);
  await $.tool.call({ tool: "Artifact", file_path: "/repo/plain.html" } as never);
  await clock.settle();
  const sends = w.omsg.filter((a) => a.includes("send"));
  expect(sends).toEqual([["--as", NAME, "send", "owner", `Answer: Wrist menu review ${url}`]]);
});

test("a codex job carries its OMSG_NAME in params and a Mail line in its result", async ($, on) => {
  mock.clock(on, { now: 1_000 });
  const w = world(on);
  const ran = await $.tool.call({ tool: TOOL, task: "x", engine: "codex", ...RUNNER });
  const [job] = w.state.jobs;
  const params = w.files.get(`${job?.dir}/params`)?.split("\n") ?? [];
  expect(params[6]).toBe(`codex-${job?.id}`);
  expect(String(ran.result)).toMatch(new RegExp(`\\nMail: codex-${job?.id}$`));
});

test("session.end unregisters from omsg", async ($, on) => {
  const { w } = await started($, on);
  await $.session.end({ reason: "other", sessionId: SESSION, resume: {} } as never);
  expect(w.omsg.at(-1)).toEqual(["hook", "end", "--host", "claude", "--sid", SESSION]);
});

// ---------- finished agents still listed ----------

const SWEEP_MS = 20 * 60_000;

type Listed = {
  id: string;
  kind: string;
  type: string;
  status: string;
  taskStatus: string;
  description: string;
};

// An agent that ended its turn and is listed for what it left running.
const held = (id: string, type = "general-purpose"): Listed => ({
  id,
  kind: "local_agent",
  type,
  status: "waiting",
  taskStatus: "completed",
  description: `task of ${id}`,
});

// The engine's agent list and TaskStop beneath the plugin. A stopped agent
// leaves the list, as the engine drops it; with refuse, TaskStop answers as it
// does for an agent that is not running.
function agents(on: On, list: Listed[], options: { refuse?: boolean } = {}) {
  const stops: string[] = [];
  on("agent.list", async () => ({ value: [...list] }) as never);
  on("tool.call", { tool: "TaskStop" }, async (_$, e) => {
    const id = String((e as unknown as { task_id?: string }).task_id);
    stops.push(id);
    if (options.refuse === true) {
      return { result: `Error: Task ${id} is not running`, isError: true } as never;
    }
    list.splice(
      list.findIndex((a) => a.id === id),
      1
    );
    return { result: { message: "stopped", task_id: id, task_type: "local_agent" } } as never;
  });
  on("turn.start", async (_$, e) => ({ turnId: e.turnId }) as never);
  on("turn.complete", async (_$, e) => ({ text: e.answer }));
  return stops;
}

const band = ($: Engine, view: { agentId?: string }) =>
  $.ui.mount({
    plugin: "logic-fm",
    surface: "terminal",
    component: "AbovePrompt",
    props: { ...(PROPS as object), view } as never,
  });

test("a finished agent still listed is stopped at the first sweep, a running one is not", async ($, on) => {
  const stops = agents(on, [
    held("agent-held"),
    { ...held("agent-run"), status: "running", taskStatus: "running" },
  ]);
  const { clock, session, w } = await started($, on);

  await clock.advance(SWEEP_MS - 1_000);
  await clock.settle();
  expect(stops).toEqual([]);

  await clock.advance(1_000);
  await clock.settle();
  expect(stops).toEqual(["agent-held"]);
  // A toast and a kept notice for the person, a note for the model: each names
  // what was stopped and nothing else.
  const rows = session.appended().map((r) => r.message as { type: string; content: unknown });
  const about = rows.filter((m) => JSON.stringify(m.content).includes("task of agent-held"));
  expect(about.map((m) => m.type).sort()).toEqual(["system", "user"]);
  expect(JSON.stringify(about.find((m) => m.type === "user"))).toContain("agent-held (");
  expect(w.toasts.filter((t) => t.includes("task of agent-held"))).toHaveLength(1);
  expect([...texts(session), ...w.toasts].some((t) => t.includes("agent-run"))).toBe(false);

  // Nothing is left to stop, and nothing more is said.
  await clock.advance(SWEEP_MS);
  await clock.settle();
  expect(stops).toEqual(["agent-held"]);
  expect(session.appended()).toHaveLength(rows.length);
});

test("an agent whose turn ended lately waits for the next sweep", async ($, on) => {
  const stops = agents(on, [held("agent-held")]);
  const { clock } = await started($, on);

  await clock.advance(15 * 60_000);
  await $.turn.complete({
    agentId: "agent-held",
    turnId: "t1",
    answer: "done",
    durationMs: 1,
    isAborted: false,
    reason: "answer",
  } as never);
  await clock.advance(5 * 60_000);
  await clock.settle();
  expect(stops).toEqual([]);

  // A turn of its own starting just before a sweep holds it back again.
  await clock.advance(SWEEP_MS - 60_000);
  await $.turn.start({ agentId: "agent-held", turnId: "t2", text: "" } as never);
  await clock.advance(60_000);
  await clock.settle();
  expect(stops).toEqual([]);

  await clock.advance(SWEEP_MS);
  await clock.settle();
  expect(stops).toEqual(["agent-held"]);
});

test("the agent on screen is kept while the person looks and just after", async ($, on) => {
  const stops = agents(on, [held("agent-held")]);
  const { clock } = await started($, on);

  const looking = await band($, { agentId: "agent-held" });
  await clock.advance(SWEEP_MS);
  await clock.settle();
  expect(stops).toEqual([]);
  await looking.unmount();

  // Back on the main conversation a minute before the next sweep.
  await clock.advance(SWEEP_MS - 60_000);
  const main = await band($, {});
  await clock.advance(60_000);
  await clock.settle();
  expect(stops).toEqual([]);
  await main.unmount();

  await clock.advance(SWEEP_MS);
  await clock.settle();
  expect(stops).toEqual(["agent-held"]);
});

test("an external-runner is kept while a worker job runs", async ($, on) => {
  const stops = agents(on, [held(RUNNER.agentId, "logic-fm:external-runner")]);
  const { clock, w } = await started($, on);
  await $.tool.call({ tool: TOOL, task: "x", engine: "fake", ...RUNNER });
  const [job] = w.state.jobs;
  expect(job?.status).toBe("running");

  await clock.advance(SWEEP_MS);
  await clock.settle();
  expect(stops).toEqual([]);

  w.files.set(`${job?.dir}/exit`, "0\n");
  await clock.advance(SWEEP_MS);
  await clock.settle();
  expect(w.state.jobs[0]?.status).toBe("done");
  expect(stops).toEqual([RUNNER.agentId]);
});

test("a stop the engine refuses is not reported", async ($, on) => {
  const stops = agents(on, [held("agent-held")], { refuse: true });
  const { clock, session, w } = await started($, on);

  await clock.advance(SWEEP_MS);
  await clock.settle();
  expect(stops).toEqual(["agent-held"]);
  expect([...texts(session), ...w.toasts].some((t) => t.includes("agent-held"))).toBe(false);
});

test("/sweep reports the workers, and hands the report to the session unless quiet", async ($, on) => {
  const submitted = prompts(on);
  const { session } = await started($, on);
  const run = (args: string) =>
    $.command.run({ command: "sweep", args, origin: { kind: "composer" } } as never);
  // The report reaches the session as a prompt, or as a note when the engine drops the prompt.
  const asked = () => [...submitted, ...texts(session)].filter((t) => t.includes("/sweep found"));
  const quiet = await run("quiet");
  expect(String(quiet.text)).toContain(
    "Workers: 0 finished since the last sweep, 0 running, 0 stale"
  );
  expect(asked()).toHaveLength(0);
  const told = await run("");
  expect(String(told.text)).toContain("Workers: 0 finished");
  expect(asked()).toHaveLength(1);
  expect(asked()[0]).toContain("Workers: 0 finished");
});
