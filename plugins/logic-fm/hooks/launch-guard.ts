// Finds a raw `codex` or `agy` launch in a Bash command. Agents start those
// engines only through logic-codex / logic-agy (bin/logic-launch), which always
// run them unsandboxed with no approval prompts and log the launch; the
// tool.check hook in register.tsx denies a command this flags. Info calls
// (--help, --version, `codex login status`, `agy models`) are not launches.
//
// Pure and best-effort: a quote-aware split into simple commands, with
// $(...), backticks, `bash -c '...'` and `eval` looked into. It never flags the
// engines' names inside quoted text such as a commit message, in a comment, or
// in a heredoc body, which is data unless the heredoc feeds a shell
// (`bash <<EOF`), where it is a script. Where it cannot tell a comment or a
// heredoc from command text, it reads the text both ways and flags either.

export type Engine = "codex" | "agy";

// Words that run the command after them (with their own flags first).
const PREFIXES = new Set([
  "env",
  "timeout",
  "nohup",
  "exec",
  "command",
  "time",
  "nice",
  "sudo",
  "xargs",
  "stdbuf",
  "setsid",
  "npx",
  "bunx",
  "caffeinate",
]);
// Prefixes whose numeric words are arguments, not the command (timeout -k 5 600 codex).
const TAKES_ARG = new Set(["timeout", "nice"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
// Shell words that come before a command name (`do rm x`, `if codex exec`).
const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!"]);

// Stands where a heredoc was lifted out of a command: HEREDOC<index>HEREDOC.
const HEREDOC = "\uE001";
const HEREDOC_WORD = new RegExp(`^${HEREDOC}([0-9]+)${HEREDOC}$`);

// How to read each `<<` or `#` that stands inside an open `${` or `[`, in the
// order they come. Bash reads such a one either way: `a[1<<2]=x`, `${a[1<<2]}`
// and `$[1<<2]` are arithmetic, while `echo a[1<<2]` starts a heredoc. `lift`
// says which ones to take as a heredoc or comment, and `rest` says it for
// those past its end; the others stay text. `seen` counts them, so a caller
// can look at every reading.
export type Doubt = { lift: boolean[]; rest: boolean; seen: number };

/**
 * Takes heredoc bodies and comments out of a command. Each `<<WORD` (or
 * `<<-WORD`, quoted or not) becomes a marker word and its body, up to the
 * line that is WORD alone, is appended to `bodies`; a heredoc that never ends
 * takes the rest of the text, as it does in bash. Here-strings (`<<<`) and
 * `<<` inside quotes or `((...))` arithmetic are left alone. A `#` starts a
 * comment only where a word starts: at the beginning, or after whitespace
 * that is neither quoted nor escaped. Inside an open `${` or `[` neither is
 * certain, and `doubt` says how to read them (as text, by default).
 */
export function liftHeredocs(
  command: string,
  bodies: string[] = [],
  doubt: Doubt = { lift: [], rest: false, seen: 0 }
): string {
  const n = command.length;
  const waiting: { word: string; tabs: boolean; index: number }[] = [];
  // The closer of each `${` and `[` still open, innermost last.
  const open: string[] = [];
  // True for a `<<` or `#` to leave as text: one inside an open `${` or `[`
  // that `doubt` does not lift. Each call counts one such place.
  const doubtful = () => open.length > 0 && !(doubt.lift[doubt.seen++] ?? doubt.rest);
  let out = "";
  let quote: "'" | '"' | null = null;
  let arith = 0;
  // True where a word can start.
  let start = true;
  let i = 0;
  while (i < n) {
    const c = command[i] ?? "";
    const atStart: boolean = start;
    start = false;
    if (quote === "'") {
      if (c === "'") quote = null;
      out += c;
      i++;
    } else if (c === "\\" && i + 1 < n) {
      // A backslash and its newline vanish, so what follows stands where they did.
      // Any other escaped character, a space too, is part of a word.
      if (quote === null && command[i + 1] === "\n") start = atStart;
      out += c + command[i + 1];
      i += 2;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      out += c;
      i++;
    } else if (c === "'" || c === '"') {
      quote = c;
      out += c;
      i++;
    } else if (c === "(" && command[i + 1] === "(") {
      arith++;
      out += "((";
      i += 2;
    } else if (arith > 0 && c === ")" && command[i + 1] === ")") {
      arith--;
      out += "))";
      i += 2;
    } else if (c === "$" && command[i + 1] === "{") {
      open.push("}");
      out += "${";
      i += 2;
    } else if (c === "[") {
      open.push("]");
      out += c;
      i++;
    } else if ((c === "]" || c === "}") && open[open.length - 1] === c) {
      open.pop();
      out += c;
      i++;
    } else if (c === "#" && atStart && !doubtful()) {
      // A comment runs to the end of its line.
      const eol = command.indexOf("\n", i);
      i = eol === -1 ? n : eol;
    } else if (c === "\n" && waiting.length > 0) {
      i++;
      for (const h of waiting) {
        const lines: string[] = [];
        while (i < n) {
          const eol = command.indexOf("\n", i);
          const line = command.slice(i, eol === -1 ? n : eol);
          i = eol === -1 ? n : eol + 1;
          if ((h.tabs ? line.replace(/^\t+/, "") : line) === h.word) break;
          lines.push(line);
        }
        bodies[h.index] = lines.join("\n");
      }
      waiting.length = 0;
      out += "\n";
      start = true;
    } else if (
      arith === 0 &&
      c === "<" &&
      command[i + 1] === "<" &&
      command[i + 2] !== "<" &&
      command[i - 1] !== "<" &&
      !doubtful()
    ) {
      let j = i + 2;
      const tabs = command[j] === "-";
      if (tabs) j++;
      while (command[j] === " " || command[j] === "\t") j++;
      // The delimiter is one shell word; quotes and backslashes in it are dropped.
      let word = "";
      let closed = true;
      for (; j < n; j++) {
        const d = command[j] ?? "";
        if (d === "'" || d === '"') {
          const k = command.indexOf(d, j + 1);
          if (k === -1) {
            closed = false;
            break;
          }
          word += command.slice(j + 1, k);
          j = k;
        } else if (d === "\\" && j + 1 < n) {
          word += command[++j];
        } else if (/[\s;&|<>()]/.test(d)) break;
        else word += d;
      }
      if (!closed || word === "") {
        out += "<<";
        i += 2;
      } else {
        waiting.push({ word, tabs, index: bodies.length });
        bodies.push("");
        out += ` ${HEREDOC}${bodies.length - 1}${HEREDOC} `;
        i = j;
      }
    } else {
      start = /\s/.test(c);
      out += c;
      i++;
    }
  }
  return out;
}

const INFO_FLAGS = new Set(["--help", "-h", "--version", "-V"]);
const CODEX_INFO = [["help"], ["login", "status"], ["features", "list"], ["mcp", "list"]];
const AGY_INFO = [["models"], ["agents"], ["agent"], ["changelog"], ["help"]];

// Splits at shell separators outside quotes. $(...) and `...` bodies are
// returned as extra commands to look into, wherever they appear outside
// single quotes; `mark` stands in the text where each one was. A part is `cut`
// when a `{`, `}` or `(` right against its last word ended it: that is a brace
// or pattern expansion (`$S/{a,b}`, `out/*(x)`), so the word goes on past it.
type Part = { text: string; cut: boolean };

function split(command: string, mark: string): { parts: Part[]; nested: string[] } {
  const parts: Part[] = [];
  const nested: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i] ?? "";
    if (quote === "'") {
      if (c === "'") quote = null;
      cur += c;
      continue;
    }
    if (c === "\\" && i + 1 < command.length) {
      cur += c + command[i + 1];
      i++;
      continue;
    }
    if (c === "$" && command[i + 1] === "(") {
      let depth = 1;
      let j = i + 2;
      for (; j < command.length && depth > 0; j++) {
        if (command[j] === "(") depth++;
        else if (command[j] === ")") depth--;
      }
      nested.push(command.slice(i + 2, j - 1));
      cur += mark;
      i = j - 1;
      continue;
    }
    if (c === "`") {
      const j = command.indexOf("`", i + 1);
      const end = j === -1 ? command.length : j;
      nested.push(command.slice(i + 1, end));
      cur += mark;
      i = end;
      continue;
    }
    // ${VAR} is one word: its braces group nothing.
    if (c === "$" && command[i + 1] === "{") {
      const j = command.indexOf("}", i + 2);
      const end = j === -1 ? command.length - 1 : j;
      cur += command.slice(i, end + 1);
      i = end;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      cur += c;
      continue;
    }
    if (";&|\n\r(){}".includes(c)) {
      parts.push({ text: cur, cut: "{}(".includes(c) && /\S$/.test(cur) });
      cur = "";
      continue;
    }
    cur += c;
  }
  parts.push({ text: cur, cut: false });
  return { parts, nested };
}

// Whitespace-split words of one simple command: each with its quotes removed
// (text) and as written (raw).
type Word = { text: string; raw: string };

function words(part: string): Word[] {
  const out: Word[] = [];
  let cur = "";
  let raw = "";
  let has = false;
  let quote: "'" | '"' | null = null;
  const push = () => {
    if (has || cur !== "") out.push({ text: cur, raw });
    cur = "";
    raw = "";
    has = false;
  };
  for (let i = 0; i < part.length; i++) {
    const c = part[i] ?? "";
    if (quote !== null) {
      raw += c;
      if (c === quote) quote = null;
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      raw += c;
      has = true;
      continue;
    }
    if (c === "\\" && i + 1 < part.length) {
      cur += part[i + 1];
      raw += c + part[i + 1];
      has = true;
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      push();
      continue;
    }
    cur += c;
    raw += c;
    has = true;
  }
  push();
  return out;
}

const base = (w: string) =>
  (w.split(/[\\/]/).pop() ?? w).replace(/\.(exe|cmd)$/i, "").toLowerCase();

const startsWith = (args: string[], prefix: string[]) => prefix.every((p, i) => args[i] === p);

function isInfo(engine: Engine, args: string[]): boolean {
  if (args.some((a) => INFO_FLAGS.has(a))) return true;
  return (engine === "codex" ? CODEX_INFO : AGY_INFO).some((p) => startsWith(args, p));
}

// One simple command, found by walk(): its leading VAR=value assignments (also
// those given to env), its command name, and its arguments with their quotes
// removed (rest) and as written (raw). `fed` is true when the command stands
// in a heredoc body that feeds a shell. `cut` is true when its last word is
// only the start of what was written: the walker split it at a brace or
// parenthesis that stood right against it.
export type Simple = {
  assigns: string[];
  name: string;
  rest: string[];
  raw: string[];
  fed: boolean;
  cut: boolean;
};

// The most readings walk() takes of one text: every way to read three places in doubt.
const READINGS = 8;

/**
 * Calls visit on every simple command in the text, looking into $(...),
 * backticks, `bash -c '...'`, `eval` and a heredoc that feeds a shell;
 * returns the first non-null result. Other heredoc bodies and comments are
 * skipped. `mark` stands in a word where a $(...) or `...` was (a space by
 * default, which splits the word there). Where a `<<` or `#` could be read
 * either way (see Doubt), the commands of each reading are visited, so no
 * reading hides one; a command can then be visited more than once.
 */
export function walk<T>(
  command: string,
  depth: number,
  visit: (s: Simple) => T | null,
  mark = " ",
  fed = false,
  bodies: string[] = []
): T | null {
  if (depth > 4) return null;
  const read = (doubt: Doubt) =>
    inspect(liftHeredocs(command, bodies, doubt), depth, visit, mark, fed, bodies);
  // First with every place in doubt as text, then each other way to read them.
  const todo: boolean[][] = [[]];
  for (let n = 0; n < READINGS && todo.length > 0; n++) {
    const lift = todo.shift() ?? [];
    const doubt: Doubt = { lift, rest: false, seen: 0 };
    const found = read(doubt);
    if (found !== null) return found;
    // This reading left each place past its choices as text: queue the one that lifts it.
    for (let j = lift.length; j < doubt.seen; j++) {
      todo.push([...lift, ...Array<boolean>(j - lift.length).fill(false), true]);
    }
  }
  // More places than that: at least read them all as heredocs and comments.
  return todo.length > 0 ? read({ lift: [], rest: true, seen: 0 }) : null;
}

// walk() for one reading of a command: `text` has its heredocs and comments lifted out.
function inspect<T>(
  text: string,
  depth: number,
  visit: (s: Simple) => T | null,
  mark: string,
  fed: boolean,
  bodies: string[]
): T | null {
  const { parts, nested } = split(text, mark);
  for (const inner of nested) {
    const found = walk(inner, depth + 1, visit, mark, fed, bodies);
    if (found !== null) return found;
  }
  for (const { text: part, cut } of parts) {
    // Heredocs of this command: their marker words are not arguments.
    const scripts: string[] = [];
    const all = words(part).filter((x) => {
      const m = HEREDOC_WORD.exec(x.text);
      if (m !== null) scripts.push(bodies[Number(m[1])] ?? "");
      return m === null;
    });
    const w = all.map((x) => x.text);
    let i = 0;
    const assigns: string[] = [];
    // Shell keywords, leading VAR=value assignments, then runner prefixes with their flags.
    for (;;) {
      while (i < w.length && KEYWORDS.has(w[i] ?? "")) i++;
      while (i < w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i] ?? ""))
        assigns.push(w[i++] ?? "");
      const word = base(w[i] ?? "");
      if (!PREFIXES.has(word)) break;
      // `command -v codex` looks the name up; it runs nothing.
      if (word === "command" && /^-[vV]$/.test(w[i + 1] ?? "")) {
        i = w.length;
        break;
      }
      i++;
      const arg = (x: string) => x.startsWith("-") || (TAKES_ARG.has(word) && /^[0-9]/.test(x));
      while (i < w.length && arg(w[i] ?? "")) i++;
    }
    if (i >= w.length) {
      const found =
        assigns.length > 0 ? visit({ assigns, name: "", rest: [], raw: [], fed, cut }) : null;
      if (found !== null) return found;
      continue;
    }
    const name = base(w[i] ?? "");
    const rest = w.slice(i + 1);
    const raw = all.slice(i + 1).map((x) => x.raw);
    const found = visit({ assigns, name, rest, raw, fed, cut });
    if (found !== null) return found;
    if (SHELLS.has(name)) {
      const c = rest.indexOf("-c");
      const script = c === -1 ? undefined : rest[c + 1];
      if (script !== undefined) {
        const inner = walk(script, depth + 1, visit, mark, fed, bodies);
        if (inner !== null) return inner;
      }
      // `bash <<EOF`: the heredoc is the script.
      for (const body of scripts) {
        const inner = walk(body, depth + 1, visit, mark, true, bodies);
        if (inner !== null) return inner;
      }
    }
    if (name === "eval") {
      const inner = walk(rest.join(" "), depth + 1, visit, mark, fed, bodies);
      if (inner !== null) return inner;
    }
  }
  return null;
}

/** The engine a Bash command starts directly (not through its wrapper), or null. */
export function rawLaunch(command: string): Engine | null {
  return walk(command, 0, ({ name, rest }) =>
    (name === "codex" || name === "agy") && !isInfo(name, rest) ? name : null
  );
}

export const launchDenial = (engine: Engine) =>
  `Do not run ${engine} directly. Start it with logic-${engine} (same arguments; it always ` +
  "runs unsandboxed with no approval prompts and logs the launch), or dispatch the " +
  "logic-fm:external-runner agent to run it through external_worker. Info calls such as " +
  `${engine} --help or --version may run directly.`;

// Headed browsers: the owner forbids visible browser windows. Flags a Bash
// command that sets AGENT_BROWSER_HEADED to a truthy value, passes --headed to
// agent-browser or logic-browser, or starts chrome/chromium without --headless.
// (bin/logic-browser also strips all of these at the launch point.)
const FALSY = new Set(["", "0", "false", "no", "off"]);
const truthy = (v: string) => !FALSY.has(v.trim().toLowerCase());
const SETTERS = new Set(["export", "declare", "typeset", "local", "readonly", "set"]);
const BROWSER_CLIS = new Set(["agent-browser", "logic-browser"]);
const CHROMES =
  /^(google-chrome(-stable|-beta|-unstable)?|chrome|chromium(-browser)?|microsoft-edge(-stable)?|msedge|brave(-browser)?)$/;

function headedEnv(words: string[]): boolean {
  return words.some((a) => {
    const m = /^AGENT_BROWSER_HEADED=(.*)$/.exec(a);
    return m !== null && truthy(m[1] ?? "");
  });
}

/** True when a Bash command would open a visible (headed) browser. */
export function headedLaunch(command: string): boolean {
  return (
    walk(command, 0, ({ assigns, name, rest }) => {
      if (headedEnv(assigns)) return true;
      if (SETTERS.has(name) && headedEnv(rest)) return true;
      if (BROWSER_CLIS.has(name)) {
        const k = rest.findIndex((a) => a === "--headed" || a.startsWith("--headed="));
        if (k !== -1) {
          const v = rest[k]?.startsWith("--headed=")
            ? (rest[k] ?? "").slice(9)
            : (rest[k + 1] ?? "true");
          if (!/^(false|0|no|off)$/i.test(v)) return true;
        }
      }
      if (CHROMES.test(name)) {
        if (rest.some((a) => INFO_FLAGS.has(a))) return null;
        if (!rest.some((a) => /^--headless(=|$)/.test(a))) return true;
      }
      return null;
    }) === true
  );
}

export const headedDenial =
  "Browsers are always headless; the owner forbids visible browser windows. Do not set " +
  "AGENT_BROWSER_HEADED, pass --headed, or launch chrome without --headless. Use logic-browser " +
  'as is (headless). For WebGL, pass launch args: AGENT_BROWSER_ARGS="--ignore-gpu-blocklist,--use-angle=swiftshader,--enable-unsafe-swiftshader" (exported for every call). ' +
  "Report anything measured that way as headless; real-GPU performance is UNVERIFIED.";
