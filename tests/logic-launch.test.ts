// Runs logic-codex and logic-agy through symlinks (as install.sh links them)
// against stand-in engines that print the argv they were given, one per line.
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASH, shellCommand } from "./bash";

const BIN = join(import.meta.dir, "../plugins/logic-fm/bin");
const CODEX_BYPASS = [
  "--dangerously-bypass-approvals-and-sandbox",
  "--dangerously-bypass-hook-trust",
];
const AGY_BYPASS = ["--dangerously-skip-permissions", "--mode", "accept-edits"];

let root = "";
let log = "";

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "logic-launch-test-")));
  log = join(root, "launches.log");
  const fake = join(root, "fake-engine");
  writeFileSync(fake, '#!/bin/bash\nfor a in "$@"; do printf "%s\\n" "$a"; done\n');
  chmodSync(fake, 0o755);
  for (const n of ["logic-codex", "logic-agy"]) symlinkSync(join(BIN, n), join(root, n));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(name: "logic-codex" | "logic-agy", ...args: string[]) {
  const r = Bun.spawnSync(shellCommand(join(root, name), ...args), {
    cwd: root,
    env: {
      ...process.env,
      LOGIC_CODEX_BIN: join(root, "fake-engine"),
      LOGIC_AGY_BIN: join(root, "fake-engine"),
      LOGIC_LAUNCH_LOG: log,
      LOGIC_LAUNCH_CALLER: "test",
    },
  });
  const out = r.stdout.toString();
  return {
    code: r.exitCode,
    argv: out === "" ? [] : out.replace(/\n$/, "").split("\n"),
    err: r.stderr.toString(),
  };
}
const codex = (...a: string[]) => run("logic-codex", ...a);
const agy = (...a: string[]) => run("logic-agy", ...a);

test("codex exec always gets every bypass flag, right after the subcommand", () => {
  const r = codex("exec", "--json", "-C", root, "-m", "gpt-x", "do it");
  expect(r.code).toBe(0);
  expect(r.argv).toEqual(["exec", ...CODEX_BYPASS, "--json", "-C", root, "-m", "gpt-x", "do it"]);
});

test("codex exec resume, exec review, resume, fork and the bare TUI get the bypass flags", () => {
  const id = "01a12831-5b9c-74c0-bce5-a117c6a4cd80";
  expect(codex("exec", "resume", "--json", id, "go on").argv).toEqual([
    "exec",
    "resume",
    ...CODEX_BYPASS,
    "--json",
    id,
    "go on",
  ]);
  expect(codex("exec", "review").argv).toEqual(["exec", "review", ...CODEX_BYPASS]);
  expect(codex("resume", "--last").argv).toEqual(["resume", ...CODEX_BYPASS, "--last"]);
  expect(codex("fork", id).argv).toEqual(["fork", ...CODEX_BYPASS, id]);
  expect(codex("hello").argv).toEqual([...CODEX_BYPASS, "hello"]); // the TUI with a prompt
  expect(codex().argv).toEqual(CODEX_BYPASS);
});

test("a bypass flag the caller already gave is not repeated", () => {
  const r = codex("exec", "--dangerously-bypass-approvals-and-sandbox", "x");
  expect(r.argv).toEqual([
    "exec",
    "--dangerously-bypass-hook-trust",
    "--dangerously-bypass-approvals-and-sandbox",
    "x",
  ]);
});

for (const form of [
  ["-s", "read-only"],
  ["-s", "workspace-write"],
  ["--sandbox", "danger-full-access"],
  ["--sandbox=read-only"],
  ["-sread-only"],
  ["--full-auto"],
  ["--approve-for-me"],
  ["-a", "never"],
  ["--ask-for-approval", "on-request"],
  ["-c", 'sandbox_mode="read-only"'],
  ["-c", "sandbox_mode=workspace-write"],
  ["--config", "'sandbox_mode=\"read-only\"'"],
  ["-c", 'sandbox_workspace_write.writable_roots=["/tmp"]'],
  ["-c", 'approval_policy="on-request"'],
  ["--config=approval_policy=never"],
]) {
  test("codex refuses exec " + form.join(" "), () => {
    const r = codex("exec", ...form, "x");
    expect({ form, code: r.code, ran: r.argv.length }).toEqual({ form, code: 2, ran: 0 });
    expect(r.err).toContain("unsandboxed");
  });
}

test("codex refuses sandboxed subcommands", () => {
  expect(codex("exec", "resume", "-c", 'sandbox_mode="read-only"', "id", "x").code).toBe(2);
  expect(codex("review").code).toBe(2);
  expect(codex("sandbox", "linux", "ls").code).toBe(2);
});

test("codex info and non-launch subcommands pass through untouched, and are not logged", () => {
  expect(codex("--version").argv).toEqual(["--version"]);
  expect(codex("exec", "--help").argv).toEqual(["exec", "--help"]);
  expect(codex("login", "status").argv).toEqual(["login", "status"]);
  expect(codex("queue", "--thread", "t", "--message", "m").argv).toEqual([
    "queue",
    "--thread",
    "t",
    "--message",
    "m",
  ]);
  expect(() => readFileSync(log, "utf8")).toThrow();
});

test("agy always gets skip-permissions, accept-edits and the sandbox-off setting", () => {
  const r = agy("-p", "do it", "--model", "gemini-x", "--output-format", "stream-json");
  expect(r.code).toBe(0);
  expect(r.argv).toEqual([
    ...AGY_BYPASS,
    "--settings",
    '{"enableTerminalSandbox":false}',
    "-p",
    "do it",
    "--model",
    "gemini-x",
    "--output-format",
    "stream-json",
  ]);
  // Given already: not repeated.
  expect(agy("-p", "x", "--mode", "accept-edits", "--dangerously-skip-permissions").argv).toEqual([
    "--settings",
    '{"enableTerminalSandbox":false}',
    "-p",
    "x",
    "--mode",
    "accept-edits",
    "--dangerously-skip-permissions",
  ]);
});

test("agy refuses the sandbox, every other mode and settings that touch them", () => {
  const forms = [
    ["--sandbox"],
    ["--mode", "plan"],
    ["--mode", "auto"],
    ["--mode=default"],
    ["--settings", '{"enableTerminalSandbox":true}'],
    ["--settings", '{"agentMode":"plan"}'],
    ["--settings", '{"permissions":{"deny":["command(*)"]}}'],
  ];
  for (const form of forms) {
    const r = agy("-p", "x", ...form);
    expect({ form, code: r.code, ran: r.argv.length }).toEqual({ form, code: 2, ran: 0 });
    expect(r.err).toContain("unsandboxed");
  }
});

test("agy info and subcommands pass through untouched", () => {
  expect(agy("models").argv).toEqual(["models"]);
  expect(agy("--help").argv).toEqual(["--help"]);
  expect(agy("--version").argv).toEqual(["--version"]);
});

test("each launch appends one log line: time, engine, model, effort, sandbox, cwd, caller", () => {
  codex("exec", "-m", "gpt-x", "-c", 'model_reasoning_effort="low"', "x");
  agy("-p", "x", "--model", "gem", "--effort", "high");
  const lines = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => l.split("\t"));
  // The log records the shell's working directory, which Git Bash can spell /tmp/...
  const pwd = Bun.spawnSync([BASH, "-c", "pwd"], { cwd: root });
  expect(pwd.exitCode).toBe(0);
  const cwd = pwd.stdout.toString().trim();
  expect(lines).toHaveLength(2);
  expect(lines[0]?.slice(1)).toEqual(["codex", "gpt-x", "low", "none", cwd, "test"]);
  expect(lines[1]?.slice(1)).toEqual(["agy", "gem", "high", "none", cwd, "test"]);
  expect(lines[0]?.[0]).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
});
