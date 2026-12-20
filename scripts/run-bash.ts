import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Resolve a bash executable path. On Windows, prefer Git Bash over bare "bash"
 * so scripts never fall through to C:\Windows\System32\bash.exe (WSL).
 */
export function resolveBash(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform !== "win32") return "bash";
  const programFiles = env.ProgramFiles ?? "C:/Program Files";
  const programFilesX86 = env["ProgramFiles(x86)"] ?? "C:/Program Files (x86)";
  const candidates = [
    join(programFiles, "Git/bin/bash.exe"),
    join(programFiles, "Git/usr/bin/bash.exe"),
    join(programFilesX86, "Git/bin/bash.exe"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return "bash";
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error("Usage: bun scripts/run-bash.ts <script> [args...]");
    process.exit(2);
  }
  const result = Bun.spawnSync([resolveBash(), ...args], {
    stdio: ["inherit", "inherit", "inherit"],
  });
  process.exit(result.exitCode ?? 1);
}
