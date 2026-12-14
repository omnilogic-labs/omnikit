import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync } from "fs";
import { dirname, relative, resolve } from "path";
import { writeFileAtomically } from "./files";

export interface EditSession {
  version: 1;
  model: string;
  interactionId: string;
  turn: number;
  output: string;
}

function requireSessionFile(path: string): void {
  const state = lstatSync(path, { throwIfNoEntry: false });
  if (state && (!state.isFile() || state.nlink > 1)) {
    throw new Error(`Session ${path} must be a regular file with no symbolic or hard links.`);
  }
}

export function readEditSession(path: string): EditSession | undefined {
  requireSessionFile(path);
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const state = JSON.parse(raw);
  if (
    state?.version !== 1 ||
    typeof state.model !== "string" ||
    !state.model ||
    typeof state.interactionId !== "string" ||
    !state.interactionId ||
    typeof state.output !== "string" ||
    !state.output ||
    !Number.isSafeInteger(state.turn) ||
    state.turn < 1
  ) {
    throw new Error(`Invalid edit session: ${path}`);
  }
  return { ...state, output: resolve(dirname(path), state.output) };
}

export function sessionLockPath(path: string): string {
  return `${path}.lock`;
}

export async function withEditSession<T>(path: string, edit: () => Promise<T>): Promise<T> {
  requireSessionFile(path);
  const lock = sessionLockPath(path);
  mkdirSync(dirname(path), { recursive: true });
  try {
    closeSync(openSync(lock, "wx"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(
        `Session ${path} is locked. Remove ${lock} only if its prior edit has stopped.`
      );
    }
    throw error;
  }
  try {
    return await edit();
  } finally {
    rmSync(lock, { force: true });
  }
}

export function writeEditSession(path: string, state: EditSession): void {
  requireSessionFile(path);
  const output = relative(dirname(path), state.output);
  writeFileAtomically(path, `${JSON.stringify({ ...state, output }, null, 2)}\n`);
}
