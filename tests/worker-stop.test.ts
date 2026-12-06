// Exercise the same Bash process namespace as the runner, including Git Bash
// where a POSIX PID differs from Bun's native Windows PID.
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const WINDOWS = process.platform === "win32";
const BASH = WINDOWS
  ? join(process.env.ProgramFiles ?? "C:/Program Files", "Git/bin/bash.exe")
  : "bash";
const PLUGIN = join(import.meta.dir, "../plugins/logic-fm");
const RUN = join(PLUGIN, "hooks/run-worker.sh");
const WATCH = join(PLUGIN, "hooks/watch-worker.sh");
const STOP = join(PLUGIN, "bin/logic-fm-stop");
const id = () => randomUUID().slice(0, 8);
const native = (s: string) => s.replaceAll("\\", "/");
const slash = (s: string) => native(s).replace(/^([A-Za-z]):\//, (_, d) => `/${d.toLowerCase()}/`);

function command(...args: string[]) {
  const r = Bun.spawnSync(args);
  if (r.exitCode !== 0) throw Error(`${args[0]} exit ${r.exitCode}: ${r.stderr}`);
  return r.stdout.toString().trim();
}

async function until(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await Bun.sleep(25);
  }
  throw Error("timed out waiting for worker");
}

let root: string;
let job: string;
let cwd: string;
let session: string | undefined;
let runner: ReturnType<typeof launch> | undefined;

function launch(path = native(job), env: Record<string, string> = {}) {
  return Bun.spawn([BASH, RUN, path], {
    env: {
      ...process.env,
      ...env,
      LOGIC_AGY_BIN: native(join(root, "test-engine")),
      LOGIC_LAUNCH_LOG: native(join(root, "launches")),
      TEST_ENGINE: native(join(root, "engine.ts")),
      TEST_BUN: native(process.execPath),
      HEARTBEAT: native(join(root, "heartbeat")),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
}

function prepare() {
  mkdirSync(job);
  writeFileSync(join(job, "task.txt"), "Run this fixture\n");
  writeFileSync(join(job, "params"), `agy\n${native(cwd)}\n20\n`);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "worker stop 'test-"));
  job = join(root, "job output");
  cwd = join(root, "working copy");
  mkdirSync(cwd);
  prepare();
  // Native engines may have native grandchildren on Windows. Keep one alive
  // through TERM, even after its engine exits, to exercise group escalation.
  writeFileSync(join(root, "test-engine"), '#!/bin/bash\nexec "$TEST_BUN" "$TEST_ENGINE"\n', {
    mode: 0o755,
  });
  writeFileSync(
    join(root, "engine.ts"),
    `
    const child = Bun.spawn([process.execPath, "-e", \`
      process.on("SIGTERM", () => {});
      const { appendFileSync } = require("node:fs");
      setInterval(() => appendFileSync(process.env.HEARTBEAT, "."), 30);
    \`], { stdout: "ignore", stderr: "ignore" });
    console.log(JSON.stringify({ step_update: { step_index: 4, step_type: "agent_response", text_delta: "Last progress" } }));
    await child.exited;
  `
  );
});

afterEach(async () => {
  try {
    if (runner && !existsSync(join(job, "exit")) && existsSync(join(job, "runner.pid"))) {
      command(BASH, STOP, native(job));
    }
    if (runner) await runner.exited;
  } finally {
    if (session) rmSync(session, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
    runner = undefined;
    session = undefined;
  }
});

async function start(path?: string) {
  runner = launch(path);
  await until(() => existsSync(join(root, "heartbeat")));
  return runner;
}

function signal(name: string) {
  const pid = readFileSync(join(job, "runner.pid"), "utf8").split(" ")[0];
  command(BASH, "-c", 'kill -s "$1" "$2"', "_", name, pid);
}

async function stopped() {
  const beat = join(root, "heartbeat");
  const size = statSync(beat).size;
  await Bun.sleep(250);
  expect(statSync(beat).size).toBe(size);
}

test.each([
  ["TERM", 143],
  ["INT", 130],
  ["HUP", 129],
] as const)(
  "%s to run-worker cleans up descendants before publishing exit %i",
  async (name, code) => {
    const p = await start();
    signal(name);
    await p.exited;
    expect(readFileSync(join(job, "exit"), "utf8").trim()).toBe(String(code));
    expect((await new Response(p.stdout).text()).trim()).toBe(`(no final message; exit ${code})`);
    await stopped();
  }
);

test("a shell setup error before launch still publishes exit", async () => {
  mkdirSync(join(job, "stream.jsonl")); // opening stdout fails under set -e
  runner = launch();
  const rc = await runner.exited;
  expect(rc).not.toBe(0);
  expect(readFileSync(join(job, "exit"), "utf8")).toBe(`${rc}\n`);
});

function checkout() {
  command("git", "-C", cwd, "init", "-q");
  command(
    "git",
    "-C",
    cwd,
    "-c",
    "user.name=Stop Test",
    "-c",
    "user.email=stop@example.test",
    "commit",
    "--allow-empty",
    "--no-gpg-sign",
    "-qm",
    "base"
  );
  writeFileSync(join(cwd, "work in progress"), "keep\n");
  return command("git", "-C", cwd, "rev-parse", "HEAD");
}

for (const form of WINDOWS ? ["id", "drive", "slash"] : ["id", "directory"]) {
  test(`stop by ${form} terminates the job and reports its dirty worktree`, async () => {
    const head = checkout();
    let arg = native(job);
    if (form === "id") {
      session = command(
        BASH,
        "-c",
        'mkdir -p /tmp/logic-fm/workers && cd "$(mktemp -d /tmp/logic-fm/workers/stop-test.XXXXXXXX)" && { pwd -W 2>/dev/null || pwd; }'
      );
      arg = id();
      job = join(session, arg);
      prepare();
    } else if (form === "slash") {
      arg = slash(job);
      writeFileSync(join(job, "params"), `agy\n${slash(cwd)}\n20\n`);
    }
    const p = await start(form === "slash" ? slash(job) : native(job));
    const result = command(BASH, STOP, arg);
    expect(result).toContain(`HEAD: ${head}\nChanged paths: 1\nDONE exit 143`);
    expect(command(BASH, STOP, arg)).toBe(result);
    await p.exited;
    await stopped();
  });
}

test("Watch detects a killed runner and stop cleans up its orphaned group", async () => {
  const head = checkout();
  const p = await start();
  expect(command(BASH, WATCH, native(job), "0")).toContain("UPDATE:");
  signal("KILL");
  await p.exited;
  expect(existsSync(join(job, "exit"))).toBe(false);
  const report = command(BASH, WATCH, native(job), "0");
  expect(report).toContain("Last progress");
  expect(report).toContain(`HEAD: ${head}\nChanged paths: 1\nSTALE: runner is gone`);
  expect(command(BASH, STOP, native(job))).toContain("DONE exit 143");
  await stopped();
});

test("stop preserves a naturally finished job", async () => {
  writeFileSync(join(job, "params"), `fake\n${native(cwd)}\n10\n`);
  writeFileSync(join(job, "task.txt"), "steps=0");
  runner = launch();
  expect(await runner.exited).toBe(0);
  expect(command(BASH, STOP, native(job))).toContain("DONE exit 0");
  expect(readFileSync(join(job, "last.txt"), "utf8")).toBe("fake worker finished: steps=0\n");
});

test("a stale job cannot signal a new runner or worker with a reused PID", async () => {
  const p = await start();
  const stale = join(root, "stale");
  mkdirSync(stale);
  writeFileSync(join(stale, "params"), `agy\n${native(cwd)}\n20\n`);
  for (const file of ["runner.pid", "worker.pgid"]) {
    const pid = readFileSync(join(job, file), "utf8").split(" ")[0];
    writeFileSync(join(stale, file), `${pid} older-start\n`);
  }
  expect(command(BASH, STOP, native(stale))).toContain("DONE exit");
  expect(existsSync(join(job, "exit"))).toBe(false);
  const beat = join(root, "heartbeat");
  const before = statSync(beat).size;
  await until(() => statSync(beat).size > before);
  command(BASH, STOP, native(job));
  await p.exited;
});

test("concurrent stop calls agree on the terminal status", async () => {
  const p = await start();
  const stop = () => Bun.spawn([BASH, STOP, native(job)], { stdout: "pipe", stderr: "pipe" });
  const calls = [stop(), stop()];
  for (const call of calls) {
    expect(await call.exited).toBe(0);
    expect(await new Response(call.stdout).text()).toContain("DONE exit 143");
  }
  await p.exited;
  await stopped();
});

test("stopping during group publication cannot leave an unrecorded worker running", async () => {
  const gate = join(root, "gate");
  mkdirSync(gate);
  // Pause the actual atomic rename. An already forked mv can finish even
  // after its launching shell receives SIGKILL.
  writeFileSync(
    join(gate, "mv"),
    `#!/bin/bash
if [[ \${!#} == */worker.pgid ]]; then
  touch "$TEST_GATE/paused"
  while [ ! -f "$TEST_GATE/release" ]; do sleep 0.05; done
fi
exec /usr/bin/mv "$@"
`,
    { mode: 0o755 }
  );
  const init = join(root, "bash-env");
  writeFileSync(init, 'export PATH="$(cd -- "$TEST_GATE" && pwd):$PATH"\n');
  runner = launch(native(job), {
    BASH_ENV: native(init),
    TEST_GATE: native(gate),
  });
  try {
    await until(() => existsSync(join(gate, "paused")));
    signal("KILL");
    expect(command(BASH, STOP, native(job))).toContain("DONE exit");
  } finally {
    writeFileSync(join(gate, "release"), "");
  }
  await runner.exited;
  await until(() => existsSync(join(job, "worker.pgid")));
  await Bun.sleep(300);
  expect(existsSync(join(root, "heartbeat"))).toBe(false);
});

test.skipIf(!WINDOWS)("the Git Bash group identity survives exec into timeout", () => {
  const probe = join(root, "identity.sh");
  writeFileSync(
    probe,
    `#!/bin/bash
set -e
source "$1"
if [ "$3" = launch ]; then
  record_process "$2" "$$"
  sleep 1.1
  exec timeout 5 bash "$0" "$1" "$2" check
fi
read -r leader started < "$2"
same_process "$leader" "$started"
`
  );
  command(
    BASH,
    native(probe),
    native(join(PLUGIN, "hooks/worker-job.sh")),
    native(join(root, "identity")),
    "launch"
  );
});
