// Finds a raw `codex` or `agy` launch in a Bash command. Agents start those
// engines only through logic-codex / logic-agy (bin/logic-launch), which always
// run them unsandboxed with no approval prompts and log the launch; the
// tool.check hook in register.tsx denies a command this flags. Info calls
// (--help, --version, `codex login status`, `agy models`) are not launches.
//
// Pure and best-effort: a quote-aware split into simple commands, with
// $(...), backticks, `bash -c '...'` and `eval` looked into. It never flags the
// engines' names inside quoted text such as a commit message.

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

const INFO_FLAGS = new Set(["--help", "-h", "--version", "-V"]);
const CODEX_INFO = [["help"], ["login", "status"], ["features", "list"], ["mcp", "list"]];
const AGY_INFO = [["models"], ["agents"], ["agent"], ["changelog"], ["help"]];

// Splits at shell separators outside quotes. $(...) and `...` bodies are
// returned as extra commands to look into, wherever they appear outside
// single quotes.
function split(command: string): { parts: string[]; nested: string[] } {
  const parts: string[] = [];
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
      cur += " ";
      i = j - 1;
      continue;
    }
    if (c === "`") {
      const j = command.indexOf("`", i + 1);
      const end = j === -1 ? command.length : j;
      nested.push(command.slice(i + 1, end));
      cur += " ";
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
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  return { parts, nested };
}

// Whitespace-split words of one simple command, quotes removed.
function words(part: string): string[] {
  const out: string[] = [];
  let cur = "";
  let has = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < part.length; i++) {
    const c = part[i] ?? "";
    if (quote !== null) {
      if (c === quote) quote = null;
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      has = true;
      continue;
    }
    if (c === "\\" && i + 1 < part.length) {
      cur += part[i + 1];
      has = true;
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      if (has || cur !== "") out.push(cur);
      cur = "";
      has = false;
      continue;
    }
    cur += c;
    has = true;
  }
  if (has || cur !== "") out.push(cur);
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
// those given to env), its command name and its arguments.
type Simple = { assigns: string[]; name: string; rest: string[] };

// Calls visit on every simple command in the text, looking into $(...),
// backticks, `bash -c '...'` and `eval`; returns the first non-null result.
function walk<T>(command: string, depth: number, visit: (s: Simple) => T | null): T | null {
  if (depth > 4) return null;
  const { parts, nested } = split(command);
  for (const inner of nested) {
    const found = walk(inner, depth + 1, visit);
    if (found !== null) return found;
  }
  for (const part of parts) {
    const w = words(part);
    let i = 0;
    const assigns: string[] = [];
    // Leading VAR=value assignments, then runner prefixes with their flags.
    for (;;) {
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
      const found = assigns.length > 0 ? visit({ assigns, name: "", rest: [] }) : null;
      if (found !== null) return found;
      continue;
    }
    const name = base(w[i] ?? "");
    const rest = w.slice(i + 1);
    const found = visit({ assigns, name, rest });
    if (found !== null) return found;
    if (SHELLS.has(name)) {
      const c = rest.indexOf("-c");
      const script = c === -1 ? undefined : rest[c + 1];
      if (script !== undefined) {
        const inner = walk(script, depth + 1, visit);
        if (inner !== null) return inner;
      }
    }
    if (name === "eval") {
      const inner = walk(rest.join(" "), depth + 1, visit);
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
