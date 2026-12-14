import { randomUUID } from "crypto";
import { mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "fs";
import { basename, dirname, join, resolve } from "path";

function comparable(path: string): string {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

export function sameFilePath(a: string, b: string): boolean {
  const firstPath = resolve(a);
  const secondPath = resolve(b);
  if (comparable(firstPath) === comparable(secondPath)) return true;

  const first = statSync(a, { throwIfNoEntry: false, bigint: true });
  const second = statSync(b, { throwIfNoEntry: false, bigint: true });
  if (!first || !second) {
    // Two future outputs can be the same file through a linked parent directory.
    if (first || second || comparable(basename(firstPath)) !== comparable(basename(secondPath)))
      return false;
    const firstParent = dirname(firstPath);
    const secondParent = dirname(secondPath);
    return (
      firstParent !== firstPath &&
      secondParent !== secondPath &&
      sameFilePath(firstParent, secondParent)
    );
  }
  if (first.ino !== 0n && first.ino === second.ino && first.dev === second.dev) return true;
  return comparable(realpathSync(a)) === comparable(realpathSync(b));
}

/** Publish complete bytes without writing through any existing destination link. */
export function writeFileAtomically(path: string, data: Buffer | string): void {
  const directory = dirname(resolve(path));
  mkdirSync(directory, { recursive: true });
  const temporary = join(directory, `.art-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, data, { flag: "wx" });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
