import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { raw } from "./board";

const SOURCE = join(import.meta.dir, "board-addon");
const THERE = "app/ext/tower";

/** Puts what is in board-addon/ on the board. The board tries it on a copy of itself before it goes live. */
export async function install(login: string) {
  const ask = (method: string, at: string, body?: unknown) => raw(login, method, at, body, 300_000);
  const names = async (dir: string): Promise<string[]> => JSON.parse(await ask("GET", `/api/fs/${dir}`)).items.map((i: { name: string }) => i.name);

  await ask("POST", "/api/lock", { note: "Tower's add-on" });
  let published = false;
  try {
    const had = (await names("app/ext")).includes("tower") ? await names(THERE) : [];
    const files = readdirSync(SOURCE);
    let changes = 0;
    for (const f of files) {
      const next = readFileSync(join(SOURCE, f), "utf8");
      const now = had.includes(f) ? await ask("GET", `/api/fs/${THERE}/${f}`) : undefined;
      if (now === next) continue;
      const base = now === undefined ? "null" : createHash("sha256").update(now).digest("hex");
      await ask("PUT", `/api/fs/${THERE}/${f}?reload=0&baseVersion=${base}`, next);
      console.log(`${now === undefined ? "added" : "updated"} ${f}`);
      changes++;
    }
    for (const f of had.filter((f) => !files.includes(f))) {
      await ask("DELETE", `/api/fs/${THERE}/${f}?reload=0`);
      console.log(`removed ${f}`);
      changes++;
    }
    if (!changes) console.log("The board already has this version.");
    else {
      console.log("Trying it on a copy of the board...");
      const tried = JSON.parse(await ask("POST", "/api/reload?check=1", {}));
      if (tried.status !== "checked") throw new Error(`the board turned it down: ${JSON.stringify(tried).slice(0, 1500)}`);
      const live = JSON.parse(await ask("POST", "/api/reload?release=1", {}));
      published = true;
      if (live.status !== "live") throw new Error(`the board didn't switch to it: ${JSON.stringify(live).slice(0, 1500)}`);
    }
  } finally {
    // Letting go of the lock also drops anything that didn't go live.
    if (!published) await ask("DELETE", "/api/lock").catch(() => {});
  }

  const ours = JSON.parse(await ask("GET", "/api/ext")).find((e: { name: string }) => e.name === "tower");
  if (ours?.status !== "loaded") throw new Error(`the add-on isn't running: ${ours?.error ?? "the board doesn't list it"}`);
  const { ingress } = JSON.parse(await ask("GET", "/_boot/status"));
  const allowed = ingress?.applicationManagedIngress;
  if (allowed === true || allowed?.includes("tower")) console.log("Tower's add-on is running.");
  else {
    const next = JSON.stringify({ applicationManagedIngress: [...(Array.isArray(allowed) ? allowed : []), "tower"] });
    console.log(`Tower's add-on is running, but the board doesn't let passes in yet. On the board's machine, put this in DATA_DIR/boot.config.json and restart the board:\n\n  ${next}`);
  }
}
