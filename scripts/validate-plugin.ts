// Runs `claude plugin validate --strict` on each path given. Strict fails on any
// warning, but claude.ai refuses a plugin with files in bin/ while Claude Code
// loads it and needs bin/ to put the skills' commands on PATH for marketplace
// installs. The owner keeps bin/, so this one warning is accepted. Any other
// warning or any error still fails.

const BIN_WARNING = "bin: claude.ai refuses a plugin with files in its bin/ folder";

/** Warning bullets from the verdict-changing "Found N warning(s):" section. */
export function warnings(output: string): string[] {
  const lines = output.split(/\r?\n/);
  const found: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^⚠ Found \d+ warnings?:/.test(lines[i])) continue;
    for (i++; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith("  ❯ ")) found.push(line.slice(4));
      else if (line.trim() !== "" && !line.startsWith("  ")) break;
    }
  }
  return found;
}

/** True when strict validation failed only on the accepted bin/ warning. */
export function onlyBinWarning(output: string): boolean {
  if (/^✘ Found \d+ errors?/m.test(output)) return false;
  const found = warnings(output);
  return found.length > 0 && found.every((w) => w.startsWith(BIN_WARNING));
}

if (import.meta.main) {
  let failed = false;
  for (const path of process.argv.slice(2)) {
    const run = Bun.spawnSync(["claude", "plugin", "validate", "--strict", path], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = run.stdout.toString() + run.stderr.toString();
    if (run.exitCode === 0 || onlyBinWarning(output)) continue;
    process.stderr.write(output);
    failed = true;
  }
  process.exit(failed ? 1 : 0);
}
