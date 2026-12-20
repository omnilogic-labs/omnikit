// Verify a linked worktree in a disposable checkout and profile. Installing the
// current worktree into the user's shared profile would replace their live links.
import { execFileSync } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { resolveBash } from "./run-bash";

// Keep git's tracked executable modes (NTFS does not store them), then overlay
// the actual working files so verification also sees local edits and new files.
export function copyCheckout(source: string, destination: string) {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  git(source, "clone", "--quiet", "--local", "--shared", "--no-checkout", ".", destination);
  execFileSync("git", ["update-index", "-z", "--index-info"], {
    cwd: destination,
    input: git(source, "ls-files", "--stage", "-z"),
  });
  const files = git(source, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
  for (const relative of files.split("\0").filter(Boolean)) {
    const path = join(source, relative);
    if (!lstatSync(path, { throwIfNoEntry: false })) continue;
    const target = join(destination, relative);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(path, target, { verbatimSymlinks: true });
  }
}

export function parseVerifyWorktreeArgs(
  argv: string[],
  defaultBash: string
): { bash: string; args: string[] } {
  if (argv.length === 0 || argv[0].startsWith("-")) {
    return { bash: defaultBash, args: argv };
  }
  return { bash: argv[0], args: argv.slice(1) };
}

if (import.meta.main) {
  const { bash, args } = parseVerifyWorktreeArgs(process.argv.slice(2), resolveBash());
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omnikit-verify-")));
  try {
    const repo = join(root, "repo");
    const home = join(root, "home");
    const temp = join(root, "tmp");
    mkdirSync(temp);
    mkdirSync(home);
    copyCheckout(process.cwd(), repo);
    const env = {
      ...process.env,
      PATH: join(home, ".local", "bin") + delimiter + process.env.PATH,
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, "AppData", "Roaming"),
      LOCALAPPDATA: join(home, "AppData", "Local"),
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local", "share"),
      XDG_STATE_HOME: join(home, ".local", "state"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      CODEX_HOME: join(home, ".codex"),
      COPILOT_HOME: join(home, ".copilot"),
      TMPDIR: temp,
      TEMP: temp,
      TMP: temp,
    };
    const run = (cmd: string[]) => {
      const result = Bun.spawnSync(cmd, {
        cwd: repo,
        env,
        stdio: ["inherit", "inherit", "inherit"],
      });
      if (result.exitCode !== 0) throw new Error(`${cmd.join(" ")} exited ${result.exitCode}`);
    };
    run([process.execPath, "install", "--frozen-lockfile"]);
    // Catch stale committed output before the installer rebuilds it.
    run([process.execPath, "run", "build:check"]);
    run([bash, "install.sh", "--no-deps", ...args]);
    run([bash, "scripts/verify-install.sh", ...args]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
