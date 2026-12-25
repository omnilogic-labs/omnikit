import { devNull } from "node:os";
import { join } from "node:path";
import { install } from "./addon";
import { read } from "./chirp";
import { told } from "./roles";
import { find, load, type Settings, stateDir, toolEnv } from "./settings";
import { update } from "./update";

const USAGE = `Usage: logic-tower [name] [claude options]

Starts Tower, a Claude session that files tickets, sends agents to do them, and can do nothing else.
<name> is a settings file, ~/.config/tower/<name>.json. Without one it uses the settings for the
repo you are in. Anything after it goes to claude, for example --model opus.

It runs in tmux, so it keeps going when you close the window. The same command brings it back.
/exit ends it.

       logic-tower addon [--as <login>]

Puts Tower's add-on on your chirp board, or updates it, so that every agent posts under a name of its
own. The login needs the fs scope.`;

export function command(s: Settings, options: string[]): string[] {
  const server = { command: process.execPath, args: [join(import.meta.dir, "server.ts")] };
  // The list of tools is the lock: there is no shell, no file access and no subagent to reach for.
  const agent = { description: "Files tickets and sends agents to do them.", prompt: told(s, "tower"), tools: ["mcp__tower__*"] };
  return [
    "claude",
    // What it is called in Claude's lists of sessions, its app included.
    ...["--name", "Tower"],
    ...["--agents", JSON.stringify({ tower: agent }), "--agent", "tower"],
    ...["--mcp-config", JSON.stringify({ mcpServers: { tower: server } }), "--strict-mcp-config"],
    ...["--allowedTools", "mcp__tower__*"],
    // How posts from agents reach an open session.
    ...["--dangerously-load-development-channels", "server:tower"],
    ...options,
  ];
}

/** Runs this command again in a tmux of its own, which outlives the window. If Tower is already there, this opens it. */
export function kept(s: Settings, path: string, options: string[]): string[] {
  const again = [process.execPath, join(import.meta.dir, "launch.ts"), "--here", path, ...options];
  const set = Object.entries({
    mouse: "on",
    "extended-keys": "on",
    "focus-events": "on",
    "status-left": `Tower: ${s.name}`,
    "status-left-length": "40",
    "window-status-current-format": "",
    "status-right": "close the window and it keeps going, /exit ends it",
    "status-right-length": "60",
  }).flatMap(([option, value]) => [";", "set", "-g", option, value]);
  return ["tmux", "-L", `tower-${s.name}`, "-f", devNull, "new-session", "-A", "-s", "tower", ...again, ...set];
}

/** Runs something in this terminal, and ends the way it does. */
async function wait(cmd: string[], opts: { cwd?: string; env?: Record<string, string> } = {}) {
  const proc = Bun.spawn(cmd, { ...opts, stdio: ["inherit", "inherit", "inherit"] });
  process.on("SIGINT", () => {});
  process.exitCode = await proc.exited;
}

async function start(argv: string[]) {
  const here = argv[0] === "--here" && argv.shift();
  const name = argv[0]?.startsWith("-") ? undefined : argv.shift();
  const path = here ? name! : find(name);
  const s = load(path);
  if (!here && s.update) {
    const { changed, why } = await update();
    if (why) console.error(`logic-tower: couldn't update itself: ${why}`);
    // What is running now is still the old one.
    if (changed) return wait([process.execPath, import.meta.path, ...process.argv.slice(2)]);
  }
  stateDir(s);
  // Without the board Tower would hear nothing, so say so now.
  await read({ topic: s.topic, newest: 1, limit: 1 }, s.logins.tower);
  // Claude's own way of putting a session in the background drops the options above, so it is turned off here.
  // Connectors from claude.ai would add their instructions to a session that can't use them.
  const env: Record<string, string> = { ...toolEnv(path), CLAUDE_CODE_DISABLE_AGENT_VIEW: "1", ENABLE_CLAUDEAI_MCP_SERVERS: "false" };
  delete env.NO_COLOR;
  delete env.TMUX;
  const tmux = !here && Bun.which("tmux");
  if (!here && !tmux) console.error("logic-tower: without tmux, Tower stops when you close this window.");
  await wait(tmux ? kept(s, path, argv) : command(s, argv), { cwd: s.repo, env });
}

if (import.meta.main) {
  try {
    const argv = process.argv.slice(2);
    if (["--help", "-h", "help"].includes(argv[0])) console.log(USAGE);
    else if (argv[0] === "addon") await install(argv[1] === "--as" && argv[2] ? argv[2] : "claude");
    else await start(argv);
  } catch (e) {
    console.error(`logic-tower: ${(e as Error).message}`);
    process.exitCode = 1;
  }
}
