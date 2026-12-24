// Runs bin/logic-browser against a stand-in agent-browser that records the
// argv and stdin it was given, to check `fill-env`: fill a field from a
// dotenv-style file without the value reaching an argument, a trace or the output.
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASH, shellCommand } from "./bash";

const SCRIPT = join(import.meta.dir, "../plugins/logic-fm/bin/logic-browser");
const BATCH = ["batch", "--bail", "--omit-command"];

let root = "";
let log = "";
let env = "";

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "logic-browser-test-")));
  log = join(root, "argv.log");
  env = join(root, "app.env");
  // The wrapper looks for the binary beside its own skill folder.
  mkdirSync(join(root, "bin"));
  copyFileSync(SCRIPT, join(root, "bin/logic-browser"));
  chmodSync(join(root, "bin/logic-browser"), 0o755);
  const bin = join(root, "skills/logic-browser/node_modules/.bin");
  mkdirSync(bin, { recursive: true });
  // No help text, so the wrapper's flag guard cannot learn the flags and stands aside.
  writeFileSync(
    join(bin, "agent-browser"),
    '#!/bin/bash\nfor a in "$@"; do [ "$a" = --help ] && exit 0; done\n' +
      'for a in "$@"; do printf "%s\\n" "$a"; done > "$FAKE_LOG"\n' +
      'cat > "$FAKE_LOG.stdin"\necho "Done"\nexit "${FAKE_EXIT:-0}"\n'
  );
  chmodSync(join(bin, "agent-browser"), 0o755);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(args: string[], extra: Record<string, string> = {}, shell: string[] = []) {
  const command = [...shell, join(root, "bin/logic-browser"), ...args];
  const r = Bun.spawnSync(shellCommand(...command), {
    cwd: root,
    env: { ...process.env, FAKE_LOG: log, TMPDIR: root, ...extra },
  });
  const argv = existsSync(log) ? readFileSync(log, "utf8").replace(/\n$/, "").split("\n") : null;
  const stdin = existsSync(log + ".stdin") ? readFileSync(log + ".stdin", "utf8") : "";
  return {
    code: r.exitCode,
    out: r.stdout.toString(),
    err: r.stderr.toString(),
    argv,
    // The command list the CLI was sent, when there was one.
    sent: stdin === "" ? null : (JSON.parse(stdin) as string[][]),
  };
}

const envCases: [string, string, string][] = [
  ['ADMIN_PASSWORD="s3cret pass"\n', "ADMIN_PASSWORD", "s3cret pass"],
  ["ADMIN_PASSWORD='it\"s=ok\\now'\n", "ADMIN_PASSWORD", 'it"s=ok\\now'],
  ["ADMIN_EMAIL=admin@example.com   # the seeded admin\n", "ADMIN_EMAIL", "admin@example.com"],
  ['export  TOKEN = "a b"  # note\r\n', "TOKEN", "a b"],
  ["PW=first\nOTHER=x\nPW=--last#1\n", "PW", "--last#1"],
  ["PWX=wrong\n  PW=right", "PW", "right"],
  ["URL=postgres://u:p@h/db?x=1&y='2'\r\n", "URL", "postgres://u:p@h/db?x=1&y='2'"],
  ['PW="tab\there $HOME `id` é✓"\n', "PW", "tab\there $HOME `id` é✓"],
];
test.each(envCases)("fill-env case %# sends the value only on stdin", (file, key, value) => {
  writeFileSync(env, file);
  const r = run(["fill-env", "@e6", env, key]);
  expect({ file, code: r.code, argv: r.argv, sent: r.sent }).toEqual({
    file,
    code: 0,
    argv: ["--headed", "false", ...BATCH],
    sent: [["fill", "@e6", value]],
  });
  expect(r.out + r.err).not.toContain(value);
});

test("fill-env keeps the value out of a shell trace", () => {
  writeFileSync(env, 'PW="tr4ce-canary"\n');
  const traced = run(["fill-env", "@e6", env, "PW"], {}, [BASH, "-x"]);
  expect(traced.sent).toEqual([["fill", "@e6", "tr4ce-canary"]]);
  // The shell did trace, up to the point where fill-env switches it off.
  expect(traced.err.startsWith("+ ")).toBe(true);
  expect(traced.err).not.toContain("tr4ce-canary");
  const inherited = run(["fill-env", "@e6", env, "PW"], { SHELLOPTS: "xtrace" });
  expect(inherited.sent).toEqual([["fill", "@e6", "tr4ce-canary"]]);
  expect(inherited.out + inherited.err).not.toContain("tr4ce-canary");
});

test("fill-env keeps global flags on either side of it, and returns the CLI's exit code", () => {
  writeFileSync(env, "PW=secret-1\n");
  const before = run(["--session", "buddy", "fill-env", "@e6", env, "PW"]);
  expect(before.argv).toEqual(["--headed", "false", "--session", "buddy", ...BATCH]);
  const after = run(["fill-env", "@e6", env, "PW", "--session", "buddy", "--json"]);
  expect(after.argv).toEqual(["--headed", "false", ...BATCH, "--session", "buddy", "--json"]);
  expect(after.sent).toEqual([["fill", "@e6", "secret-1"]]);
  expect(run(["fill-env", "@e6", env, "PW"], { FAKE_EXIT: "1" }).code).toBe(1);
});

test("fill-env stops without calling the browser when it cannot give a value", () => {
  writeFileSync(env, "PW=secret-1\nEMPTY=\nQUOTED_EMPTY=''\n");
  const refused: [string[], number][] = [
    [["fill-env", "@e6", env, "MISSING"], 1],
    [["fill-env", "@e6", env, "EMPTY"], 1],
    [["fill-env", "@e6", env, "QUOTED_EMPTY"], 1],
    [["fill-env", "@e6", join(root, "nope.env"), "PW"], 1],
    [["fill-env", "@e6", root, "PW"], 1],
    [["fill-env", "@e6", env], 2],
    [["fill-env", "@e6", env, "not a key"], 2],
  ];
  for (const [args, code] of refused) {
    const r = run(args);
    expect({ args, code: r.code, argv: r.argv }).toEqual({ args, code, argv: null });
    expect(r.err).not.toBe("");
    expect(r.out + r.err).not.toContain("secret-1");
  }
});

test("other commands pass through as before", () => {
  expect(run(["fill", "@e3", "fill-env is just text here"]).argv).toEqual([
    "--headed",
    "false",
    "fill",
    "@e3",
    "fill-env is just text here",
  ]);
  expect(run(["fill", "@e3", "--", "fill-env"]).argv).toEqual([
    "--headed",
    "false",
    "fill",
    "@e3",
    "--",
    "fill-env",
  ]);
  expect(run(["open", "http://localhost:1"]).argv).toEqual([
    "--headed",
    "false",
    "open",
    "http://localhost:1",
  ]);
});

test("browser arguments from the config file are kept", () => {
  writeFileSync(
    join(root, "skills/logic-browser/node_modules/.bin/agent-browser"),
    '#!/bin/bash\nfor a in "$@"; do [ "$a" = --help ] && exit 0; done\necho "$AGENT_BROWSER_ARGS"\n'
  );
  const config = join(root, "config.json");
  writeFileSync(config, '{\n  "args": "--no-sandbox"\n}\n');
  const extra = { AGENT_BROWSER_CONFIG: config, AGENT_BROWSER_ARGS: "" };
  expect(run(["open", "x"], extra).out).toStartWith("--no-sandbox,--blink-settings=");
  extra.AGENT_BROWSER_ARGS = "--mute-audio";
  expect(run(["open", "x"], extra).out).toStartWith("--mute-audio,--blink-settings=");
});
