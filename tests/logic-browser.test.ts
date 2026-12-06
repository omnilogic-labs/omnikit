// Runs bin/logic-browser against a stand-in agent-browser that records the
// argv it was given, to check `fill-env`: fill a field from a dotenv-style file.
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

const SCRIPT = join(import.meta.dir, "../plugins/logic-fm/bin/logic-browser");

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
      'for a in "$@"; do printf "%s\\n" "$a"; done > "$FAKE_LOG"\necho "Done"\n'
  );
  chmodSync(join(bin, "agent-browser"), 0o755);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(...args: string[]) {
  const r = Bun.spawnSync([join(root, "bin/logic-browser"), ...args], {
    cwd: root,
    env: { ...process.env, FAKE_LOG: log, TMPDIR: root },
  });
  return {
    code: r.exitCode,
    out: r.stdout.toString() + r.stderr.toString(),
    argv: existsSync(log) ? readFileSync(log, "utf8").replace(/\n$/, "").split("\n") : null,
  };
}

test("fill-env fills the ref with the key's value, after --, and never prints it", () => {
  const cases: [string, string, string][] = [
    ['ADMIN_PASSWORD="s3cret pass"\n', "ADMIN_PASSWORD", "s3cret pass"],
    ["ADMIN_PASSWORD='it\"s=ok'\n", "ADMIN_PASSWORD", 'it"s=ok'],
    ["ADMIN_EMAIL=admin@example.com   # the seeded admin\n", "ADMIN_EMAIL", "admin@example.com"],
    ['export  TOKEN = "a b"  # note\r\n', "TOKEN", "a b"],
    ["PW=first\nOTHER=x\nPW=--last#1\n", "PW", "--last#1"],
    ["PWX=wrong\n  PW=right", "PW", "right"],
    ["URL=postgres://u:p@h/db?x=1&y='2'\r\n", "URL", "postgres://u:p@h/db?x=1&y='2'"],
  ];
  for (const [file, key, value] of cases) {
    rmSync(log, { force: true });
    writeFileSync(env, file);
    const r = run("fill-env", "@e6", env, key);
    expect({ file, code: r.code, argv: r.argv }).toEqual({
      file,
      code: 0,
      argv: ["--headed", "false", "fill", "@e6", "--", value],
    });
    expect(r.out).not.toContain(value);
  }
});

test("fill-env keeps global flags on either side of it", () => {
  writeFileSync(env, "PW=secret-1\n");
  expect(run("--session", "buddy", "fill-env", "@e6", env, "PW").argv).toEqual([
    "--headed",
    "false",
    "--session",
    "buddy",
    "fill",
    "@e6",
    "--",
    "secret-1",
  ]);
  expect(run("fill-env", "@e6", env, "PW", "--session", "buddy").argv).toEqual([
    "--headed",
    "false",
    "fill",
    "@e6",
    "--session",
    "buddy",
    "--",
    "secret-1",
  ]);
});

test("fill-env stops without calling the browser when it cannot give a value", () => {
  writeFileSync(env, "PW=secret-1\nEMPTY=\nQUOTED_EMPTY=''\n");
  const refused: [string[], number, string][] = [
    [["fill-env", "@e6", env, "MISSING"], 1, "no MISSING= line"],
    [["fill-env", "@e6", env, "EMPTY"], 1, "EMPTY empty"],
    [["fill-env", "@e6", env, "QUOTED_EMPTY"], 1, "QUOTED_EMPTY empty"],
    [["fill-env", "@e6", join(root, "nope.env"), "PW"], 1, "cannot read"],
    [["fill-env", "@e6", root, "PW"], 1, "cannot read"],
    [["fill-env", "@e6", env], 2, "usage"],
    [["fill-env", "@e6", env, "not a key"], 2, "usage"],
  ];
  for (const [args, code, says] of refused) {
    const r = run(...args);
    expect({ args, code: r.code, argv: r.argv }).toEqual({ args, code, argv: null });
    expect(r.out).toContain(says);
    expect(r.out).not.toContain("secret-1");
  }
});

test("other commands pass through as before", () => {
  expect(run("fill", "@e3", "fill-env is just text here").argv).toEqual([
    "--headed",
    "false",
    "fill",
    "@e3",
    "fill-env is just text here",
  ]);
  expect(run("fill", "@e3", "--", "fill-env").argv).toEqual([
    "--headed",
    "false",
    "fill",
    "@e3",
    "--",
    "fill-env",
  ]);
  expect(run("open", "http://localhost:1").argv).toEqual([
    "--headed",
    "false",
    "open",
    "http://localhost:1",
  ]);
});
