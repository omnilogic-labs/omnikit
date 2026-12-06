export type WorkerEngine = "codex" | "agy" | "fake";

export type WorkerStatus = "running" | "done" | "failed";

export type WorkerJob = {
  id: string;
  sessionId: string;
  engine: WorkerEngine;
  cwd: string;
  task: string;
  dir: string;
  taskId: string | null;
  // The external-runner agent that started the job, whose transcript gets its
  // live feed; null when no agent did.
  agentId: string | null;
  timeoutSec: number;
  // stream.jsonl's size at the last poll, in bytes.
  bytes: number;
  lastLine: string;
  status: WorkerStatus;
  exitCode: number | null;
  error: string | null;
  startedAt: number;
  endedAt: number | null;
};

// One thing a worker did, as its live feed shows it.
export type FeedKind = "say" | "think" | "run" | "edit" | "error";

export type FeedItem = {
  kind: FeedKind;
  text: string;
  // run: the command's exit code (null when the engine gave none) and how long
  // it took (null when its start was not seen).
  exit?: number | null;
  ms?: number | null;
};

// The command a worker is running, or ran last.
export type FeedCommand = {
  text: string;
  startedAt: number;
  endedAt: number | null;
  exit: number | null;
};

// A job's live feed, parsed from stream.jsonl only while someone looks at it.
export type WorkerFeed = {
  // Bytes of stream.jsonl parsed so far; aligned is false while the offset may
  // sit inside a line (a feed that started near the end of a long stream).
  offset: number;
  aligned: boolean;
  // An agy reply still arriving in pieces.
  draft: { step: number; text: string } | null;
  // The newest items, oldest first; seq counts every item ever added, and
  // shown is the seq already sent to the runner's transcript.
  items: FeedItem[];
  seq: number;
  shown: number;
  // The worker's latest message, one line.
  message: string;
  command: FeedCommand | null;
  commands: number;
  edits: number;
};

// What the band above the prompt shows about omsg mail.
export type MailBand = {
  // Unread mail for the owner.
  owner: number;
};

declare module "claude-code" {
  interface PluginState {
    "logic-fm": { jobs: WorkerJob[]; mail: MailBand; feeds: Record<string, WorkerFeed> };
  }
  interface PluginComponents {
    // A worker feed notice in the external-runner's transcript.
    "logic-fm": { worker: { text: string; data?: unknown } };
  }
}
