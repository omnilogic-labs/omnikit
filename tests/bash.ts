import { existsSync } from "node:fs";
import { join } from "node:path";

// Windows needs Git Bash to run these scripts. The system bash.exe can be WSL.
const GIT_BASH = join(process.env.ProgramFiles ?? "C:/Program Files", "Git/bin/bash.exe");
export const BASH = process.platform === "win32" && existsSync(GIT_BASH) ? GIT_BASH : "bash";

// Keep normal PATH, symlink and shebang resolution when the native runner cannot exec a script.
export function shellCommand(...argv: string[]) {
  return process.platform === "win32" ? [BASH, "-c", 'exec "$@"', "bash", ...argv] : argv;
}
