// The external-runner's Watch command (plugins/logic-fm/hooks/watch-worker.sh):
// it returns soon after the worker says something, with everything said in
// the batch window, and only at its cap when the worker is silent.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "../plugins/logic-fm/hooks/watch-worker.sh");
const json = (v: unknown) => JSON.stringify(v);

const said = (text: string) =>
  json({ type: "item.completed", item: { type: "agent_message", text } });
const ran = (command: string, exit: number | null, started = false) =>
  json({
    type: started ? "item.started" : "item.completed",
    item: { type: "command_execution", command: `/bin/bash -lc '${command}'`, exit_code: exit },
  });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "watch-worker-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function job(engine: string, lines: string[]) {
  writeFileSync(join(dir, "params"), `${engine}\n${dir}\n1800\n`);
  writeFileSync(join(dir, "stream.jsonl"), lines.map((l) => `${l}\n`).join(""));
}

const add = (...lines: string[]) =>
  appendFileSync(join(dir, "stream.jsonl"), lines.map((l) => `${l}\n`).join(""));

async function watch(env: { batch: number; max: number }, during?: () => Promise<void>) {
  const began = Date.now();
  const p = Bun.spawn(["bash", SCRIPT, dir, String(env.max)], {
    env: { ...process.env, WATCH_BATCH: String(env.batch) },
    stdout: "pipe",
    stderr: "pipe",
  });
  await during?.();
  const out = await new Response(p.stdout).text();
  expect(await p.exited).toBe(0);
  return { out, secs: (Date.now() - began) / 1000 };
}

const status = (out: string) => out.trim().split("\n").at(-1)?.split(":")[0];

test("messages in the batch window come back in one UPDATE, with the current command", async () => {
  job("codex", [said("  First finding.  "), ran("cargo test", null, true)]);
  const { out, secs } = await watch({ batch: 2, max: 60 }, async () => {
    await Bun.sleep(500);
    add(said("Second finding,\nover two lines."));
  });
  expect(status(out)).toBe("UPDATE");
  expect(out).toContain("worker said:\n  First finding.\n  Second finding,\n  over two lines.\n");
  expect(out).toContain("now running: cargo test");
  expect(secs).toBeLessThan(10);
});

test("a silent worker returns only at the cap, without tool chatter as messages", async () => {
  job("codex", [ran("ls", null, true), ran("ls", 0)]);
  const { out, secs } = await watch({ batch: 1, max: 2 });
  expect(status(out)).toBe("RUNNING");
  expect(out).not.toContain("worker said:");
  expect(out).toContain("last command: ls (exit 0)");
  expect(out).toContain("1 commands, 0 edits since the last report");
  expect(secs).toBeGreaterThanOrEqual(2);
});

test("each call reports only what came after the previous one", async () => {
  job("codex", [said("old news")]);
  expect((await watch({ batch: 1, max: 5 })).out).toContain("old news");
  add(said("new news"));
  const { out } = await watch({ batch: 1, max: 5 });
  expect(out).toContain("new news");
  expect(out).not.toContain("old news");
});

test("agy reply pieces print as one message; tool steps alone do not end the call", async () => {
  const step = (s: Record<string, unknown>) => json({ event: "step_update", step_update: s });
  job("agy", [
    step({ step_index: 2, state: "DONE", step_type: "agent_response", usage: {} }),
    step({
      step_index: 3,
      state: "DONE",
      step_type: "tool",
      tool_name: "run_command",
      tool_info: {
        parameters: { CommandLine: "git status" },
        output: "Command exited with code 0.",
      },
    }),
    step({ step_index: 4, state: "ACTIVE", step_type: "agent_response", text_delta: "The plan " }),
    step({
      step_index: 4,
      state: "ACTIVE",
      step_type: "agent_response",
      text_delta: "is written.",
    }),
  ]);
  const { out } = await watch({ batch: 1, max: 30 });
  expect(status(out)).toBe("UPDATE");
  expect(out).toContain("worker said:\n  The plan is written.\n");
  expect(out).toContain("last command: git status (exit 0)");
});

test("an exit file ends the call at once with the final message", async () => {
  job("codex", [said("all done")]);
  writeFileSync(join(dir, "exit"), "0\n");
  writeFileSync(join(dir, "last.txt"), "FINAL\n");
  const { out, secs } = await watch({ batch: 30, max: 60 });
  expect(out).toContain("all done");
  expect(out).toContain("DONE exit 0\n--- final message ---\nFINAL");
  expect(secs).toBeLessThan(5);
});
