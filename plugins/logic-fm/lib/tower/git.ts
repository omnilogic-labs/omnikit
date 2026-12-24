/** Runs git, and stops it after `timeout` milliseconds if there is one. */
export function gitFor(timeout: number | undefined, cwd: string, ...args: string[]): { ok: boolean; out: string } {
  const r = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe", windowsHide: true, timeout });
  return { ok: r.exitCode === 0, out: (r.exitCode === 0 ? r.stdout : r.stderr).toString().trim() };
}

export const git = (cwd: string, ...args: string[]) => gitFor(undefined, cwd, ...args);
