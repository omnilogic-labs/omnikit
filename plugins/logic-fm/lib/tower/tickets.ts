import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { told } from "./roles";
import { find, load, output, type Settings, stateDir, toolEnv } from "./settings";

const USAGE = `Usage: tickets "<request>"

Asks someone who has the tickets at hand to file, change, find or read them, in plain words, and prints the
answer. They can also read chirp, so "file #123" is enough for something said there. They start afresh each
time, so a request has to make sense by itself. One request can hold several things.`;

/** Like Tower, it has a list of tools for a lock: one that looks after tickets and one that reads chirp. */
export function command(s: Settings): string[] {
  const server = { command: process.execPath, args: [join(import.meta.dir, "server.ts"), "tickets"] };
  return [
    ...s.tickets,
    ...["--system-prompt", told(s, "tickets"), "--tools", ""],
    ...["--mcp-config", JSON.stringify({ mcpServers: { tower: server } }), "--strict-mcp-config"],
    ...["--allowedTools", "mcp__tower__*"],
  ];
}

async function main(argv: string[]) {
  const request = argv.join(" ").trim();
  if (!request || ["--help", "-h", "help"].includes(request)) return console.log(USAGE);
  const path = find();
  const s = load(path);
  const { out, err, code } = await output(command(s), { cwd: s.repo, env: toolEnv(path), stdin: request, timeout: 570_000 });
  const answer = out.trim();
  appendFileSync(join(stateDir(s), "tickets.log"), `[${new Date().toISOString()}] ${request}\n\n${answer || err.trim()}\n\n---\n\n`);
  if (code !== 0) throw new Error((answer || err.trim()).slice(0, 500) || `${s.tickets[0]} ended with ${code}`);
  console.log(answer);
}

if (import.meta.main) {
  await main(process.argv.slice(2)).catch((e) => {
    console.error(`tickets: ${e.message}`);
    process.exitCode = 1;
  });
}
