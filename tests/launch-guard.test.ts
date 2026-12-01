// The Bash guard that keeps agents from starting codex or agy without the
// logic-codex / logic-agy wrappers.
import { expect, test } from "bun:test";

import { launchDenial, rawLaunch } from "../plugins/logic-fm/hooks/launch-guard";

test("raw codex and agy launches are flagged, in every shell position", () => {
  const codex = [
    'codex exec -C /w "do it"',
    "codex",
    'codex "fix the bug"',
    "codex exec --dangerously-bypass-approvals-and-sandbox x",
    "codex exec -s read-only x",
    "codex exec resume 01a1 go",
    "/usr/local/bin/codex exec x",
    "~/.local/bin/codex.exe exec x",
    "cd /w && codex exec x",
    "true; codex exec x",
    "echo hi | codex exec -",
    "(codex exec x)",
    "OMSG_NAME=a codex exec x",
    "env OMSG_NAME=a codex exec x",
    "timeout 600 codex exec x",
    "timeout -k 5 600 codex exec x",
    "nohup codex exec x > out &",
    'echo "$(codex exec x)"',
    "echo `codex exec x`",
    "bash -c 'codex exec x'",
    'sh -c "cd /w && codex exec x"',
    "eval codex exec x",
    "npx codex exec x",
  ];
  for (const c of codex) expect({ c, found: rawLaunch(c) }).toEqual({ c, found: "codex" });
  const agy = [
    'agy -p "x" --output-format stream-json',
    "agy -p x --sandbox",
    "agy",
    "cd /w; timeout 300 agy -p x --mode plan",
  ];
  for (const c of agy) expect({ c, found: rawLaunch(c) }).toEqual({ c, found: "agy" });
});

test("the wrappers, info calls and mere mentions pass", () => {
  const ok = [
    'logic-codex exec -C /w "do it"',
    "logic-agy -p x",
    "bash /repo/plugins/logic-fm/bin/logic-codex exec x",
    "codex --version",
    "codex -V",
    "codex exec --help",
    "codex login status",
    "codex help exec",
    "agy --help",
    "agy --version",
    "agy models",
    "which codex agy",
    "command -v codex",
    "type agy",
    'git commit -m "Route codex exec through logic-codex; agy -p too"',
    "echo 'codex exec x'",
    "grep -rn 'codex' plugins",
    "rg agy src",
    "cat ~/.codex/config.toml",
    "ls",
  ];
  for (const c of ok) expect({ c, found: rawLaunch(c) }).toEqual({ c, found: null });
});

test("the denial names the wrapper and the external runner", () => {
  expect(launchDenial("codex")).toContain("logic-codex");
  expect(launchDenial("agy")).toContain("logic-agy");
  expect(launchDenial("agy")).toContain("external-runner");
});
