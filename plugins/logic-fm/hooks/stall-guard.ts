// Finds Bash commands that Claude Code's own removal check holds for a person
// even in bypass mode ("Dangerous rm operation", "can't be sure it read this
// command the way the shell will"). An unattended agent then waits until the
// owner comes back, so the tool.check hook in register.tsx denies these at
// once and names the form that passes.
//
// Each shape here was seen to stall an agent and was confirmed against the
// engine's check with $.tool.check (Claude Code 2.1.337); the forms the
// denials suggest were confirmed to pass the same way. Kept narrow on purpose:
// a shape the engine lets through (`rm -rf $S/dir`, `rm -f dir/*` with no cd,
// `rm *.tgz`, anything in a heredoc body, even one fed to a shell) is not
// flagged. Within the two rm shapes the engine sometimes
// follows a `cd` or a `S=...` in the same command and lets them through; the
// guard does not copy that tracking, so there it is the stricter one.
//
// A denial never suggests a command that removes more than the one it denies.
// A target that goes on into a brace or parenthesis expansion (`"$S"/{a,b}`,
// `out/*(x)`) reaches the guard cut at the brace, so it is denied with no
// rewrite: a rewrite of its start alone would take the whole directory.
//
// Pure and best-effort, like launch-guard.ts, whose command walker it uses.

import { liftHeredocs, walk } from "./launch-guard";

// Stands in a word where a $(...) or `...` was; such a word is not judged.
const SUBST = "\uE000";
const REMOVERS = new Set(["rm", "rmdir"]);
const CHDIR = new Set(["cd", "pushd", "popd"]);

// One character of a word with its quotes removed: bare when it stood outside
// every quote (so `*` globs), live when the shell still expands a `$` there.
type Ch = { c: string; bare: boolean; live: boolean };

function chars(raw: string): Ch[] {
  const out: Ch[] = [];
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i] ?? "";
    if (quote === "'") {
      if (c === "'") quote = null;
      else out.push({ c, bare: false, live: false });
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === "\\" && '"\\$`'.includes(raw[i + 1] ?? " "))
        out.push({ c: raw[++i] ?? "", bare: false, live: false });
      else out.push({ c, bare: false, live: true });
    } else if (c === "'" || c === '"') quote = c;
    else if (c === "\\" && i + 1 < raw.length)
      out.push({ c: raw[++i] ?? "", bare: false, live: false });
    else out.push({ c, bare: true, live: true });
  }
  return out;
}

/**
 * What a removal that would stall is, and what its target was. An "expansion"
 * is a target of either shape that goes on into a brace or parenthesis
 * expansion: its `target` is only the start of the word, up to the expansion.
 */
export type Stall =
  | { kind: "star"; command: string; target: string }
  | { kind: "variable"; command: string; target: string; guarded: string }
  | { kind: "expansion"; command: string; target: string };

// A target that is a plain $VAR or ${VAR}, a slash, then a glob or nothing:
// `$S/*.jar`, `"$S"/*`, `$S/`. With $S empty that is `/*.jar` or `/`.
function variableGlob(raw: string, cs: Ch[]): string | null {
  const text = cs.map((x) => x.c).join("");
  const m = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))\/+/.exec(text);
  if (m === null || cs[0]?.live !== true) return null;
  const next = cs[m[0].length];
  if (next !== undefined && !(next.bare && "*?[".includes(next.c))) return null;
  const name = m[1] ?? m[2] ?? "";
  return `"\${${name}:?}"/${raw.slice(raw.indexOf("/") + 1).replace(/^["'/]+/, "")}`;
}

// A relative target whose last part is only `*`: `*`, `./*`, `out/*`.
// Returns "here" when it is the current directory's own contents.
function relativeStar(cs: Ch[]): "here" | "below" | null {
  const text = cs.map((x) => x.c).join("");
  if (/^[/~$\\]|^[A-Za-z]:[\\/]/.test(text)) return null;
  let end = cs.length;
  while (end > 0 && cs[end - 1]?.c === "/") end--;
  let start = end;
  while (start > 0 && cs[start - 1]?.c !== "/") start--;
  const last = cs.slice(start, end);
  if (last.length === 0 || !last.every((x) => x.c === "*" && x.bare)) return null;
  return /^(?:\.\/+)*$/.test(text.slice(0, start)) ? "here" : "below";
}

/** The first rm or rmdir in a Bash command that the engine would hold for a person, or null. */
export function removalStall(command: string): Stall | null {
  // seen.below waits for a directory change anywhere in the command.
  const seen: { chdir: boolean; below: Stall | null; found: Stall | null } = {
    chdir: false,
    below: null,
    found: null,
  };
  walk(
    command,
    0,
    ({ name, rest, raw, fed, cut }) => {
      // The engine does not look into a heredoc, even one that feeds a shell.
      if (fed) return null;
      if (CHDIR.has(name)) seen.chdir = true;
      if (!REMOVERS.has(name) || seen.found !== null) return null;
      let options = true;
      for (let i = 0; i < rest.length; i++) {
        const text = rest[i] ?? "";
        const word = raw[i] ?? "";
        // A redirection is not a target; a bare operator takes the next word.
        const redirect = /^[0-9]*(?:>>?|<)(.*)$/.exec(word);
        if (redirect !== null) {
          if (redirect[1] === "") i++;
          continue;
        }
        if (options && text === "--") {
          options = false;
          continue;
        }
        if ((options && text.startsWith("-")) || text.includes(SUBST)) continue;
        const cs = chars(word);
        const guarded = variableGlob(word, cs);
        const star = guarded === null ? relativeStar(cs) : null;
        if (guarded === null && star === null) continue;
        // Only the last word can be cut, and then nothing is known of the rest of it.
        const partial = cut && i === rest.length - 1;
        const stall: Stall = partial
          ? { kind: "expansion", command: name, target: word }
          : guarded !== null
            ? { kind: "variable", command: name, target: word, guarded }
            : { kind: "star", command: name, target: word };
        if (star === "below") seen.below ??= stall;
        else {
          seen.found = stall;
          return null;
        }
      }
      return null;
    },
    SUBST
  );
  return seen.found ?? (seen.chdir ? seen.below : null);
}

// A find that passes the engine's check, for each remover: rmdir's stays non-recursive.
export const EMPTYING: Record<string, string> = {
  rm: "find /full/path/dir -mindepth 1 -delete",
  rmdir: "find /full/path/dir -mindepth 1 -maxdepth 1 -type d -empty -delete",
};

const HELD =
  "Claude Code holds this command for the owner's approval even in bypass mode, so an " +
  "unattended agent waits until someone answers. ";

export function removalDenial(stall: Stall): string {
  if (stall.kind === "expansion") {
    return (
      `${HELD}The ${stall.command} target that starts ${stall.target} goes on into a brace or ` +
      "parenthesis expansion, which this check cannot rewrite safely: a rewrite of the start " +
      "alone would remove more than the command does. Write out each path the expansion stands " +
      "for as its own full literal path, with no variable in it."
    );
  }
  if (stall.kind === "variable") {
    return (
      `${HELD}The ${stall.command} target ${stall.target} is a variable, a slash, then a glob or ` +
      `nothing: with the variable empty it removes from the filesystem root. Write it as ` +
      `${stall.guarded} (the shell stops when the variable is empty), or write the directory's ` +
      "full literal path."
    );
  }
  // The same target from the root, so the rewrite removes exactly what the command would.
  const literal = `/full/path/${stall.target.replace(/^(?:\.\/+)+/, "")}`;
  return (
    `${HELD}The ${stall.command} target ${stall.target} is a relative path ending in a bare * ` +
    "(everything in the current directory, or in a directory reached through cd). Keep the " +
    `command and its flags, and write that target with its full literal path, as ${literal}: ` +
    `it removes the same things and no more. \`${EMPTYING[stall.command] ?? EMPTYING.rm}\` ` +
    `also passes (${stall.command === "rmdir" ? "empty directories only" : "it takes everything in the directory"}). ` +
    "Emptying the session's own working directory still needs the owner."
  );
}

/**
 * True when a quote, a backtick or a $( looks left open. A rough scan that
 * errs toward true: the hook asks `bash -n` before it denies anything.
 */
export function looksUnclosed(command: string): boolean {
  const s = liftHeredocs(command);
  const n = s.length;
  let i = 0;
  // Each reader starts just past its opener and returns false at the end of the text.
  const until = (close: string, escapes: boolean): boolean => {
    for (; i < n; i++) {
      if (escapes && s[i] === "\\") i++;
      else if (s[i] === close) {
        i++;
        return true;
      }
    }
    return false;
  };
  const double = (): boolean => {
    while (i < n) {
      const c = s[i];
      if (c === "\\") i += 2;
      else if (c === '"') {
        i++;
        return true;
      } else if (c === "`") {
        i++;
        if (!until("`", true)) return false;
      } else if (c === "$" && s[i + 1] === "(") {
        i += 2;
        if (!body(true)) return false;
      } else i++;
    }
    return false;
  };
  // Shell text: the whole command, or the inside of a $( up to its ")".
  const body = (substitution: boolean): boolean => {
    let depth = 0;
    while (i < n) {
      const c = s[i];
      if (c === "\\") i += 2;
      else if (c === "'") {
        i++;
        if (!until("'", false)) return false;
      } else if (c === '"') {
        i++;
        if (!double()) return false;
      } else if (c === "`") {
        i++;
        if (!until("`", true)) return false;
      } else if (c === "$" && s[i + 1] === "'") {
        i += 2;
        if (!until("'", true)) return false;
      } else if (c === "$" && s[i + 1] === "(") {
        i += 2;
        if (!body(true)) return false;
      } else if (c === "#" && (i === 0 || /[\s;&|(]/.test(s[i - 1] ?? ""))) {
        const eol = s.indexOf("\n", i);
        i = eol === -1 ? n : eol;
      } else {
        if (substitution && c === "(") depth++;
        if (substitution && c === ")") {
          if (depth === 0) {
            i++;
            return true;
          }
          depth--;
        }
        i++;
      }
    }
    return !substitution;
  };
  return !body(false);
}

export const unclosedDenial = (bashSays: string) =>
  `bash cannot parse this command: a quote, a backtick or a $( is left open (${bashSays}). ` +
  "It would fail, and Claude Code would first hold it for the owner's approval, so an " +
  'unattended agent waits. Do not nest quotes inside "$(...)": put the inner value in a ' +
  "variable or a file first, or put the script in a file and run that. To type a value from " +
  "an env file into a page, use `logic-browser fill-env <ref> <env file> <KEY>`.";
