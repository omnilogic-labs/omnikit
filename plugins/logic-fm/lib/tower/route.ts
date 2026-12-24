import { readFileSync } from "node:fs";
import { find, load, output, type Settings, toolEnv } from "./settings";

const USAGE = `Usage: route <ticket>
       route land

Prints the command to start an agent with, its model and effort included, and why. Claude picks it
from a list the owner keeps, unless the ticket is marked with something the settings already decide.
\`route land\` picks one for landing finished branches.`;

const fill = (cmd: string[], ticket: string) => cmd.map((a) => a.replaceAll("{ticket}", ticket));

const LANDING = "Land several finished branches together: merge them, sort out conflicts, test the result once and put it on the main branch.";

/** The commands the list offers: the ones it writes out in full. */
export function commands(s: Settings, list: string, only?: string): string[] {
  const found = [...list.matchAll(/`([a-z]+)( --?[^`]+)`/g)].filter(([, cli]) => s.tools[cli] && (!only || cli === only));
  return found.map(([, cli, options]) => cli + options);
}

export function question(list: string, choices: string[], job: string): string {
  return `Pick who should do a job, going by this list:

<list>
${list.trim()}
</list>

The job:

<job>
${job.trim()}
</job>

Answer with one line of JSON and nothing else: {"command": ${choices.map((c) => JSON.stringify(c)).join(" or ")}, "why": "a few words"}`;
}

export function parseAnswer(choices: string[], text: string): { command: string; why: string } {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error(`no answer to use: ${text.trim().slice(0, 200)}`);
  const a = JSON.parse(json);
  if (!choices.includes(a.command)) throw new Error(`it picked ${a.command}, which isn't on the list`);
  return { command: a.command, why: String(a.why ?? "") };
}

async function main(argv: string[]) {
  const id = (argv[0] ?? "").replace("#", "");
  if (!id || id.startsWith("-") || id === "help") return console.log(USAGE);
  const path = find();
  const s = load(path);
  const opts = { cwd: s.repo, env: toolEnv(path) };

  const landing = id === "land";
  if (s.route.field && !landing) {
    const field = await output(fill(s.route.field, id), opts);
    if (field.code !== 0) throw new Error(field.err.trim().slice(0, 500));
    const value = field.out.trim().split("\n")[0];
    const known = s.route.map[value];
    if (known && !known.length) return console.log(`nobody: the ticket is marked ${value}`);
    if (known) return console.log(`${known.join(" ")}\nThe ticket is marked ${value}.`);
  }
  const ticket = landing ? { out: LANDING, err: "", code: 0 } : await output(fill(s.ticket, id), opts);
  if (ticket.code !== 0) throw new Error(ticket.err.trim().slice(0, 500));
  if (!ticket.out.trim()) throw new Error(`\`${fill(s.ticket, id).join(" ")}\` printed nothing`);
  const list = readFileSync(s.route.models, "utf8");
  // Only Claude lands.
  const choices = commands(s, list, landing ? "claude" : undefined);
  if (!choices.length) throw new Error(`${s.route.models} has no command to pick`);
  const picked = await output(s.route.ask, { ...opts, stdin: question(list, choices, ticket.out.slice(0, 40_000)) });
  if (picked.code !== 0) throw new Error(`${s.route.ask[0]} failed: ${(picked.err || picked.out).trim().slice(0, 300)}`);
  const a = parseAnswer(choices, picked.out);
  console.log(`${a.command}\n${a.why}`);
}

if (import.meta.main) {
  await main(process.argv.slice(2)).catch((e) => {
    console.error(`route: ${e.message}`);
    process.exitCode = 1;
  });
}
