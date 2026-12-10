import { randomUUID } from "crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "fs";
import { dirname, relative, resolve } from "path";

export interface EditSession {
  version: 1;
  model: string;
  interactionId: string;
  turn: number;
  output: string;
}

export function readEditSession(path: string): EditSession | undefined {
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

export async function withEditSession<T>(path: string, edit: () => Promise<T>): Promise<T> {
  const lock = `${path}.lock`;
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
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const output = relative(dirname(path), state.output);
    writeFileSync(temporary, `${JSON.stringify({ ...state, output }, null, 2)}\n`, { flag: "wx" });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
