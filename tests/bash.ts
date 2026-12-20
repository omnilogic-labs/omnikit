import { resolveBash } from "../scripts/run-bash";

// Windows needs Git Bash to run these scripts. The system bash.exe can be WSL.
export const BASH = resolveBash();

// Keep normal PATH, symlink and shebang resolution when the native runner cannot exec a script.
export function shellCommand(...argv: string[]) {
  return process.platform === "win32" ? [BASH, "-c", 'exec "$@"', "bash", ...argv] : argv;
}
