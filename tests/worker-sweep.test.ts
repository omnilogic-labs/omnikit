// What /sweep reports (plugins/logic-fm/hooks/worker-sweep.ts).
import { expect, test } from "bun:test";

import {
  STALE_AFTER_MS,
  idleLanes,
  jobLines,
  ledgerLines,
  sweepPrompt,
  sweepReport,
  type SweepJob,
} from "../plugins/logic-fm/hooks/worker-sweep";

const NOW = 1_000 * 60_000;
const job = (id: string, patch: Partial<SweepJob> = {}): SweepJob => ({
  id,
  engine: "codex",
  status: "running",
  exitCode: null,
  startedAt: NOW - 30 * 60_000,
  endedAt: null,
  timeoutSec: 1800,
  ...patch,
});

test("jobs: finished since the last sweep, running, and stale", () => {
  const lines = jobLines(
    [
      job("done0001", { status: "done", exitCode: 0, endedAt: NOW - 60_000 }),
      job("old00001", { status: "done", exitCode: 0, endedAt: NOW - 90 * 60_000 }),
      job("busy0001"),
      job("quiet001"),
      job("late0001", { startedAt: NOW - 40 * 60_000 }),
    ],
    {
      outputAt: {
        busy0001: NOW - 2 * 60_000,
        quiet001: NOW - STALE_AFTER_MS,
        late0001: NOW - 60_000,
      },
      summary: { done0001: "all checks pass" },
    },
    NOW,
    NOW - 60 * 60_000
  );
  expect(lines[0]).toBe("Workers: 1 finished since the last sweep, 1 running, 2 stale");
  expect(lines).toContain("  done codex done0001 exit 0: all checks pass");
  expect(lines.some((l) => l.includes("old00001"))).toBe(false);
  expect(lines).toContain("  running codex busy0001 30 min old, output 2 min ago");
  expect(lines).toContain("  STALE codex quiet001 30 min old, output 20 min ago");
  // Past its own time limit, even with fresh output.
  expect(lines.some((l) => l.startsWith("  STALE codex late0001"))).toBe(true);
});

test("ledger: the status head and its disk line", () => {
  const status = [
    "Run #1: Ship it",
    "Now:",
    "  Wave 2",
    ...Array.from({ length: 12 }, (_, i) => `line ${i}`),
    "",
    "Disk: 81% used, 9G free on /",
  ].join("\n");
  const lines = ledgerLines(status);
  expect(lines[0]).toBe("Ledger:");
  expect(lines).toHaveLength(10);
  expect(lines.at(-1)).toBe("  Disk: 81% used, 9G free on /");
  expect(ledgerLines("")).toEqual([]);
});

test("lanes: only clean ones idle for more than a day", () => {
  const now = 10 * 86400;
  const listing = [
    `old\tclean\t${now - 2 * 86400}\t/w/old`,
    `dirty\tdirty\t${now - 3 * 86400}\t/w/dirty`,
    `fresh\tclean\t${now - 3600}\t/w/fresh`,
  ].join("\n");
  expect(idleLanes(listing, now)).toEqual([
    "Lanes clean and idle over a day (release them):",
    "  old (2d idle, /w/old)",
  ]);
  expect(idleLanes("", now)).toEqual([]);
});

test("the report joins the parts, and the prompt asks the session to act", () => {
  const report = sweepReport([
    ["Workers: 0 finished since the last sweep, 0 running, 0 stale"],
    [],
  ]);
  expect(report).toBe("Workers: 0 finished since the last sweep, 0 running, 0 stale");
  expect(sweepPrompt(report)).toContain("Act on what needs it");
  expect(sweepPrompt(report).endsWith(report)).toBe(true);
});
