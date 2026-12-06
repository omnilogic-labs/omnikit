// A worker job's live feed: what its stream.jsonl says, parsed a bounded chunk
// at a time from a saved byte offset. register.tsx reads the bytes and runs
// this only while someone looks at the job (the external-runner's transcript or
// the /workers pane); these functions are pure.
//
// codex exec --json: {"type":"item.started"|"item.completed","item":{...}} with
// item.type agent_message (text), reasoning (text), command_execution
// (command, exit_code), file_change (changes[].path); plus top-level error and
// turn.failed events.
// agy --output-format stream-json: {"event":"step_update","step_update":{...}}
// with step_type agent_response (text_delta pieces, state DONE at the end) or
// tool (tool_name, tool_info.parameters, state ACTIVE then DONE; run_command's
// output starts "Command exited with code N."), and a final result event.
// fake: {"type":"item","text":...} lines.

import type { FeedItem, FeedKind, WorkerEngine, WorkerFeed } from "../types";

// The most bytes one tick reads.
export const READ_MAX = 256 * 1024;
// A feed that starts on a running job reads back this far, not from the start.
export const CATCHUP_BYTES = 64 * 1024;
// Items kept per feed, and characters per item.
export const FEED_MAX = 60;
export const TEXT_MAX = 300;
// The most items one transcript notice lists; older ones are counted.
export const NOTICE_MAX = 8;

export function emptyFeed(offset = 0): WorkerFeed {
  return {
    offset,
    aligned: offset === 0,
    draft: null,
    items: [],
    seq: 0,
    shown: 0,
    message: "",
    command: null,
    commands: 0,
    edits: 0,
  };
}

// Whitespace collapsed, trimmed, and cut to max characters.
export function oneLine(text: string, max = TEXT_MAX): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

// UTF-8 to text, for the complete lines of a chunk (TextDecoder is not
// promised in a hooks module). A bad sequence becomes U+FFFD.
export function decodeUtf8(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i] ?? 0;
    let cp = 0xfffd;
    let n = 1;
    if (b < 0x80) cp = b;
    else if (b >= 0xc0 && b < 0xe0) [cp, n] = [b & 0x1f, 2];
    else if (b >= 0xe0 && b < 0xf0) [cp, n] = [b & 0x0f, 3];
    else if (b >= 0xf0 && b < 0xf8) [cp, n] = [b & 0x07, 4];
    if (n > 1) {
      let ok = i + n <= bytes.length;
      for (let k = 1; ok && k < n; k++) {
        const c = bytes[i + k] ?? 0;
        if ((c & 0xc0) !== 0x80) ok = false;
        else cp = (cp << 6) | (c & 0x3f);
      }
      if (!ok) [cp, n] = [0xfffd, 1];
    }
    out += String.fromCodePoint(cp);
    i += n;
  }
  return out;
}

export type Chunk = { lines: string[]; offset: number; aligned: boolean };

// The complete lines in bytes read at offset; a partial last line waits for the
// next read. A chunk that is not aligned drops everything up to its first
// newline. A chunk of max bytes with no newline at all (one huge line) is
// skipped whole.
export function splitChunk(
  bytes: Uint8Array,
  offset: number,
  aligned: boolean,
  max = READ_MAX
): Chunk {
  const last = bytes.lastIndexOf(0x0a);
  if (last < 0) {
    return bytes.length >= max
      ? { lines: [], offset: offset + bytes.length, aligned: false }
      : { lines: [], offset, aligned };
  }
  const start = aligned ? 0 : bytes.indexOf(0x0a) + 1;
  const text = start > last ? "" : decodeUtf8(bytes.subarray(start, last));
  const lines = text
    .split("\n")
    .map((l) => l.replace(/\r$/, ""))
    .filter((l) => l.trim() !== "");
  return { lines, offset: offset + last + 1, aligned: true };
}

// codex runs each command as /bin/bash -lc '<command>': show the command.
export function shortCommand(command: string): string {
  const m = /^\S*\bbash -l?c '([\s\S]*)'$/.exec(command.trim());
  return oneLine(m ? (m[1] ?? "").replaceAll(`'\\''`, "'") : command);
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
const str = (v: unknown): string => (typeof v === "string" ? v : "");

// Adds the effects of the new lines to a copy of feed. now is when they were
// read: a command's elapsed time counts from the tick that saw it start.
export function parseLines(
  feed: WorkerFeed,
  engine: WorkerEngine,
  lines: readonly string[],
  now: number
): WorkerFeed {
  const f: WorkerFeed = { ...feed, items: [...feed.items] };
  const add = (kind: FeedKind, text: string, extra: Partial<FeedItem> = {}) => {
    const line = oneLine(text);
    if (line === "") return;
    f.items.push({ kind, text: line, ...extra });
    f.seq += 1;
    if (kind === "say") f.message = oneLine(text, 200);
  };
  const start = (text: string) => {
    f.command = { text: oneLine(text), startedAt: now, endedAt: null, exit: null };
  };
  const end = (text: string, exit: number | null) => {
    const cmd = oneLine(text);
    const began = f.command !== null && f.command.text === cmd ? f.command.startedAt : null;
    f.command = { text: cmd, startedAt: began ?? now, endedAt: now, exit };
    f.commands += 1;
    add("run", cmd, { exit, ms: began === null ? null : now - began });
  };
  const flush = () => {
    if (f.draft !== null) add("say", f.draft.text);
    f.draft = null;
  };

  for (const line of lines) {
    let ev: Json;
    try {
      ev = obj(JSON.parse(line));
    } catch {
      continue;
    }
    if (engine === "codex") {
      const type = str(ev.type);
      const item = obj(ev.item);
      const kind = str(item.type);
      if (type === "item.started" && kind === "command_execution") {
        start(shortCommand(str(item.command)));
      } else if (type === "item.completed") {
        if (kind === "agent_message") add("say", str(item.text));
        else if (kind === "reasoning") add("think", str(item.text));
        else if (kind === "command_execution") {
          const exit = typeof item.exit_code === "number" ? item.exit_code : null;
          end(shortCommand(str(item.command)), exit);
        } else if (kind === "file_change") {
          const changes = Array.isArray(item.changes) ? item.changes : [];
          const paths = changes.map((c) => str(obj(c).path)).filter((p) => p !== "");
          f.edits += paths.length;
          add("edit", paths.join(", "));
        }
      } else if (type === "error") add("error", str(ev.message));
      else if (type === "turn.failed") add("error", str(obj(ev.error).message) || "turn failed");
    } else if (engine === "agy") {
      if (str(ev.event) === "result") {
        flush();
        const status = str(obj(ev.result).status);
        if (status !== "" && status !== "SUCCESS") add("error", `result ${status}`);
        continue;
      }
      const step = obj(ev.step_update);
      const type = str(step.step_type);
      const index = typeof step.step_index === "number" ? step.step_index : -1;
      if (type === "agent_response") {
        if (f.draft !== null && f.draft.step !== index) flush();
        const delta = str(step.text_delta);
        if (delta !== "") f.draft = { step: index, text: (f.draft?.text ?? "") + delta };
        if (str(step.state) === "DONE") flush();
      } else if (type === "tool") {
        if (f.draft !== null) flush();
        const tool = str(step.tool_name);
        const info = obj(step.tool_info);
        const params = obj(info.parameters);
        const done = str(step.state) === "DONE";
        if (tool === "run_command") {
          const cmd = str(params.CommandLine);
          if (!done) start(cmd);
          else {
            const m = /exited with code (-?\d+)/.exec(str(info.output));
            end(cmd, m ? Number(m[1]) : null);
          }
        } else if (done && /^(edit|write|replace|create)_?file/.test(tool)) {
          const path = str(params.Path) || str(params.TargetFile) || str(params.path);
          f.edits += 1;
          add("edit", path || tool);
        }
      }
    } else {
      add("say", str(ev.text) || line);
    }
  }
  if (f.items.length > FEED_MAX) f.items = f.items.slice(-FEED_MAX);
  return f;
}

function mmss(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

// One line for an item.
export function itemLine(item: FeedItem): string {
  switch (item.kind) {
    case "say":
      return `said: ${item.text}`;
    case "think":
      return `thinking: ${item.text}`;
    case "edit":
      return `edited: ${item.text}`;
    case "error":
      return `error: ${item.text}`;
    case "run": {
      const facts = [
        item.exit === null || item.exit === undefined ? null : `exit ${item.exit}`,
        item.ms === null || item.ms === undefined ? null : mmss(item.ms),
      ].filter((s) => s !== null);
      return `ran: ${item.text}${facts.length > 0 ? ` (${facts.join(", ")})` : ""}`;
    }
  }
}

// The command now running with its elapsed time, or the last one and its
// exit, then the counts.
export function statusLine(feed: WorkerFeed, now: number): string {
  const c = feed.command;
  const cmd =
    c === null
      ? "no command yet"
      : c.endedAt === null
        ? `running: ${c.text} (${mmss(now - c.startedAt)})`
        : `last: ${c.text}${c.exit === null ? "" : ` (exit ${c.exit})`}`;
  return `${cmd} · ${feed.commands} commands, ${feed.edits} edits`;
}

// The text of one transcript notice: the items not yet shown (at most
// NOTICE_MAX, older ones counted), then the status line.
export function noticeText(
  label: string,
  feed: WorkerFeed,
  now: number
): { text: string; shown: number } | null {
  const fresh = Math.min(feed.seq - feed.shown, feed.items.length);
  if (feed.seq <= feed.shown) return null;
  const items = feed.items.slice(-Math.min(fresh, NOTICE_MAX));
  const skipped = feed.seq - feed.shown - items.length;
  const lines = [
    `${label}${skipped > 0 ? ` (${skipped} earlier events not shown)` : ""}`,
    ...items.map((i) => `  ${itemLine(i)}`),
    `  ${statusLine(feed, now)}`,
  ];
  return { text: lines.join("\n"), shown: feed.seq };
}
