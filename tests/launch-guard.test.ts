// The Bash guard that keeps agents from starting codex or agy without the
// logic-codex / logic-agy wrappers.
import { expect, test } from "bun:test";

import {
  headedDenial,
  headedLaunch,
  launchDenial,
  liftHeredocs,
  rawLaunch,
} from "../plugins/logic-fm/hooks/launch-guard";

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
    "for i in 1 2; do codex exec x; done",
    "if codex exec x; then echo ok; fi",
    "ls || ! codex exec x",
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
    "for tool in codex agy; do command -v $tool; done",
    "echo ${codex} ${AGY_HOME}/agy",
    "ls",
  ];
  for (const c of ok) expect({ c, found: rawLaunch(c) }).toEqual({ c, found: null });
});

test("the denial names the wrapper and the external runner", () => {
  expect(launchDenial("codex")).toContain("logic-codex");
  expect(launchDenial("agy")).toContain("logic-agy");
  expect(launchDenial("agy")).toContain("external-runner");
});

test("headed browser launches are denied, headless ones allowed", () => {
  const headed = [
    "AGENT_BROWSER_HEADED=1 logic-browser open http://x",
    "AGENT_BROWSER_HEADED=true agent-browser open x",
    "export AGENT_BROWSER_HEADED=1 && logic-browser open x",
    "export AGENT_BROWSER_HEADED=yes; logic-browser open x",
    "env AGENT_BROWSER_HEADED=1 logic-browser open x",
    "bash -c 'AGENT_BROWSER_HEADED=1 logic-browser open x'",
    "logic-browser --headed open x",
    "logic-browser open x --headed",
    "agent-browser --headed=true open x",
    "npx agent-browser --headed open x",
    "~/.local/bin/logic-browser --session s --headed open x",
    "chrome https://x",
    "google-chrome --remote-debugging-port=9222",
    "/usr/bin/chromium --user-data-dir=/tmp/p",
    "cd /w && chromium-browser x",
  ];
  for (const c of headed) expect({ c, headed: headedLaunch(c) }).toEqual({ c, headed: true });
  const ok = [
    "logic-browser open http://x",
    "agent-browser --session s snapshot -i",
    "logic-browser --headed false open x",
    "AGENT_BROWSER_HEADED=0 logic-browser open x",
    "export AGENT_BROWSER_HEADED=false",
    "unset AGENT_BROWSER_HEADED",
    "chrome --headless=new --remote-debugging-port=9222 x",
    "google-chrome --headless --disable-gpu x",
    "chromium --version",
    "which google-chrome",
    "pgrep chrome",
    'git commit -m "never set AGENT_BROWSER_HEADED=1 or pass --headed"',
    "echo 'logic-browser --headed open x'",
    "grep -rn headed plugins",
    "ls",
  ];
  for (const c of ok) expect({ c, headed: headedLaunch(c) }).toEqual({ c, headed: false });
  expect(headedDenial).toContain("swiftshader");
  expect(headedDenial).toContain("headless");
});

test("a heredoc body is data unless it feeds a shell, and a comment is never a command", () => {
  const data = [
    // These were denied before: prose and scripts written to a file through a heredoc.
    "cat > README.md <<'EOF'\nDenies a raw `codex` or `agy` launch.\ncodex exec x\nEOF",
    "cat > shot.mjs <<'EOF'\nimport { chromium } from 'playwright';\nconst b = await chromium.launch();\nEOF\nnode shot.mjs",
    "python3 - <<'PY'\nprint('agy -p x; chromium')\nPY",
    "cat > notes.md <<END-NOTES\ncodex exec x\nEND-NOTES",
    "cat <<EOF | tee plan.md\nagy -p x\nEOF",
    "ls # codex exec x; chromium\ncat f",
  ];
  for (const c of data) {
    expect({ c, raw: rawLaunch(c), headed: headedLaunch(c) }).toEqual({
      c,
      raw: null,
      headed: false,
    });
  }
  // A heredoc that feeds a shell is a script, and what follows any heredoc is the command again.
  expect(rawLaunch("bash <<'EOF'\ncd /w && codex exec x\nEOF")).toBe("codex");
  expect(rawLaunch("sh -s <<EOF\nagy -p x\nEOF")).toBe("agy");
  expect(rawLaunch("cat > n.md <<'EOF'\nnote\nEOF\ncodex exec x")).toBe("codex");
  expect(rawLaunch("echo hi # it's a note\ncodex exec x")).toBe("codex");
  expect(headedLaunch("bash <<EOF\nAGENT_BROWSER_HEADED=1 logic-browser open x\nEOF")).toBe(true);
  expect(headedLaunch("cat > n.md <<'EOF'\nnote\nEOF\nchromium https://x")).toBe(true);
});

test("heredoc bodies are lifted in order, and only real heredocs", () => {
  const bodies: string[] = [];
  const text = liftHeredocs(
    "cat <<EOF > a; cat <<-'X.Y' > b\none\nEOF\n\ttwo\n\tX.Y\nls # done",
    bodies
  );
  expect(bodies).toEqual(["one", "\ttwo"]);
  expect(text.split("\n")).toHaveLength(2);
  expect(text.endsWith("\nls ")).toBe(true);
  const open: string[] = [];
  liftHeredocs("cat <<EOF\nnever\nclosed", open);
  expect(open).toEqual(["never\nclosed"]);
  for (const c of [
    "echo $((1 << 2))\nls",
    "grep x <<< hi\nls",
    "echo 'a <<EOF'\nls",
    "(( x << 2 ))\nls",
  ]) {
    const none: string[] = [];
    expect(liftHeredocs(c, none)).toBe(c);
    expect(none).toEqual([]);
  }
});
