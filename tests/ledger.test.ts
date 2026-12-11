// Runs the coordinator's ledger helper against a stub gh. No real GitHub repo is touched.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { BASH } from "./bash";

// Each ledger call starts a dozen processes, which is slow on Windows.
setDefaultTimeout(120_000);

const LEDGER = join(import.meta.dir, "../src/skills/coordinator/scripts/ledger");
const WINDOWS = process.platform === "win32";

// The stub keeps its state in $STUB: issues.json (open issues), status.json (graphql
// status data), calls.log (one line per gh call), body.md (every issue's body, when
// present) and edit.md (the body the last `issue edit` wrote). `--jq` is applied with
// the real jq.
const STUB_GH = `#!/bin/bash
echo "$*" >> "$STUB/calls.log"
jq_arg() { while [ $# -gt 0 ]; do [ "$1" = --jq ] && { echo "$2"; return; }; shift; done; }
J="$(jq_arg "$@")"
out() { if [ -n "$J" ]; then jq -r "$J" | tr -d '\\r'; else cat; fi; }
case "$1 $2" in
  "auth token") echo token ;;
  "api rate_limit")
    if [ -n "$STUB_OFFLINE" ]; then echo "dial tcp: no route to host" >&2; exit 1; fi
    echo '{"resources":{"core":{"remaining":4999},"graphql":{"remaining":4998}}}' | out ;;
  "issue list") if [ -n "$STUB_LAG" ]; then echo '[]' | out; else out < "$STUB/issues.json"; fi ;;
  "issue create")
    [ -z "$STUB_OFFLINE" ] || { echo "dial tcp: no route to host" >&2; exit 1; }
    n=$(( $(jq length "$STUB/issues.json" | tr -d '\\r') + 100 ))
    t=""; while [ $# -gt 0 ]; do [ "$1" = --title ] && t="$2"; shift; done
    jq --arg t "$t" --argjson n $n '. + [{number: $n, title: $t, body: ""}]' "$STUB/issues.json" > "$STUB/i.tmp" && mv "$STUB/i.tmp" "$STUB/issues.json"
    echo "https://github.com/o/r/issues/$n" ;;
  "issue view")
    B="<!-- ledger:rulings -->
<!-- /ledger:rulings -->"
    [ ! -f "$STUB/body.md" ] || B="$(cat "$STUB/body.md")"
    jq --argjson n "$3" --arg b "$B" '(map(select(.number == $n))[0] // {}) as $i | {id: ("ID" + ($n | tostring)), state: "OPEN", title: ($i.title // ""), body: $b}' "$STUB/issues.json" | out ;;
  "issue edit")
    while [ $# -gt 0 ] && [ "$1" != --body-file ]; do shift; done
    [ $# -eq 0 ] || cat -- "$2" > "$STUB/edit.md" ;;
  "issue comment")
    [ -z "$STUB_OFFLINE" ] || { echo "dial tcp: no route to host" >&2; exit 1; }
    [ -z "$STUB_COMMENT_FAIL" ] || { echo "comment denied" >&2; exit 1; }
    while [ $# -gt 0 ] && [ "$1" != --body-file ]; do shift; done
    cat -- "$2" > "$STUB/comment.md" || exit 1
    echo "https://github.com/o/r/issues/1#c" ;;
  "api graphql")
    n="$(printf '%s\\n' "$*" | sed -n 's/.* n=\\([0-9]*\\) .*/\\1/p' | head -n 1)"
    if [[ "$*" == *"query children"* ]] && [ -f "$STUB/children-$n.json" ]; then out < "$STUB/children-$n.json"
    elif [[ "$*" == *"query goalTree"* ]] && [ -f "$STUB/tree.json" ]; then out < "$STUB/tree.json"
    elif [[ "$*" == *"issues(first: 10"* ]]; then out < "$STUB/status.json"
    elif [[ "$*" == *'$c: Int!'* ]] && [ -f "$STUB/issue-$n.json" ]; then out < "$STUB/issue-$n.json"
    elif [[ "$*" == *'$c: Int!'* ]]; then out < "$STUB/issue.json"
    elif [[ "$*" == *updatedAt* ]]; then out < "$STUB/tasks.json"
    else echo '{"data":{"repository":{"issue":{"subIssues":{"nodes":[]}}}}}' | out; fi ;;
  "label list") ;;
  "api repos/"*) c="$STUB/comment-\${2##*/}.txt"; [ ! -f "$c" ] || jq -Rs '{body: .}' < "$c" | out ;;
esac
exit 0
`;

let root = "";
let stub = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ledger-test-"));
  stub = join(root, "stub");
  mkdirSync(join(stub, "bin"), { recursive: true });
  writeFileSync(join(stub, "bin/gh"), STUB_GH);
  chmodSync(join(stub, "bin/gh"), 0o755);
  writeFileSync(join(stub, "issues.json"), "[]");
  const repo = join(root, "repo");
  mkdirSync(join(repo, ".agents"), { recursive: true });
  writeFileSync(join(repo, ".agents/coordinator.md"), "- Ledger: github\n- Ledger repo: o/r\n");
  Bun.spawnSync(["git", "init", "-q", repo]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function ledger(args: string[], stdin = "", extra: Record<string, string> = {}) {
  const p = Bun.spawnSync([BASH, LEDGER, ...args], {
    cwd: join(root, "repo"),
    stdin: new TextEncoder().encode(stdin),
    env: {
      ...process.env,
      PATH: `${join(stub, "bin")}${delimiter}${process.env.PATH}`,
      STUB: stub,
      LEDGER_THROTTLE: "0",
      ...(WINDOWS ? { MSYS_NO_PATHCONV: "1", MSYS2_ARG_CONV_EXCL: "*" } : {}),
      ...extra,
    },
  });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}
const calls = () => readFileSync(join(stub, "calls.log"), "utf8").split("\n");
const creates = () => calls().filter((c) => c.startsWith("issue create"));
const comments = () => calls().filter((c) => c.startsWith("issue comment"));
const commentBody = () => readFileSync(join(stub, "comment.md"), "utf8");
const edits = () => calls().filter((c) => c.startsWith("issue edit"));
const editedBody = () => readFileSync(join(stub, "edit.md"), "utf8");

const PLAN = (fields: string) => `# Plan\n\n**Goal:** Ship it\n\n## Task: alpha\n\n${fields}\n`;

test("import reads plan fields written without a list marker", () => {
  writeFileSync(
    join(stub, "issues.json"),
    JSON.stringify([{ number: 1, title: "Run: Ship it", body: "" }])
  );
  const plan = join(root, "plan.md");
  writeFileSync(
    plan,
    PLAN("**Goal:** Do alpha\n**Wave:** G9\n**Tier:** deep\n**Depends on:** none")
  );
  const r = ledger(["import", plan]);
  expect(r.code).toBe(0);
  const c = creates().find((x) => x.includes("--title alpha: Do alpha"));
  expect(c).toBeDefined();
  expect(c).toContain("wave:G9");
  expect(c).toContain("tier:deep");
});

test("import marks an express task, and makes its label where the repo lacks it", () => {
  writeFileSync(
    join(stub, "issues.json"),
    JSON.stringify([{ number: 1, title: "Run: Ship it", body: "" }])
  );
  const plan = join(root, "plan.md");
  writeFileSync(plan, PLAN("- **Goal:** Do alpha\n- **Tier:** express\n- **Depends on:** none"));
  expect(ledger(["import", plan]).code).toBe(0);
  expect(creates().find((x) => x.includes("--title alpha: Do alpha"))).toContain("tier:express");
  expect(calls().filter((c) => c.startsWith("label create tier:express"))).toHaveLength(1);
});

test("import fails loudly on a field line without bold markers", () => {
  const plan = join(root, "plan.md");
  writeFileSync(plan, PLAN("Wave: G9"));
  const r = ledger(["import", plan]);
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("Wave: G9");
  expect(creates()).toHaveLength(0);
});

test("import opens the run itself when none is open", () => {
  // run_number exits when it finds no run; asked outside a subshell, that ended
  // import with exit 1 and no message, which the caller then took for an outage.
  const plan = join(root, "plan.md");
  writeFileSync(plan, PLAN("- **Goal:** Do alpha"));
  const r = ledger(["import", plan]);
  expect(r.err).toContain("opened run");
  expect(r.code).toBe(0);
  expect(creates().filter((c) => c.includes("--label run"))).toHaveLength(1);
  expect(creates().some((c) => c.includes("--title alpha: Do alpha"))).toBe(true);
  expect(existsSync(join(root, "repo/.agents/ledger-queue.jsonl"))).toBe(false);
});

test("a write that fails while GitHub answers says so and queues nothing", () => {
  const r = ledger(["state", "nosuch", "building"]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("no task named 'nosuch'");
  expect(r.err).toContain("GitHub is reachable, so nothing was queued");
  expect(existsSync(join(root, "repo/.agents/ledger-queue.jsonl"))).toBe(false);
});

test("a write is queued, with gh's own error, only when GitHub does not answer", () => {
  const r = ledger(["init", "Ship it"], "", { STUB_OFFLINE: "1" });
  expect(r.code).toBe(0);
  expect(r.err).toContain("GitHub is unreachable (gh api rate_limit: dial tcp: no route to host)");
  const queued = readFileSync(join(root, "repo/.agents/ledger-queue.jsonl"), "utf8");
  expect(queued.trim().split("\n")).toHaveLength(1);
  // Back online, sync replays it.
  expect(ledger(["sync"]).code).toBe(0);
  const issues = JSON.parse(readFileSync(join(stub, "issues.json"), "utf8")) as unknown[];
  expect(issues).toEqual([{ number: 100, title: "Run: Ship it", body: "" }]);
  expect(readFileSync(join(root, "repo/.agents/ledger-queue.jsonl"), "utf8")).toBe("");
});

test("status says when no run is open", () => {
  writeFileSync(
    join(stub, "status.json"),
    JSON.stringify({ data: { repository: { issues: { nodes: [] } } } })
  );
  const r = ledger(["status"]);
  expect(r.code).toBe(0);
  expect(r.out).toBe("");
  expect(r.err).toContain("no open run in o/r; start one with 'ledger init <goal>'");
});

test("init reuses an open run with the same goal", () => {
  expect(ledger(["init", "Ship it"]).code).toBe(0);
  const r = ledger(["init", "Ship it"]);
  expect(r.code).toBe(0);
  expect(creates()).toHaveLength(1);
  expect(r.out.trim()).toBe("100");
});

test("import opens one run even when another import opened it first", () => {
  const plan = join(root, "plan.md");
  writeFileSync(plan, PLAN("- **Goal:** Do alpha"));
  // The race: the run appears between import's "is there a run" check and its init.
  expect(ledger(["init", "Ship it"]).code).toBe(0);
  expect(ledger(["import", plan]).code).toBe(0);
  expect(creates().filter((c) => c.includes("--label run"))).toHaveLength(1);
});

test("init then import opens one run while the label list lags", () => {
  // GitHub's label-filtered issue list missed a run opened seconds earlier, so
  // import opened a second run.
  const lag = { STUB_LAG: "1" };
  expect(ledger(["init", "Ship it"], "", lag).code).toBe(0);
  const plan = join(root, "plan.md");
  writeFileSync(plan, PLAN("- **Goal:** Do alpha"));
  expect(ledger(["import", plan], "", lag).code).toBe(0);
  expect(ledger(["init", "Ship it"], "", lag).out.trim()).toBe("100");
  expect(creates().filter((c) => c.includes("--label run"))).toHaveLength(1);
  expect(calls().some((c) => c.startsWith("issue view 100 "))).toBe(true);
});

// Owner notes: the owner's words go on the task they are about. Only a standing
// note is linked from the run, so a remark about one task never reads as a rule.
const RUN = [{ number: 7, title: "Run: Ship it", body: "" }];
const STANDING_BODY =
  "## Standing owner notes\n\n<!-- ledger:standing -->\n<!-- /ledger:standing -->";

test("owner records the exact words on the task and leaves the run alone", () => {
  writeFileSync(join(stub, "issues.json"), JSON.stringify(RUN));
  const said = "lgtm push it\nand darken the wedges a little\n";
  const r = ledger(["owner", "5", "-", "--by", "in chat", "--date", "2026-12-01"], said);
  expect(r.code).toBe(0);
  expect(comments()[0]).toStartWith("issue comment 5 ");
  expect(commentBody()).toBe(
    "**Owner note**, 2026-12-01, in chat, this task only\n\n> lgtm push it\n> and darken the wedges a little\n"
  );
  expect(edits()).toHaveLength(0);
});

test("owner on the run without --standing ends with the run", () => {
  writeFileSync(join(stub, "issues.json"), JSON.stringify(RUN));
  const r = ledger(["owner", "run", "-", "--by", "in chat", "--date", "2026-12-01"], "Go ahead.\n");
  expect(r.code).toBe(0);
  expect(comments()[0]).toStartWith("issue comment 7 ");
  expect(commentBody()).toStartWith("**Owner note**, 2026-12-01, in chat, this run only\n");
  expect(edits()).toHaveLength(0);
});

test("owner --standing keeps the quote and links it from the run", () => {
  writeFileSync(join(stub, "issues.json"), JSON.stringify(RUN));
  writeFileSync(join(stub, "body.md"), STANDING_BODY);
  const args = ["owner", "5", "-", "--by", "in chat", "--date", "2026-12-01", "--standing"];
  const r = ledger(args, "never open a visible browser\n");
  expect(r.code).toBe(0);
  expect(commentBody()).toBe(
    "**Owner note**, 2026-12-01, in chat, standing\n\n> never open a visible browser\n"
  );
  expect(edits()[0]).toStartWith("issue edit 7 ");
  expect(editedBody()).toContain(
    "<!-- ledger:standing -->\n- 2026-12-01, in chat, standing: [never open a visible browser](https://github.com/o/r/issues/1#c)\n<!-- /ledger:standing -->"
  );
});

test("owner --standing uses the list of a run opened before notes had a reach", () => {
  writeFileSync(join(stub, "issues.json"), JSON.stringify(RUN));
  const args = ["owner", "run", "-", "--by", "in chat", "--date", "2026-12-01", "--standing"];
  expect(ledger(args, "always rebase\n").code).toBe(0);
  expect(editedBody()).toContain(
    "<!-- ledger:rulings -->\n- 2026-12-01, in chat, standing: [always rebase]"
  );
});

test("ruling, the old name, still records the words, as a note on its target only", () => {
  writeFileSync(join(stub, "issues.json"), JSON.stringify(RUN));
  const r = ledger(["ruling", "run", "-", "--by", "in chat"], "Go ahead.\n");
  expect(r.code).toBe(0);
  expect(calls().some((c) => c.startsWith("issue comment 7 "))).toBe(true);
  expect(commentBody()).toContain("this run only\n\n> Go ahead.\n");
  expect(edits()).toHaveLength(0);
});

test("owner notes in a file ledger: logged on the task, listed only when standing", () => {
  const log = join(root, "repo/.agents/ledger.md");
  writeFileSync(join(root, "repo/.agents/coordinator.md"), "- Ledger: file\n");
  expect(ledger(["init", "Ship it"]).code).toBe(0);
  const at = ["--by", "in chat", "--date", "2026-12-01"];
  expect(ledger(["owner", "alpha", "-", ...at], "use poem B\n").code).toBe(0);
  expect(readFileSync(log, "utf8")).toContain(
    "alpha: Owner note, 2026-12-01, in chat, this task only\n\n> use poem B\n"
  );
  expect(ledger(["status"]).out).toContain("Standing owner notes: 0\n");
  expect(ledger(["status"]).out).toMatch(/\nDisk: \d+% used, \S+ free on \S+\n$/);
  expect(ledger(["owner", "run", "-", ...at, "--standing"], "never commit photos\n").code).toBe(0);
  expect(readFileSync(log, "utf8")).toContain(
    "<!-- ledger:standing -->\n- 2026-12-01, in chat, standing, on run: never commit photos\n<!-- /ledger:standing -->"
  );
  const out = ledger(["status"]).out;
  expect(out).toContain("OWNER alpha, 2026-12-01, in chat, this task only: use poem B\n");
  expect(out).toContain("OWNER run, 2026-12-01, in chat, standing: never commit photos\n");
  expect(out).toContain(
    "Standing owner notes: 1\n  2026-12-01, in chat, on run: never commit photos\n"
  );
  expect(out).not.toContain("no reach recorded");
});

test("a file ledger's status shows each task's tier and round", () => {
  writeFileSync(join(root, "repo/.agents/coordinator.md"), "- Ledger: file\n");
  const plan = join(root, "plan.md");
  writeFileSync(
    plan,
    PLAN("- **Goal:** Do alpha\n- **Tier:** express") +
      "\n## Task: beta\n\n- **Goal:** Do beta\n- **Tier:** deep\n" +
      "\n## Task: gamma\n\n- **Goal:** Do gamma\n"
  );
  expect(ledger(["import", plan]).code).toBe(0);
  expect(ledger(["status"]).out).toContain("planned: alpha (express), beta (deep), gamma (fast)\n");
  expect(ledger(["state", "beta", "fixing", "--round", "2"]).code).toBe(0);
  expect(ledger(["state", "alpha", "passed"]).code).toBe(0);
  const out = ledger(["status"]).out;
  expect(out).toContain("fixing: beta (deep, round 2)\n");
  expect(out).toContain("passed: alpha (express)\n");
});

test("status counts an old ledger's rulings as notes with no reach, not as standing", () => {
  const log = join(root, "repo/.agents/ledger.md");
  writeFileSync(join(root, "repo/.agents/coordinator.md"), "- Ledger: file\n");
  expect(ledger(["init", "Ship it"]).code).toBe(0);
  writeFileSync(
    log,
    readFileSync(log, "utf8").replace(
      "## Standing owner notes\n\n<!-- ledger:standing -->\n<!-- /ledger:standing -->",
      "## Rulings\n\n<!-- ledger:rulings -->\n- 2026-11-30, in chat, on run: lgtm push it\n- 2026-11-30, in chat, on run: use poem B\n<!-- /ledger:rulings -->"
    )
  );
  const out = ledger(["status"]).out;
  expect(out).not.toContain("OWNER");
  expect(out).toContain("Standing owner notes: 0\n");
  expect(out).toContain("Owner notes with no reach recorded: 2 ");
});

const task = (number: number, title: string, labels: string[], comment = "") => ({
  number,
  title,
  state: "OPEN",
  stateReason: null,
  labels: { nodes: labels.map((name) => ({ name })) },
  blockedBy: { nodes: [] },
  comments: { nodes: comment ? [{ body: comment }] : [] },
});
const status = (nodes: unknown[], body = "") =>
  writeFileSync(
    join(stub, "status.json"),
    JSON.stringify({
      data: {
        repository: {
          issues: {
            nodes: [{ number: 1, title: "Run: Ship it", body, subIssues: { nodes } }],
          },
        },
      },
    })
  );

test("status sorts waves naturally", () => {
  status([
    task(2, "a: x", ["state:planned", "wave:G53j"]),
    task(3, "b: x", ["state:planned", "wave:G9"]),
    task(4, "c: x", ["state:planned", "wave:G10"]),
    task(5, "d: x", ["state:planned", "wave:G53"]),
  ]);
  expect(ledger(["status"]).out).toContain("Wave now: G9\n");
  expect(ledger(["status"]).out).toMatch(/\nDisk: \d+% used, \S+ free on \S+\n$/);
  status([
    task(2, "a: x", ["state:planned", "wave:G53j"]),
    task(5, "d: x", ["state:planned", "wave:G53"]),
  ]);
  expect(ledger(["status"]).out).toContain("Wave now: G53\n");
  status([
    task(2, "a: x", ["state:planned", "wave:G53j"]),
    task(5, "d: x", ["state:planned", "wave:G53b"]),
  ]);
  expect(ledger(["status"]).out).toContain("Wave now: G53b\n");
});

test("status shows a blocked task's reason, not its note heading", () => {
  status([
    task(
      2,
      "auth: x",
      ["state:blocked"],
      "**Blocked: needs credentials**\n\nNeeds staging credentials from the owner."
    ),
  ]);
  const out = ledger(["status"]).out;
  expect(out).toContain("blocked: auth #2: Needs staging credentials from the owner.");
  expect(out).not.toContain("Blocked: needs credentials");
});

test("status shows each owner note with its reach, and lists only standing ones as standing", () => {
  const list = (name: string, lines: string[]) =>
    `## Now\n\n- 2026-12-01, not a note\n\n<!-- ledger:${name} -->\n${lines.join("\n")}\n<!-- /ledger:${name} -->`;
  const note = (reach: string, words: string) =>
    `**Owner note**, 2026-12-01, in chat, ${reach}\n\n> ${words}`;
  const run = (body: string, runComments: string[], nodes: unknown[]) =>
    writeFileSync(
      join(stub, "status.json"),
      JSON.stringify({
        data: {
          repository: {
            issues: {
              nodes: [
                {
                  number: 1,
                  title: "Run: Ship it",
                  body,
                  comments: { nodes: runComments.map((b) => ({ body: b })) },
                  subIssues: { nodes },
                },
              ],
            },
          },
        },
      })
    );
  run(
    list("standing", ["- 2026-12-01, in chat, standing: [never commit photos](u)"]),
    ["**Wave 1 landed:** abc", note("this run only", "fix what you find")],
    [
      task(2, "a: x", ["state:building"], note("this task only", "use poem B")),
      task(3, "b: x", ["state:planned"], note("standing", "never commit photos")),
      { ...task(4, "c: x", [], note("this task only", "lgtm push it")), state: "CLOSED" },
    ]
  );
  let out = ledger(["status"]).out;
  expect(out).toContain("OWNER run, 2026-12-01, in chat, this run only: fix what you find\n");
  expect(out).toContain("OWNER a #2, 2026-12-01, in chat, this task only: use poem B\n");
  expect(out).toContain("OWNER b #3, 2026-12-01, in chat, standing: never commit photos\n");
  // A note on a finished task is history: it is not carried forward.
  expect(out).not.toContain("lgtm push it");
  expect(out).toContain(
    "Standing owner notes: 1 (in the run body)\n  2026-12-01, in chat: never commit photos\n"
  );
  expect(out).not.toContain("no reach recorded");
  // A run opened before notes had a reach: its list says nothing about reach.
  run(
    list("rulings", [
      "- 2026-11-30, in chat: [lgtm push it](u)",
      "- 2026-11-30, in chat: [use B](u)",
    ]),
    [],
    [task(2, "a: x", ["state:building"], "**Owner ruling**, 2026-11-30, in chat\n\n> lgtm push it")]
  );
  out = ledger(["status"]).out;
  expect(out).not.toContain("OWNER");
  expect(out).toContain("Standing owner notes: 0 (in the run body)\n");
  expect(out).toContain("Owner notes with no reach recorded: 2 ");
});

// Lean reads: plain text, no JSON envelope or URLs.
const BODY =
  "- **Goal:** make it fast\n- **Files:** `a.ts`\n- **Steps:**\n  1. do it\n- **Tier:** fast\n- **Wave:** G2\n- **Depends on:** none";
const issue = (number: number, updatedAt: string, comments: string[]) => ({
  number,
  title: `speed: make it fast`,
  state: "OPEN",
  stateReason: null,
  updatedAt,
  body: BODY,
  labels: { nodes: [{ name: "state:fixing" }, { name: "round:2" }, { name: "wave:G2" }] },
  comments: {
    nodes: comments.map((body, i) => ({ createdAt: `2026-11-0${i + 1}T10:00:00Z`, body })),
  },
});
const LONG = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
const runWith = (nodes: unknown[]) => {
  writeFileSync(
    join(stub, "issues.json"),
    JSON.stringify([{ number: 1, title: "Run: x", body: "" }])
  );
  writeFileSync(
    join(stub, "tasks.json"),
    JSON.stringify({ data: { repository: { issue: { subIssues: { nodes } } } } })
  );
};
const one = (i: unknown) =>
  writeFileSync(join(stub, "issue.json"), JSON.stringify({ data: { repository: { issue: i } } }));

test("show prints the task as text with the last result trimmed", () => {
  one(
    issue(5, "2026-11-02T10:00:00Z", [
      "**Delegate (fast), wave/speed, abc**\n\nold",
      `**Review round 1: FAIL**\n${LONG}`,
    ])
  );
  const r = ledger(["show", "o/r#5"]);
  expect(r.code).toBe(0);
  expect(r.out).toContain(
    "#5 speed: make it fast\n[fixing, round 2, wave G2] updated 2026-11-02 10:00"
  );
  expect(r.out).toContain("1. do it");
  expect(r.out).toContain("Review round 1: FAIL");
  expect(r.out).not.toContain("Delegate (fast)");
  expect(r.out).toContain("[16 more lines; --full]");
  expect(r.out).not.toMatch(/https?:|"body"|\{/);
});

test("show --brief keeps only the key field lines", () => {
  one(issue(5, "2026-11-02T10:00:00Z", []));
  const out = ledger(["show", "5", "--brief", "--last", "0"]).out;
  expect(out).toContain("Goal: make it fast\nTier: fast\nWave: G2\nDepends on: none");
  expect(out).not.toContain("a.ts");
});

test("comments --heads gives one line per result", () => {
  one(
    issue(5, "2026-11-02T10:00:00Z", [
      "**Review round 1: FAIL**\n\ntests fail",
      "**Review round 2: PASS**\n\nall pass",
    ])
  );
  const out = ledger(["comments", "5", "--heads", "--since", "2026-11-02"]).out.trim();
  expect(out).toBe("2026-11-02 **Review round 2: PASS** all pass");
});

test("grep prints matching lines with their task", () => {
  runWith([issue(5, "2026-11-02T10:00:00Z", ["**Owner ruling**\n\n> keep the shards"])]);
  const out = ledger(["grep", "SHARDS"]).out.trim();
  expect(out).toBe("#5 speed: keep the shards");
});

test("index caches gists by updatedAt and marks changed tasks stale", () => {
  runWith([issue(5, "2026-11-02T10:00:00Z", []), issue(6, "2026-11-02T10:00:00Z", [])]);
  const stale = ledger(["index", "--stale"]);
  expect(stale.out).toContain("=== #5 speed [fixing]");
  expect(stale.out).toContain("Goal: make it fast");
  expect(ledger(["index", "--save", "-"], "#5 speed work | waits on owner\n6 other\n").code).toBe(
    0
  );
  expect(ledger(["index"]).out).toBe(
    "#5 speed [fixing]: speed work | waits on owner\n#6 speed [fixing]: other\n"
  );
  expect(ledger(["index", "--stale"]).out).toBe("");
  runWith([issue(5, "2026-11-03T09:00:00Z", []), issue(6, "2026-11-02T10:00:00Z", [])]);
  expect(ledger(["index"]).out).toContain("#5 speed [fixing]: (stale)");
  expect(ledger(["index", "--stale"]).out).toContain("=== #5");
});

function git(cwd: string, ...args: string[]) {
  const p = Bun.spawnSync(["git", ...args], { cwd });
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
  return p.stdout.toString().trim();
}

const HEAD = "Delegate (fast), independent-worker, abc123";
const REPLY = "independent-worker abc123\nPASS check\n\n";
const assertArchived = (file: string, body: string) => {
  expect(existsSync(file)).toBe(false);
  expect(readFileSync(file + ".posted", "utf8")).toBe(body);
};

for (const form of WINDOWS ? ["drive", "MSYS"] : ["native"]) {
  test(`note --from finds replies in an independent linked worktree with ${form} paths`, () => {
    const repo = join(root, "repo");
    const worktree = join(root, "external checkouts", "worker checkout");
    git(
      repo,
      "-c",
      "user.name=Ledger Test",
      "-c",
      "user.email=ledger@example.test",
      "commit",
      "--allow-empty",
      "--no-gpg-sign",
      "-qm",
      "Initial commit"
    );
    git(repo, "worktree", "add", "-qb", "independent-worker", worktree);
    const privateReply = git(
      worktree,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "ledger-reply.md"
    );
    const rootReply = join(worktree, "ledger-reply.md");
    const nested = join(worktree, "nested dir");
    mkdirSync(nested);
    const pathArg = (file: string) => {
      const path = file.replaceAll("\\", "/");
      return form === "MSYS"
        ? path.replace(/^([A-Za-z]):\//, (_, drive) => `/${drive.toLowerCase()}/`)
        : path;
    };

    writeFileSync(privateReply, REPLY);
    const fallback = "Fallback reply\nAnother line\n";
    writeFileSync(rootReply, fallback);
    const r = ledger(["note", "5", "--from", pathArg(worktree), "--head", HEAD]);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe("https://github.com/o/r/issues/1#c");
    expect(comments()[0]).toStartWith("issue comment 5 ");
    expect(commentBody()).toBe(`**${HEAD}**\n\n${REPLY}`);
    assertArchived(privateReply, REPLY);
    expect(readFileSync(rootReply, "utf8")).toBe(fallback);

    // The fallback is at the checkout root, even if the input is a subdirectory.
    expect(ledger(["note", "5", "--from", pathArg(nested)]).code).toBe(0);
    expect(commentBody()).toBe(fallback);
    assertArchived(rootReply, fallback);
    const again = ledger(["note", "5", "--from", pathArg(worktree)]);
    expect(again.code).not.toBe(0);
    expect(again.err).toContain("no saved reply");
    expect(comments()).toHaveLength(2);

    const explicit = join(worktree, "explicit reply.md");
    writeFileSync(explicit, REPLY);
    expect(ledger(["note", "5", "--from", pathArg(explicit)]).code).toBe(0);
    expect(commentBody()).toBe(REPLY);
    assertArchived(explicit, REPLY);
    expect(comments()).toHaveLength(3);
  });
}

test("note --from archives a relative file only after a successful file ledger write", () => {
  const file = join(root, "saved reply.md");
  const log = join(root, "repo/.agents/ledger.md");
  writeFileSync(join(root, "repo/.agents/coordinator.md"), "- Ledger: file\n");
  writeFileSync(file, REPLY);
  const args = ["note", "alpha", "--from", "../saved reply.md", "--head", HEAD];

  const failed = ledger(args);
  expect(failed.code).not.toBe(0);
  expect(failed.err).toContain("start one with");
  expect(existsSync(file + ".posted")).toBe(false);
  expect(readFileSync(file, "utf8")).toBe(REPLY);

  expect(ledger(["init", "Ship it"]).code).toBe(0);
  expect(ledger(args).code).toBe(0);
  expect(readFileSync(log, "utf8")).toContain(`alpha: ${HEAD}\n\n${REPLY}`);
  assertArchived(file, REPLY);

  writeFileSync(file, "Positional reply\n");
  expect(ledger(["note", "alpha", "../saved reply.md"]).code).toBe(0);
  expect(ledger(["note", "alpha", "-"], "Stdin reply\n").code).toBe(0);
  expect(readFileSync(file, "utf8")).toBe("Positional reply\n");
  expect(readFileSync(file + ".posted", "utf8")).toBe(REPLY);
  expect(readFileSync(log, "utf8")).toMatch(/Positional reply\n[\s\S]*Stdin reply\n/);
});

test("note --from leaves the source when a GitHub comment fails without queueing", () => {
  const file = join(root, "saved reply.md");
  writeFileSync(file, REPLY);
  const r = ledger(["note", "5", "--from", file], "", { STUB_COMMENT_FAIL: "1" });
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("nothing was queued");
  expect(existsSync(join(root, "repo/.agents/ledger-queue.jsonl"))).toBe(false);
  expect(existsSync(file + ".posted")).toBe(false);
  expect(readFileSync(file, "utf8")).toBe(REPLY);
});

test("note --from queues the reply and heading and replays them without the source", () => {
  const file = join(root, "saved reply.md");
  const queue = join(root, "repo/.agents/ledger-queue.jsonl");
  writeFileSync(file, REPLY);
  const r = ledger(["note", "5", "--from", file, "--head", HEAD], "", { STUB_OFFLINE: "1" });
  expect(r.code).toBe(0);
  expect(r.err).toContain("queued in");
  assertArchived(file, REPLY);
  const pending = JSON.parse(readFileSync(queue, "utf8")) as { args: string[] };
  const body = `data:${Buffer.from(REPLY).toString("base64")}`;
  expect(pending.args.map((arg) => Buffer.from(arg, "base64").toString())).toEqual([
    "note",
    "5",
    body,
    "--head",
    HEAD,
  ]);
  expect(existsSync(join(stub, "comment.md"))).toBe(false);
  rmSync(file + ".posted");
  expect(ledger(["sync"]).code).toBe(0);
  expect(commentBody()).toBe(`**${HEAD}**\n\n${REPLY}`);
  expect(readFileSync(queue, "utf8")).toBe("");
});

test("status shows each task's tier and round; brief keeps no stray markers", () => {
  status([
    task(2, "a: x", ["state:fixing", "tier:deep", "round:2"]),
    task(3, "b: x", ["state:planned", "tier:fast"]),
    task(4, "c: x", ["state:passed", "tier:express"]),
  ]);
  const out = ledger(["status"]).out;
  expect(out).toContain("fixing: a #2 (deep, round 2)\n");
  expect(out).toContain("ready: b #3 (fast)\n");
  expect(out).toContain("passed: c #4 (express)\n");
  one({ ...issue(2, "2026-11-02T10:00:00Z", []), body: "**Goal:** ship\n\n- **Wave:** G1" });
  expect(ledger(["show", "2", "--brief", "--last", "0"]).out).toContain("\nGoal: ship\nWave: G1");
});

// The run holds goals; each goal holds its tasks (GitHub allows 100 sub-issues per parent).
const GOAL_PLAN = [
  "# Plan\n\n**Goal:** Ship it\n",
  "## Goal: speed\n\nMake it fast.\n",
  "## Task: alpha\n\n- **Goal:** Do alpha\n",
  "## Task: beta\n\n- **Goal:** Do beta\n",
  "## Goal: #50\n",
  "## Task: gamma\n\n- **Goal:** Do gamma\n",
].join("\n");
const subAdds = () => calls().filter((c) => c.startsWith("api graphql -f p="));

test("import files each task under its goal, and each new goal under the run", () => {
  writeFileSync(
    join(stub, "issues.json"),
    JSON.stringify([{ number: 1, title: "Run: Ship it", body: "" }])
  );
  const plan = join(root, "plan.md");
  writeFileSync(plan, GOAL_PLAN);
  const r = ledger(["import", plan]);
  expect(r.code).toBe(0);
  const goal = creates().find((c) => c.includes("--title speed: Make it fast."));
  expect(goal).toContain("--label goal");
  expect(creates()).toHaveLength(4);
  const adds = subAdds();
  expect(adds.some((c) => c.includes("p=ID1 -f u=https://github.com/o/r/issues/101 "))).toBe(true);
  expect(adds.some((c) => c.includes("p=ID101 -f u=https://github.com/o/r/issues/102 "))).toBe(
    true
  );
  expect(adds.some((c) => c.includes("p=ID101 -f u=https://github.com/o/r/issues/103 "))).toBe(
    true
  );
  expect(adds.some((c) => c.includes("p=ID50 -f u=https://github.com/o/r/issues/104 "))).toBe(true);
  // No task goes right under the run.
  expect(adds.filter((c) => c.includes("p=ID1 "))).toHaveLength(1);
});

test("status walks the run's goals to their tasks and counts each goal", () => {
  status([
    { ...task(10, "speed: Make it fast", ["goal"]), subIssues: { nodes: [] } },
    task(3, "old: x", ["state:planned"]),
  ]);
  writeFileSync(
    join(stub, "children-10.json"),
    JSON.stringify({
      data: {
        repository: {
          issue: {
            subIssues: {
              nodes: [
                task(11, "a: x", ["state:building", "tier:fast"]),
                {
                  ...task(12, "b: x", ["state:planned"]),
                  state: "CLOSED",
                  stateReason: "COMPLETED",
                },
              ],
            },
          },
        },
      },
    })
  );
  const out = ledger(["status"]).out;
  expect(out).toContain("building: a #11 (fast)\n");
  expect(out).toContain("ready: old #3\n");
  expect(out).toContain("merged: 1, dropped: 0, open: 2\n");
  expect(out).toContain("goal speed #10: open 1, merged 1, dropped 0\n");
  expect(out).toContain("no goal: 1 tasks right under the run");
});

test("regroup moves tasks under a goal, opening the goal when missing", () => {
  writeFileSync(
    join(stub, "issues.json"),
    JSON.stringify([{ number: 1, title: "Run: Ship it", body: "" }])
  );
  writeFileSync(
    join(stub, "tree.json"),
    JSON.stringify({
      data: {
        repository: {
          issue: {
            subIssues: {
              nodes: [
                {
                  number: 2,
                  state: "OPEN",
                  title: "alpha: x",
                  id: "N2",
                  labels: { nodes: [] },
                  subIssues: { nodes: [] },
                },
              ],
            },
          },
        },
      },
    })
  );
  expect(ledger(["regroup", "speed", "alpha", "#5"]).code).toBe(0);
  expect(creates().find((c) => c.includes("--title speed: "))).toContain("--label goal");
  const adds = subAdds();
  expect(
    adds.some((c) => c.includes("p=ID1 -f u=https://github.com/o/r/issues/101 -F r=false"))
  ).toBe(true);
  expect(
    adds.some((c) => c.includes("p=ID101 -f u=https://github.com/o/r/issues/2 -F r=true"))
  ).toBe(true);
  expect(
    adds.some((c) => c.includes("p=ID101 -f u=https://github.com/o/r/issues/5 -F r=true"))
  ).toBe(true);
  // The stub lists every issue as a run, so name the run.
  expect(ledger(["--run", "1", "regroup", "run", "#7"]).code).toBe(0);
  expect(calls().some((c) => c.startsWith("issue edit 7 -R o/r --add-label goal"))).toBe(true);
  expect(
    subAdds().some((c) => c.includes("p=ID1 -f u=https://github.com/o/r/issues/7 -F r=true"))
  ).toBe(true);
});

test("a file ledger groups tasks under goal headings, counts them, and regroups them", () => {
  writeFileSync(join(root, "repo/.agents/coordinator.md"), "- Ledger: file\n");
  const plan = join(root, "plan.md");
  writeFileSync(plan, GOAL_PLAN.replace("## Goal: #50", "## Goal: docs"));
  expect(ledger(["import", plan]).code).toBe(0);
  const log = readFileSync(join(root, "repo/.agents/ledger.md"), "utf8");
  expect(log).toMatch(
    /### Goal: speed\n\n\| Task .*\n\| --- .*\n\| alpha .*\n\| beta .*\n\n### Goal: docs\n/
  );
  let out = ledger(["status"]).out;
  expect(out).toContain("goal speed: open 2, merged 0, dropped 0\n");
  expect(out).toContain("goal docs: open 1, merged 0, dropped 0\n");
  expect(ledger(["regroup", "docs", "beta"]).code).toBe(0);
  out = ledger(["status"]).out;
  expect(out).toContain("goal speed: open 1, merged 0, dropped 0\n");
  expect(out).toContain("goal docs: open 2, merged 0, dropped 0\n");
});

test("building warns of files shared with a task in building, naming that task", () => {
  writeFileSync(join(root, "repo/.agents/coordinator.md"), "- Ledger: file\n");
  const plan = join(root, "shared files.md");
  writeFileSync(
    plan,
    PLAN("- **Goal:** Do alpha\n- **Files:** `src/a/{x,y}.rs`, `docs/`") +
      "\n## Task: beta\n\n- **Goal:** Do beta\n- **Files:** new `src/a/y.rs`, `docs/guide.md`\n" +
      "\n## Task: gamma\n\n- **Goal:** Do gamma\n- **Files:** `src/b.rs`\n"
  );
  expect(ledger(["import", plan]).code).toBe(0);
  expect(ledger(["state", "alpha", "building"]).err).not.toContain("warning");
  const r = ledger(["state", "beta", "building"]);
  expect(r.code).toBe(0);
  expect(r.err).toContain("warning: beta shares files with alpha (building): docs, src/a/y.rs");
  expect(ledger(["state", "gamma", "building"]).err).not.toContain("warning");
});

test("stopped records the pushed branch, and close passes a task in four lines", () => {
  const repo = join(root, "repo");
  git(root, "init", "-q", "--bare", "origin.git");
  git(repo, "checkout", "-q", "-b", "main");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "commit", "-q", "--allow-empty", "-m", "base");
  git(repo, "remote", "add", "origin", join(root, "origin.git"));
  git(repo, "push", "-q", "origin", "main");
  writeFileSync(
    join(repo, ".agents/coordinator.md"),
    "- Ledger: file\n- Base branch: main\n- Evidence: echo run 7 PASS on {sha}\n" +
      "- Release: echo {task} > ../released.txt\n"
  );
  writeFileSync(join(root, "plan.md"), PLAN("- **Goal:** Do alpha"));
  expect(ledger(["import", join(root, "plan.md")]).code).toBe(0);
  const wt = join(root, "wt-alpha");
  git(repo, "worktree", "add", "-q", "-b", "wave/alpha", wt);
  git(wt, "commit", "-q", "--allow-empty", "-m", "one");
  git(wt, "commit", "-q", "--allow-empty", "-m", "two");
  git(wt, "push", "-q", "origin", "wave/alpha");
  const sha = git(wt, "rev-parse", "HEAD");
  const r = ledger(["state", "alpha", "stopped"]);
  expect(r.code).toBe(0);
  const line = `Resume from origin/wave/alpha at ${sha.slice(0, 10)} (2 commits); do not reset it.`;
  expect(r.out).toBe(`${line}\n`);
  expect(readFileSync(join(repo, ".agents/ledger.md"), "utf8")).toContain(
    `alpha: Branch\n\n${line}\n`
  );

  const reply = git(wt, "rev-parse", "--path-format=absolute", "--git-path", "ledger-reply.md");
  writeFileSync(reply, "Done.\n");
  const c = ledger(["close", "alpha", wt]);
  expect(c.code).toBe(0);
  const lines = c.out.trimEnd().split("\n");
  expect(lines.length).toBeLessThanOrEqual(5);
  expect(lines[0]).toBe(`alpha passed: wave/alpha at ${sha.slice(0, 7)}`);
  expect(lines[1]).toBe(`evidence: run 7 PASS on ${sha}`);
  expect(lines[3]).toBe("lane: released");
  expect(existsSync(`${reply}.posted`)).toBe(true);
  expect(readFileSync(join(root, "released.txt"), "utf8")).toBe("alpha\n");
  const log = readFileSync(join(repo, ".agents/ledger.md"), "utf8");
  expect(log).toContain(`Done.\n\nEvidence: run 7 PASS on ${sha}\n`);
  expect(ledger(["status"]).out).toContain("passed: alpha (fast)\n");
});

// A repo with an origin, a file ledger holding alpha and beta, and alpha's worktree.
function briefRepo(config: string) {
  const repo = join(root, "repo");
  git(root, "init", "-q", "--bare", "origin.git");
  git(repo, "checkout", "-q", "-b", "main");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "commit", "-q", "--allow-empty", "-m", "base");
  git(repo, "remote", "add", "origin", join(root, "origin.git"));
  git(repo, "push", "-q", "origin", "main");
  writeFileSync(
    join(repo, ".agents/coordinator.md"),
    `- Ledger: file\n- Base branch: main\n${config}`
  );
  writeFileSync(
    join(root, "plan.md"),
    "# Plan\n\n**Goal:** Ship it\n\n## Task: alpha\n\n- **Goal:** Do alpha\n\n## Task: beta\n\n- **Goal:** Do beta\n"
  );
  expect(ledger(["import", join(root, "plan.md")]).code).toBe(0);
  const wt = join(root, "wt-alpha");
  git(repo, "worktree", "add", "-q", "-b", "wave/alpha", wt);
  return { repo, wt };
}

test("brief builds a delegate brief from the ledger and config, with nothing freehand", () => {
  const { wt } = briefRepo(
    "- Task check: `bun run check:changed`\n- App up: ./up\n- Wave check: ./all\n\n" +
      "## Brief\n\nLooks: ask open-ended questions only.\n\n## Other\n\nnot this\n"
  );
  git(wt, "commit", "-q", "--allow-empty", "-m", "one");
  git(wt, "push", "-q", "origin", "wave/alpha");
  const sha = git(wt, "rev-parse", "HEAD");
  expect(ledger(["state", "alpha", "stopped"]).code).toBe(0);
  ledger(
    ["now", "-"],
    "Wave 1 building.\n- Known issues: flaky e2e on login\n  - disk is slow\nNext: beta\n"
  );
  ledger(["owner", "run", "-", "--by", "in chat"], "Keep it small.\n");
  ledger(["owner", "alpha", "-", "--by", "in chat"], "Use the old flag names.\n");
  ledger(["owner", "beta", "-", "--by", "in chat"], "Only about beta.\n");
  ledger(["owner", "beta", "-", "--by", "questionnaire", "--standing"], "Never sleep in tests.\n");
  ledger(
    ["note", "alpha", "-", "--head", "Review round 1: FAIL"],
    "check fmt PASS\ncheck e2e FAIL: login times out\nlook UNJUDGED: no frames\n"
  );
  const r = ledger(["brief", "alpha", wt]);
  expect(r.code).toBe(0);
  const out = r.out;
  expect(out).toStartWith(`Task: ${join(root, "plan.md")}#alpha\nWorktree: ${wt}\n`);
  expect(out).toContain(
    `Resume from origin/wave/alpha at ${sha.slice(0, 10)} (1 commits); do not reset it.\n`
  );
  expect(out).toContain("Nothing in this brief overrides them.");
  expect(out).toContain("> Keep it small.");
  expect(out).toContain("> Use the old flag names.");
  expect(out).toContain("> Never sleep in tests.");
  expect(out).not.toContain("Only about beta.");
  expect(out).toContain("this task only\n\n> Use the old flag names.");
  expect(out).toContain(
    "Open lines from the latest review (Review round 1: FAIL):\ncheck e2e FAIL: login times out\nlook UNJUDGED: no frames\n"
  );
  expect(out).not.toContain("check fmt PASS");
  expect(out).toContain("- Known issues: flaky e2e on login\n  - disk is slow\n\n");
  expect(out).not.toContain("Next: beta");
  expect(out).toContain("Looks: ask open-ended questions only.\n");
  expect(out).not.toContain("not this");
  expect(out).toContain("- Task check: bun run check:changed\n- App up: ./up\n");
  expect(out).not.toContain("Wave check");
  expect(out).toContain("Expected outcome: every acceptance criterion met on the final commit.");
  const reply = git(wt, "rev-parse", "--path-format=absolute", "--git-path", "ledger-reply.md");
  expect(out.trimEnd().split("\n").at(-1)).toBe(
    `Reply in ten lines or fewer, and save the same text to ${reply}.`
  );
});

test("brief --role integrate lists each task's branch and the wave check", () => {
  const { repo, wt } = briefRepo(
    "- Wave check: ./all\n\n## Integrate brief\n\nRun the plays named.\n"
  );
  git(wt, "commit", "-q", "--allow-empty", "-m", "one");
  const sha = git(wt, "rev-parse", "HEAD");
  const wave = join(root, "wt-w1");
  git(repo, "worktree", "add", "-q", "-b", "wave/w1", wave);
  const r = ledger(["brief", "alpha,beta", wave, "--role", "integrate"]);
  expect(r.code).toBe(0);
  expect(r.out).toContain(`Worktree: ${wave} (branch wave/w1)\n`);
  expect(r.out).toContain(`#alpha alpha: branch wave/alpha at ${sha.slice(0, 10)}\n`);
  expect(r.out).toContain("#beta beta: branch wave/beta\n");
  expect(r.out).toContain("Known issues: none recorded.");
  expect(r.out).toContain("Run the plays named.");
  expect(r.out).toContain("- Wave check: ./all\n");
  expect(ledger(["brief", "alpha,beta", wave]).err).toContain("a delegate brief is for one task");
});

test("brief on GitHub quotes run, task and standing notes and the latest review", () => {
  const wt = join(root, "repo");
  const q = (i: unknown) => JSON.stringify({ data: { repository: { issue: i } } });
  const c = (bodies: string[]) => ({
    nodes: bodies.map((body) => ({ createdAt: "2026-11-01T10:00:00Z", body })),
  });
  writeFileSync(
    join(stub, "issue-1.json"),
    q({
      number: 1,
      title: "Run: x",
      body:
        "<!-- ledger:now -->\nKnown issues: none new\n<!-- /ledger:now -->\n" +
        "<!-- ledger:standing -->\n- 2026-11-01, in chat, standing: [Never sleep](https://github.com/o/r/issues/9#issuecomment-77)\n<!-- /ledger:standing -->",
      comments: c([
        "**Owner note**, 2026-11-01, in chat, this run only\n\n> Keep it small.",
        "**Wave 1 landed:** abc",
      ]),
    })
  );
  writeFileSync(
    join(stub, "issue-5.json"),
    q({
      number: 5,
      title: "speed: make it fast",
      body: BODY,
      comments: c([
        "**Review round 1: FAIL**\n\nlook MISSES: too dark\ncheck x FAIL: y",
        "**Owner note**, 2026-11-02, in chat, this task only\n\n> Brighter.",
        "**Review round 2: FAIL**\n\ncheck z UNVERIFIED: no run",
      ]),
    })
  );
  writeFileSync(
    join(stub, "comment-77.txt"),
    "**Owner note**, 2026-11-01, in chat, standing\n\n> Never sleep in tests."
  );
  const r = ledger(["--run", "1", "brief", "o/r#5", wt]);
  expect(r.code).toBe(0);
  expect(r.out).toStartWith(`Task: o/r#5\nWorktree: ${wt}\n\nRead the issue with its comments`);
  expect(r.out).toContain(
    "> Keep it small.\n\n**Owner note**, 2026-11-02, in chat, this task only\n\n> Brighter.\n"
  );
  expect(r.out).toContain("> Never sleep in tests.");
  expect(r.out).toContain(
    "Open lines from the latest review (Review round 2: FAIL):\ncheck z UNVERIFIED: no run\n"
  );
  expect(r.out).not.toContain("too dark");
  expect(r.out).toContain("Known issues: none new\n");
});

test("close reuses an ancestor's evidence only when later commits match Evidence reuse", () => {
  const { repo, wt } = briefRepo(
    "- Evidence: test {sha} = $(cat ../good) && echo run 7 PASS on {sha}\n"
  );
  writeFileSync(join(wt, "a.txt"), "code\n");
  git(wt, "add", "a.txt");
  git(wt, "commit", "-q", "-m", "code");
  const good = git(wt, "rev-parse", "HEAD");
  writeFileSync(join(root, "good"), good);
  mkdirSync(join(wt, "checks/x"), { recursive: true });
  writeFileSync(join(wt, "checks/x/c.toml"), "c\n");
  git(wt, "add", "checks");
  git(wt, "commit", "-q", "-m", "check file");
  const head = git(wt, "rev-parse", "--short", "HEAD");
  const reply = git(wt, "rev-parse", "--path-format=absolute", "--git-path", "ledger-reply.md");
  writeFileSync(reply, "Done.\n");

  let r = ledger(["close", "alpha", wt]);
  expect(r.code).toBe(1);
  expect(r.out).toStartWith(`alpha: not closed; Evidence failed on ${head}`);

  const cfg = readFileSync(join(repo, ".agents/coordinator.md"), "utf8");
  writeFileSync(join(repo, ".agents/coordinator.md"), `${cfg}- Evidence reuse: src/**, shots/**\n`);
  r = ledger(["close", "alpha", wt]);
  expect(r.code).toBe(1);
  expect(r.out).toStartWith(`alpha: not closed; Evidence failed on ${head}`);

  writeFileSync(
    join(repo, ".agents/coordinator.md"),
    `${cfg}- **Evidence reuse:** \`checks/**, shots/**\`\n`
  );
  r = ledger(["close", "alpha", wt]);
  expect(r.code).toBe(0);
  expect(r.out.split("\n")[1]).toBe(
    `evidence: run 7 PASS on ${good} (reused from ${good.slice(0, 7)}; later commits to ${head} change only checks/**, shots/**)`
  );
});
