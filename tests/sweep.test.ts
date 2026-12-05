// Which finished subagents a sweep stops (plugins/logic-fm/hooks/sweep.ts).
import { expect, test } from "bun:test";

import {
  SWEEP_QUIET_MS,
  sweepable,
  sweptNote,
  sweptNotice,
  type SweepAgent,
} from "../plugins/logic-fm/hooks/sweep";

const NOW = 100 * 60_000;
const LONG_AGO = NOW - SWEEP_QUIET_MS;
const JUST_NOW = NOW - SWEEP_QUIET_MS + 1;

function agent(id: string, patch: Partial<SweepAgent> = {}): SweepAgent {
  return {
    id,
    kind: "local_agent",
    type: "general-purpose",
    status: "waiting",
    taskStatus: "completed",
    description: `task of ${id}`,
    ...patch,
  };
}

const running = (id: string, patch: Partial<SweepAgent> = {}) =>
  agent(id, { status: "running", taskStatus: "running", ...patch });

const ids = (agents: readonly SweepAgent[]) => agents.map((a) => a.id);
const quiet = (...names: string[]) => new Map(names.map((id) => [id, LONG_AGO]));

test("an agent that ended its turn and is held by what it started is stopped once quiet", () => {
  expect(ids(sweepable([agent("a")], quiet("a"), NOW))).toEqual(["a"]);
  expect(ids(sweepable([agent("a")], new Map([["a", JUST_NOW]]), NOW))).toEqual([]);
});

test("an agent with no time on record is never stopped", () => {
  expect(ids(sweepable([agent("a")], new Map(), NOW))).toEqual([]);
});

test("running, plainly finished, idle, failed and plugin-spawned agents and teammates are left alone", () => {
  const agents = [
    running("run"),
    agent("pending", { status: "pending", taskStatus: "pending" }),
    // Ended with nothing holding it: the engine drops it, TaskStop refuses it.
    agent("done", { status: "completed" }),
    // Finished and parked: the person talked to it, or it ended seconds ago.
    agent("idle", { status: "idle" }),
    agent("failed", { status: "failed", taskStatus: "failed" }),
    agent("killed", { status: "killed", taskStatus: "killed" }),
    // Wrapping up its turn: the task is completed and the loop still runs.
    agent("finalizing", { status: "running" }),
    // A teammate waits between turns; that is its ordinary state.
    agent("mate", { kind: "in_process_teammate", status: "waiting", taskStatus: "running" }),
    agent("mate2", { kind: "in_process_teammate" }),
    // Spawned by a plugin, which ends its own agents.
    agent("plugin", { spawnedBy: "some-plugin" }),
  ];
  expect(ids(sweepable(agents, quiet(...ids(agents)), NOW))).toEqual([]);
});

test("an agent with a running agent anywhere under it is left alone", () => {
  const agents = [
    agent("top"),
    agent("mid", { parentId: "top" }),
    running("leaf", { parentId: "mid" }),
    agent("other"),
  ];
  expect(ids(sweepable(agents, quiet("top", "mid", "leaf", "other"), NOW))).toEqual(["other"]);
});

test("an agent whose child was active lately waits for the child", () => {
  const agents = [agent("top"), agent("child", { parentId: "top" })];
  const times = new Map([
    ["top", LONG_AGO],
    ["child", JUST_NOW],
  ]);
  expect(ids(sweepable(agents, times, NOW))).toEqual([]);
});

test("children are stopped before their parents, and finished children do not block", () => {
  const agents = [
    agent("top"),
    agent("child", { parentId: "top" }),
    agent("grandchild", { parentId: "child" }),
    agent("done", { parentId: "top", status: "completed" }),
    agent("killed", { parentId: "child", status: "killed", taskStatus: "killed" }),
    // Its parent is no longer listed.
    agent("orphan", { parentId: "long-gone" }),
  ];
  const order = ids(sweepable(agents, quiet(...ids(agents)), NOW));
  expect(new Set(order)).toEqual(new Set(["top", "child", "grandchild", "orphan"]));
  expect(order.indexOf("grandchild")).toBeLessThan(order.indexOf("child"));
  expect(order.indexOf("child")).toBeLessThan(order.indexOf("top"));
});

test("an idle child holds its parent back", () => {
  const agents = [agent("top"), agent("child", { parentId: "top", status: "idle" })];
  expect(ids(sweepable(agents, quiet("top", "child"), NOW))).toEqual([]);
});

test("keep holds an agent back, and everything above it", () => {
  const agents = [agent("top"), agent("kept", { parentId: "top", type: "runner" }), agent("free")];
  const keep = (a: SweepAgent) => a.type === "runner";
  expect(ids(sweepable(agents, quiet("top", "kept", "free"), NOW, keep))).toEqual(["free"]);
});

test("a loop of parents stops nothing and ends", () => {
  const agents = [agent("a", { parentId: "b" }), agent("b", { parentId: "a" })];
  expect(ids(sweepable(agents, quiet("a", "b"), NOW))).toEqual([]);
});

test("what a sweep says names each stopped agent", () => {
  const stopped = [agent("a1", { description: "Build one" }), agent("b2")];
  const note = sweptNote(stopped);
  for (const a of stopped) {
    expect(note).toContain(a.id);
    expect(note).toContain(a.description);
    expect(sweptNotice(stopped)).toContain(a.description);
  }
});
