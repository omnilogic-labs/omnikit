import { dlopen, ptr } from "bun:ffi";

const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");

/**
 * Starts a program on Windows that outlives this one, with a console that nobody sees. Everything it starts shares that console.
 * `detached` would leave it without one, and then each program under it opens a window of its own and takes the keyboard.
 */
export function startHidden(cmd: string[], cwd: string, env: Record<string, string | undefined>): number {
  if (cmd.some((a) => /["\0]|\\$/.test(a))) throw new Error(`can't start this on Windows: ${cmd.join(" ")}`);
  const { symbols: kernel32 } = dlopen("kernel32.dll", {
    CreateProcessW: { args: ["ptr", "ptr", "ptr", "ptr", "i32", "u32", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    GetLastError: { args: [], returns: "u32" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  });
  const CREATE_NEW_PROCESS_GROUP = 0x200;
  const CREATE_UNICODE_ENVIRONMENT = 0x400;
  const CREATE_NO_WINDOW = 0x8000000;
  // A terminal, tmux included, can have Windows end everything started in it when it closes. This steps out of that, where it is allowed.
  const CREATE_BREAKAWAY_FROM_JOB = 0x1000000;
  const line = wide(cmd.map((a) => `"${a}"`).join(" "));
  const vars = Object.entries(env).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a.toUpperCase() < b.toUpperCase() ? -1 : 1));
  const block = wide(vars.map(([k, v]) => `${k}=${v}\0`).join(""));
  const folder = wide(cwd);
  const startup = Buffer.alloc(104);
  startup.writeUInt32LE(startup.length, 0);
  const started = Buffer.alloc(24);
  const flags = CREATE_NEW_PROCESS_GROUP | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW;
  const start = (how: number) => kernel32.CreateProcessW(null, ptr(line), null, null, 0, how, ptr(block), ptr(folder), ptr(startup), ptr(started));
  if (!start(flags | CREATE_BREAKAWAY_FROM_JOB) && !start(flags)) {
    throw new Error(`the agent's process didn't start (Windows error ${kernel32.GetLastError()})`);
  }
  kernel32.CloseHandle(started.readBigUInt64LE(0));
  kernel32.CloseHandle(started.readBigUInt64LE(8));
  return started.readUInt32LE(16);
}
