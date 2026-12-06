// A worker job's live feed (plugins/logic-fm/hooks/worker-stream.ts).
import { expect, test } from "bun:test";

import {
  FEED_MAX,
  NOTICE_MAX,
  emptyFeed,
  itemLine,
  noticeText,
  parseLines,
  shortCommand,
  splitChunk,
  statusLine,
} from "../plugins/logic-fm/hooks/worker-stream";

const enc = (s: string) => new TextEncoder().encode(s);
const json = (v: unknown) => JSON.stringify(v);

// codex exec --json, as a real job writes it.
const CODEX = [
  json({ type: "thread.started", thread_id: "01a24a34-8e72-7762-8f47-87f5b0903677" }),
  json({ type: "turn.started" }),
  json({
    type: "item.completed",
    item: { id: "item_0", type: "agent_message", text: "  I'll read\nAGENTS.md first.  " },
  }),
  json({
    type: "item.completed",
    item: { id: "item_1", type: "reasoning", text: "**Checking the ledger**" },
  }),
  json({
    type: "item.started",
    item: {
      id: "item_2",
      type: "command_execution",
      command: "/bin/bash -lc 'cat AGENTS.md'",
      exit_code: null,
      status: "in_progress",
      aggregated_output: "",
    },
  }),
  json({
    type: "item.completed",
    item: {
      id: "item_2",
      type: "command_execution",
      command: "/bin/bash -lc 'cat AGENTS.md'",
      exit_code: 0,
      status: "completed",
      aggregated_output: "# AGENTS.md",
    },
  }),
  json({
    type: "item.completed",
    item: {
      id: "item_3",
      type: "file_change",
      changes: [
        { path: "/w/a.md", kind: "add" },
        { path: "/w/b.md", kind: "update" },
      ],
      status: "completed",
    },
  }),
  json({
    type: "item.started",
    item: {
      id: "item_4",
      type: "command_execution",
      command: "/bin/bash -lc './x bar --branch'",
      exit_code: null,
      status: "in_progress",
    },
  }),
];

// agy --output-format stream-json, as a real job writes it.
const step = (s: Record<string, unknown>) =>
  json({ event: "step_update", step_update: { conversation_id: "c1", ...s } });
const AGY = [
  json({ event: "init", conversation_id: "c1", init: { cwd: "/w", tools: [] } }),
  step({ step_index: 0, state: "DONE", step_type: "user_input" }),
  step({ step_index: 2, state: "DONE", step_type: "agent_response", usage: {} }),
  step({
    step_index: 3,
    state: "ACTIVE",
    step_type: "tool",
    tool_name: "run_command",
    tool_info: { name: "run_command", parameters: { CommandLine: "git status" } },
  }),
  step({
    step_index: 3,
    state: "DONE",
    step_type: "tool",
    tool_name: "run_command",
    tool_info: {
      name: "run_command",
      parameters: { CommandLine: "git status" },
      output: "Command exited with code 1.\n\nCommand output:\n...",
    },
  }),
  step({
    step_index: 4,
    state: "DONE",
    step_type: "tool",
    tool_name: "read_file",
    tool_info: { parameters: { Path: "/w/x" } },
  }),
  step({
    step_index: 5,
    state: "DONE",
    step_type: "tool",
    tool_name: "edit_file",
    tool_info: { parameters: { Path: "/w/plan.md" } },
  }),
  step({ step_index: 6, state: "ACTIVE", step_type: "agent_response", text_delta: "The plan " }),
  step({ step_index: 6, state: "ACTIVE", step_type: "agent_response", text_delta: "is written." }),
  step({ step_index: 6, state: "DONE", step_type: "agent_response", usage: {} }),
  json({ event: "result", result: { status: "SUCCESS", response: "The plan is written." } }),
];

test("codex: messages, reasoning, commands with exit codes and edits", () => {
  const f = parseLines(emptyFeed(), "codex", CODEX.slice(0, 5), 1_000);
  expect(f.command).toEqual({ text: "cat AGENTS.md", startedAt: 1_000, endedAt: null, exit: null });
  const g = parseLines(f, "codex", CODEX.slice(5), 4_000);
  expect(g.items.map(itemLine)).toEqual([
    "said: I'll read AGENTS.md first.",
    "thinking: **Checking the ledger**",
    "ran: cat AGENTS.md (exit 0, 00:03)",
    "edited: /w/a.md, /w/b.md",
  ]);
  expect(g.message).toBe("I'll read AGENTS.md first.");
  expect(g.commands).toBe(1);
  expect(g.edits).toBe(2);
  expect(statusLine(g, 9_000)).toBe("running: ./x bar --branch (00:05) · 1 commands, 2 edits");
  // The input feed is not changed.
  expect(f.items).toHaveLength(2);
});

test("agy: reply pieces join into one message; run_command and edits are counted", () => {
  // The reply arrives across two reads.
  const f = parseLines(emptyFeed(), "agy", AGY.slice(0, 8), 1_000);
  expect(f.draft).toEqual({ step: 6, text: "The plan " });
  const g = parseLines(f, "agy", AGY.slice(8), 2_000);
  expect(g.items.map(itemLine)).toEqual([
    "ran: git status (exit 1, 00:00)",
    "edited: /w/plan.md",
    "said: The plan is written.",
  ]);
  expect(g.message).toBe("The plan is written.");
  expect(g.draft).toBeNull();
  expect([g.commands, g.edits]).toEqual([1, 1]);
  expect(statusLine(g, 2_000)).toBe("last: git status (exit 1) · 1 commands, 1 edits");
});

test("a failed agy result and a codex error are shown; junk lines are skipped", () => {
  const f = parseLines(
    emptyFeed(),
    "agy",
    ["not json", json({ event: "result", result: { status: "ERROR" } })],
    0
  );
  expect(f.items.map(itemLine)).toEqual(["error: result ERROR"]);
  const g = parseLines(
    emptyFeed(),
    "codex",
    [json({ type: "turn.failed", error: { message: "quota" } })],
    0
  );
  expect(g.items.map(itemLine)).toEqual(["error: quota"]);
});

test("long text is cut to one line; the feed keeps only its newest items", () => {
  const long = json({
    type: "item.completed",
    item: { type: "agent_message", text: "word ".repeat(200) },
  });
  const f = parseLines(emptyFeed(), "codex", [long], 0);
  expect(f.items[0]?.text.length).toBeLessThanOrEqual(300);
  expect(f.items[0]?.text.endsWith("...")).toBe(true);
  expect(f.message.length).toBeLessThanOrEqual(200);
  const many = Array.from({ length: FEED_MAX + 5 }, (_, i) =>
    json({ type: "item.completed", item: { type: "agent_message", text: `m${i}` } })
  );
  const g = parseLines(emptyFeed(), "codex", many, 0);
  expect(g.items).toHaveLength(FEED_MAX);
  expect(g.seq).toBe(FEED_MAX + 5);
  expect(g.items.at(-1)?.text).toBe(`m${FEED_MAX + 4}`);
});

test("splitChunk keeps a partial last line for the next read", () => {
  const bytes = enc('{"a":1}\n{"b":2}\n{"c":');
  const c = splitChunk(bytes, 100, true);
  expect(c.lines).toEqual(['{"a":1}', '{"b":2}']);
  expect(c.offset).toBe(100 + 16);
  expect(c.aligned).toBe(true);
  // Nothing complete yet: the offset stays.
  expect(splitChunk(enc('{"c":'), 116, true)).toEqual({ lines: [], offset: 116, aligned: true });
});

test("splitChunk drops the cut first line of an unaligned read and counts bytes, not characters", () => {
  const text = 'tail of a line\n{"t":"I’ll go"}\n';
  const c = splitChunk(enc(text), 0, false);
  expect(c.lines).toEqual(['{"t":"I’ll go"}']);
  expect(c.offset).toBe(enc(text).length);
  // One huge line with no newline in a full read is skipped whole.
  const huge = splitChunk(new Uint8Array(64).fill(0x41), 0, true, 64);
  expect(huge).toEqual({ lines: [], offset: 64, aligned: false });
});

test("shortCommand unwraps codex's bash -lc and its quoting", () => {
  expect(shortCommand(`/bin/bash -lc 'echo '\\''hi'\\'' && ls'`)).toBe("echo 'hi' && ls");
  expect(shortCommand("git status")).toBe("git status");
});

test("a notice lists the items not yet shown, at most NOTICE_MAX, and counts the rest", () => {
  const many = Array.from({ length: NOTICE_MAX + 3 }, (_, i) =>
    json({ type: "item.completed", item: { type: "agent_message", text: `m${i}` } })
  );
  const f = parseLines(emptyFeed(), "codex", many, 0);
  const n = noticeText("codex job ab12cd34", f, 0);
  expect(n?.shown).toBe(NOTICE_MAX + 3);
  const lines = n?.text.split("\n") ?? [];
  expect(lines[0]).toBe("codex job ab12cd34 (3 earlier events not shown)");
  expect(lines[1]).toBe("  said: m3");
  expect(lines.at(-1)).toBe("  no command yet · 0 commands, 0 edits");
  expect(noticeText("x", { ...f, shown: f.seq }, 0)).toBeNull();
});
