import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(120_000);

const WT = join(import.meta.dir, "../src/skills/coordinator/scripts/wt");
const WINDOWS = process.platform === "win32";
const BASH = WINDOWS
  ? join(process.env.ProgramFiles ?? "C:/Program Files", "Git/bin/bash.exe")
  : "bash";

function run(cwd: string, command: string[]) {
  const result = Bun.spawnSync(command, {
    cwd,
    env: {
      ...process.env,
      ...(WINDOWS ? { MSYS_NO_PATHCONV: "1", MSYS2_ARG_CONV_EXCL: "*" } : {}),
    },
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

function commit(repo: string, message: string) {
  run(repo, [
    "git",
    "-c",
    "user.name=Worktree Test",
    "-c",
    "user.email=wt@example.test",
    "commit",
    "--allow-empty",
    "--no-gpg-sign",
    "-qm",
    message,
  ]);
}

for (const form of WINDOWS ? ["default", "slash", "drive"] : ["default", "slash"]) {
  test(`wt manages the checkout at the reported path with a ${form} root`, () => {
    const fixture = mkdtempSync(join(tmpdir(), "wt test-"));
    try {
      const repo = join(fixture, "repo");
      mkdirSync(repo);
      run(repo, ["git", "init", "-qb", "main"]);
      const expectedRoot = join(
        fixture,
        form === "default" ? "repo-worktrees" : "custom worktrees"
      );
      if (form !== "default") {
        const slashPath = expectedRoot.replaceAll("\\", "/");
        const configured =
          form === "slash"
            ? slashPath.replace(/^([A-Za-z]):\//, (_, drive) => `/${drive.toLowerCase()}/`)
            : slashPath;
        mkdirSync(join(repo, ".agents"));
        writeFileSync(join(repo, ".agents/coordinator.md"), `- Worktree root: ${configured}\n`);
        run(repo, ["git", "add", ".agents/coordinator.md"]);
      }
      commit(repo, "Initial commit");

      const wt = (...args: string[]) => run(repo, [BASH, WT, ...args]);
      const path = wt("create", "worker");
      expect(realpathSync(path)).toBe(realpathSync(join(expectedRoot, "worker")));
      const registered = run(repo, ["git", "worktree", "list", "--porcelain"]);
      expect(registered.split(/\r?\n/)).toContain(`worktree ${path}`);
      expect(wt("list")).toBe(`worker\twave/worker\tclean\t0\t${path}`);

      commit(path, "Worker commit");
      const head = run(path, ["git", "rev-parse", "HEAD"]);
      expect(wt("land", "worker")).toBe(head);
      expect(run(repo, ["git", "rev-parse", "HEAD"])).toBe(head);
      wt("remove", "worker");
      expect(existsSync(path)).toBe(false);
      expect(wt("list")).toBe("");
      expect(run(repo, ["git", "branch", "--list", "wave/worker"])).toBe("");
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
}
