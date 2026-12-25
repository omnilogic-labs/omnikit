import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { between, own, page } from "./names";
import type { Settings } from "./settings";

export type Role = "tower" | "tickets" | "worker" | "back" | "lander" | "router";

const builtIn = (file: string) => readFileSync(join(import.meta.dir, "roles", file), "utf8").trim();

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (all, name) => `${values[name] ?? all}`);

/** What the repo adds to a role. It is read from the main checkout each time, so a change counts as soon as it is there. */
function added(s: Settings, role: Role): string {
  const file = join(s.repo, ".agents", "tower", `${role}.md`);
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

/** What a role is told: its file in roles/, and then what the repo adds. */
export function told(s: Settings, role: Exclude<Role, "router">, values: Record<string, string | number> = {}): string {
  const text = fill(builtIn(`${role}.md`), { owner: s.owner, main: s.main, min: s.land.min, max: s.land.max, all: page(s), self: own(s)[0], towers: between(s), ...values });
  return [text, added(s, role)].filter(Boolean).join("\n\n");
}

/** The commands a list of models offers: the ones it writes out in full. */
export function commands(s: Settings, list: string): string[] {
  const found = [...list.matchAll(/`([a-z]+)( --?[^`]+)`/g)].filter(([, cli]) => s.tools[cli]);
  return found.map(([, cli, options]) => cli + options);
}

/** Which model does what. A repo that names commands has a list of its own, and otherwise it adds to the one here. */
export function models(s: Settings): string {
  const own = added(s, "router");
  return commands(s, own).length ? own : [builtIn("models.md"), own].filter(Boolean).join("\n\n");
}

export const routing = (list: string, choices: string[], job: string) =>
  fill(builtIn("router.md"), { list, job: job.trim(), choices: choices.map((c) => JSON.stringify(c)).join(" or ") });
