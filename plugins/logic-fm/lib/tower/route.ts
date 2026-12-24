import { find, load, output, type Settings, toolEnv } from "./settings";

const USAGE = `Usage: route <ticket>

Prints which CLI should take a ticket, with its options, and why. If the ticket already says, that
is the answer. If not, Claude reads the ticket and picks.`;

const fill = (cmd: string[], ticket: string) => cmd.map((a) => a.replaceAll("{ticket}", ticket));

export function question(s: Settings, ticket: string): string {
  const clis = Object.keys(s.route.about).filter((c) => s.tools[c]);
  return `Pick which coding agent should do this ticket.

${clis.map((c) => `${c}: ${s.route.about[c]}`).join("\n")}

Answer with one line of JSON and nothing else: {"cli": ${clis.map((c) => `"${c}"`).join(" or ")}, "options": [strings, empty for its defaults], "why": "a few words"}

The ticket:

${ticket}`;
}

export function parseAnswer(s: Settings, text: string): { cli: string; options: string[]; why: string } {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error(`no answer to use: ${text.trim().slice(0, 200)}`);
  const a = JSON.parse(json);
  if (!s.tools[a.cli] || !s.route.about[a.cli]) throw new Error(`it picked ${a.cli}, which isn't there`);
  if (!Array.isArray(a.options) || a.options.some((o: unknown) => typeof o !== "string")) throw new Error("its options aren't a list of words");
  return { cli: a.cli, options: a.options, why: String(a.why ?? "") };
}

async function main(argv: string[]) {
  const id = (argv[0] ?? "").replace("#", "");
  if (!id || id.startsWith("-") || id === "help") return console.log(USAGE);
  const path = find();
  const s = load(path);
  const opts = { cwd: s.repo, env: toolEnv(path) };

  if (s.route.field) {
    const field = await output(fill(s.route.field, id), opts);
    if (field.code !== 0) throw new Error(field.err.trim().slice(0, 500));
    const value = field.out.trim().split("\n")[0];
    const known = s.route.map[value];
    if (known && !known.length) return console.log(`nobody: the ticket is marked ${value}`);
    if (known) return console.log(`${known.join(" ")}\nThe ticket is marked ${value}.`);
  }
  const ticket = await output(fill(s.ticket, id), opts);
  if (ticket.code !== 0) throw new Error(ticket.err.trim().slice(0, 500));
  const picked = await output(s.route.ask, { ...opts, stdin: question(s, ticket.out.slice(0, 40_000)) });
  if (picked.code !== 0) throw new Error(`${s.route.ask[0]} failed: ${(picked.err || picked.out).trim().slice(0, 300)}`);
  const a = parseAnswer(s, picked.out);
  console.log(`${[a.cli, ...a.options].join(" ")}\n${a.why}`);
}

if (import.meta.main) {
  await main(process.argv.slice(2)).catch((e) => {
    console.error(`route: ${e.message}`);
    process.exitCode = 1;
  });
}
