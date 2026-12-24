import { commands, models, routing } from "./roles";
import { find, load, output, toolEnv } from "./settings";

const USAGE = `Usage: route <ticket>
       route land

Prints the command to start an agent with, its model and effort included, and why. Claude picks it
from the list in the repo's .agents/tower/router.md, unless the ticket is marked with something the settings already decide.
\`route land\` picks one for landing finished branches.`;

const fill = (cmd: string[], ticket: string) => cmd.map((a) => a.replaceAll("{ticket}", ticket));

const LANDING = "Land several finished branches together: merge them, sort out conflicts, test the result once and put it on the main branch.";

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
  const list = models(s);
  // Only Claude lands.
  const choices = commands(s, list).filter((c) => !landing || c.startsWith("claude "));
  if (!choices.length) throw new Error("the list of models has no command to pick");
  const picked = await output(s.route.ask, { ...opts, stdin: routing(list, choices, ticket.out.slice(0, 40_000)) });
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
