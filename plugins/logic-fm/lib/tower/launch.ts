import { readFileSync } from "node:fs";
import { join } from "node:path";
import { install } from "./addon";
import { read } from "./chirp";
import { find, load, type Settings, stateDir, toolEnv } from "./settings";

const USAGE = `Usage: logic-tower [name] [claude options]

Starts Tower, a Claude session that files tickets, sends agents to do them, and can do nothing else.
<name> is a settings file, ~/.config/tower/<name>.json. Without one it uses the settings for the
repo you are in. Anything after it goes to claude, for example --continue.

       logic-tower addon [--as <login>]

Puts Tower's add-on on your chirp board, or updates it, so that every agent posts under a name of its
own. The login needs the fs scope.`;

export function prompt(s: Settings): string {
  return readFileSync(join(import.meta.dir, "tower.md"), "utf8")
    .replaceAll("{owner}", s.owner)
    .replaceAll("{min}", `${s.land.min}`)
    .replaceAll("{max}", `${s.land.max}`);
}

export function command(s: Settings, path: string, options: string[]): string[] {
  const server = { command: process.execPath, args: [join(import.meta.dir, "server.ts"), path] };
  // The list of tools is the lock: there is no shell, no file access and no subagent to reach for.
  const agent = { description: "Files tickets and sends agents to do them.", prompt: prompt(s), tools: ["mcp__tower__*"] };
  return [
    "claude",
    ...["--agents", JSON.stringify({ tower: agent }), "--agent", "tower"],
    ...["--mcp-config", JSON.stringify({ mcpServers: { tower: server } }), "--strict-mcp-config"],
    ...["--allowedTools", "mcp__tower__*"],
    // How posts from agents reach an open session.
    ...["--dangerously-load-development-channels", "server:tower"],
    ...options,
  ];
}

if (import.meta.main) {
  try {
    const argv = process.argv.slice(2);
    if (["--help", "-h", "help"].includes(argv[0])) console.log(USAGE);
    else if (argv[0] === "addon") await install(argv[1] === "--as" && argv[2] ? argv[2] : "claude");
    else {
      const name = argv[0]?.startsWith("-") ? undefined : argv.shift();
      const path = find(name);
      const s = load(path);
      stateDir(s);
      // Without the board Tower would hear nothing, so say so now.
      await read({ topic: s.topic, newest: 1, limit: 1 }, s.logins.tower);
      const [exe, ...args] = command(s, path, argv);
      const proc = Bun.spawn([exe, ...args], { cwd: s.repo, env: toolEnv(path), stdio: ["inherit", "inherit", "inherit"] });
      process.on("SIGINT", () => {});
      process.exitCode = await proc.exited;
    }
  } catch (e) {
    console.error(`logic-tower: ${(e as Error).message}`);
    process.exitCode = 1;
  }
}
