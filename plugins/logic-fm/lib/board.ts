import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export interface ProjectRef {
  owner: string;
  number: number;
}

export interface BoardConfig {
  repo?: string;
  project?: ProjectRef;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (cmd: string[], opts?: { cwd?: string; stdin?: string }) => RunResult;

export interface ProjectFieldOption {
  id: string;
  name: string;
}

export interface ProjectField {
  id: string;
  name: string;
  type: string;
  options?: ProjectFieldOption[];
}

export interface BoardItem {
  id: string;
  type: string;
  number?: number;
  title: string;
  status?: string;
  priority?: string;
  route?: string;
  labels: string[];
  milestone?: string;
  url?: string;
  repository?: string;
  body?: string;
  raw: Record<string, unknown>;
}

export interface IssueSummary {
  number: number;
  title: string;
  state: string;
  labels: string[];
  milestone?: string;
  assignees: string[];
  url?: string;
}

export interface IssueComment {
  author: string;
  createdAt: string;
  body: string;
}

export interface IssueDetail extends IssueSummary {
  body: string;
  comments?: IssueComment[];
}

export interface GlobalOptions {
  cwd: string;
  repo?: string;
  project?: string;
  noProject: boolean;
  help: boolean;
}

export interface ListArgs {
  kind: "list";
  statuses: string[];
  priorities: string[];
  routes: string[];
  labels: string[];
  milestone?: string;
  search?: string;
  active: boolean;
  all: boolean;
  state: "open" | "closed" | "all";
  counts: boolean;
  limit: number;
  verbose: boolean;
  json: boolean;
  withBody: boolean;
}

export interface ViewArgs {
  kind: "view";
  numbers: number[];
  comments: boolean;
  json: boolean;
}

export interface SetArgs {
  kind: "set";
  numbers: number[];
  status?: string;
  priority?: string;
  route?: string;
  fields: Array<{ name: string; value: string }>;
  clears: string[];
  addLabels: string[];
  removeLabels: string[];
  milestone?: string;
  addAssignees: string[];
  removeAssignees: string[];
  dryRun: boolean;
}

export interface CreateArgs {
  kind: "create";
  title: string;
  body?: string;
  bodyFile?: string;
  bodyStdin: boolean;
  labels: string[];
  milestone?: string;
  assignees: string[];
  status?: string;
  priority?: string;
  route?: string;
  fields: Array<{ name: string; value: string }>;
  dryRun: boolean;
}

export interface CommentArgs {
  kind: "comment";
  number: number;
  body?: string;
  bodyFile?: string;
  bodyStdin: boolean;
  dryRun: boolean;
}

export interface CloseArgs {
  kind: "close";
  numbers: number[];
  reason: "completed" | "not planned";
  comment?: string;
  commentFile?: string;
  status: string;
  noBoardStatus: boolean;
  dryRun: boolean;
}

export interface FieldsArgs {
  kind: "fields";
  json: boolean;
}

export interface HelpArgs {
  kind: "help";
}

export type SubCommand =
  ListArgs | ViewArgs | SetArgs | CreateArgs | CommentArgs | CloseArgs | FieldsArgs | HelpArgs;

export interface ParsedCommand {
  global: GlobalOptions;
  command: SubCommand;
}

const WORKFLOW_ORDER = ["Ready to Land", "In Review", "In Progress", "Todo", "Parked", "Backlog"];
const NO_STATUS_LABEL = "(No Status)";
const PROJECT_SCOPE_HINT =
  "Hint: GitHub Project board commands require the project scope. Ask the owner to run: gh auth refresh -s project";

export function stripBom(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

export function parseJson<T>(text: string, label = "JSON"): T {
  const clean = stripBom(text).trim();
  if (!clean) throw new Error(`empty ${label} output`);
  return JSON.parse(clean) as T;
}

export function defaultRunner(cmd: string[], opts?: { cwd?: string; stdin?: string }): RunResult {
  const [bin, ...args] = cmd;
  try {
    const res = Bun.spawnSync([bin, ...args], {
      cwd: opts?.cwd,
      stdin: opts?.stdin !== undefined ? new Response(opts.stdin) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      code: res.exitCode,
      stdout: res.stdout ? res.stdout.toString() : "",
      stderr: res.stderr ? res.stderr.toString() : "",
    };
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (e?.code === "ENOENT") {
      return {
        code: 127,
        stdout: "",
        stderr:
          bin === "gh"
            ? "gh CLI not found on PATH. Install GitHub CLI from https://cli.github.com/ and run: gh auth login"
            : `${bin}: command not found on PATH`,
      };
    }
    return { code: 1, stdout: "", stderr: e?.message ?? String(err) };
  }
}

export function formatGhError(action: string, res: RunResult): string {
  const raw = (res.stderr || res.stdout || "").trim();
  const lines = [`${action} failed (exit ${res.code})${raw ? `: ${raw}` : ""}`];
  if (/read:project|missing required scopes.*project|insufficient scopes.*project/i.test(raw)) {
    lines.push(PROJECT_SCOPE_HINT);
  }
  return lines.join("\n");
}

function unwrapMarkdownLink(raw: string): string {
  const trimmed = raw.trim();
  const md = /^\[[^\]]*\]\(([^)]+)\)(.*)$/.exec(trimmed);
  if (md) return md[1].trim();
  return trimmed;
}

function cleanConfigValue(raw: string): string {
  return raw.replaceAll("`", "").trim();
}

export function parseRepoSpec(raw: string): string | null {
  const cleaned = cleanConfigValue(raw);
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  if (lower === "github" || lower === "none" || lower === "n/a") return null;

  const target = unwrapMarkdownLink(cleaned);
  const urlMatch = /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?(?:[/?#].*)?$/i.exec(
    target
  );
  if (urlMatch) return `${urlMatch[1]}/${urlMatch[2]}`;

  const shortMatch = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\s|$)/.exec(target);
  if (shortMatch) return `${shortMatch[1]}/${shortMatch[2]}`;

  return null;
}

export function parseProjectSpec(raw: string): ProjectRef | null {
  const cleaned = cleanConfigValue(raw);
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  if (lower === "none" || lower === "n/a") return null;

  const target = unwrapMarkdownLink(cleaned);
  const urlMatch = /github\.com\/(?:orgs|users)\/([^/\s]+)\/projects\/(\d+)/i.exec(target);
  if (urlMatch) return { owner: urlMatch[1], number: Number(urlMatch[2]) };

  const shortMatch = /(@me|[A-Za-z0-9_.-]+)#(\d+)/.exec(cleaned);
  if (shortMatch) return { owner: shortMatch[1], number: Number(shortMatch[2]) };

  return null;
}

export function parseBoardConfig(configText: string): BoardConfig {
  const out: BoardConfig = {};
  for (const rawLine of configText.split(/\r?\n/)) {
    const line = rawLine.replace(/^\s*[-*]\s*/, "").replaceAll("**", "");
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key === "issue tracker") {
      const repo = parseRepoSpec(val);
      if (repo) out.repo = repo;
    } else if (key === "project board" || key === "project") {
      const project = parseProjectSpec(val);
      if (project) out.project = project;
    }
  }
  return out;
}

export function parseGitRemoteRepo(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  const scp = /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i.exec(trimmed);
  if (scp) return `${scp[1]}/${scp[2]}`;
  const ssh = /^ssh:\/\/(?:[^@]+@)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (ssh) return `${ssh[1]}/${ssh[2]}`;
  const https = /^https?:\/\/(?:[^@]+@)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(
    trimmed
  );
  if (https) return `${https[1]}/${https[2]}`;
  return null;
}

function gitPath(cwd: string, flag: "--show-toplevel" | "--git-common-dir", runner: CommandRunner) {
  const res = runner(["git", "-C", cwd, "rev-parse", flag]);
  if (res.code !== 0) return null;
  const raw = res.stdout.trim();
  if (!raw) return null;
  return isAbsolute(raw) ? raw : resolve(cwd, raw);
}

export function readCoordinatorConfig(cwd: string, runner: CommandRunner = defaultRunner): string {
  const local = join(cwd, ".agents", "coordinator.md");
  if (existsSync(local)) return readFileSync(local, "utf8");

  const top = gitPath(cwd, "--show-toplevel", runner);
  if (top) {
    const topCfg = join(top, ".agents", "coordinator.md");
    if (existsSync(topCfg)) return readFileSync(topCfg, "utf8");
  }

  const common = gitPath(cwd, "--git-common-dir", runner);
  if (common) {
    const mainCfg = join(resolve(common, ".."), ".agents", "coordinator.md");
    if (existsSync(mainCfg)) return readFileSync(mainCfg, "utf8");
  }

  return "";
}

export function detectGitHubRepo(
  cwd: string,
  runner: CommandRunner = defaultRunner
): string | null {
  const res = runner(["git", "-C", cwd, "remote", "get-url", "origin"]);
  if (res.code !== 0) return null;
  return parseGitRemoteRepo(res.stdout);
}

export function usageText(): string {
  return [
    "Usage: logic-board <command> [options]",
    "",
    "Compact GitHub Issues and Project v2 board CLI for coordinators.",
    "Reads Issue tracker and Project board automatically from .agents/coordinator.md.",
    "",
    "Commands:",
    "  list (ls)       Compact grouped board view (or open issues if no board)",
    "  view <N...>     Print full details for one or more issues",
    "  set <N...>      Update board fields and/or issue labels, milestone, assignees",
    "  create          Create an issue, optionally add to board and set fields",
    "  comment <N>     Post a comment on an issue (reads stdin with --body-stdin)",
    "  close <N...>    Close one or more issues and move board Status to Done",
    "  fields          List Project board fields and single-select options",
    "",
    "Global options:",
    "  --cwd <dir>         directory to locate .agents/coordinator.md (default: .)",
    "  --repo <owner/repo> override GitHub repository",
    "  --project <spec>    override Project board (owner#N or GitHub URL)",
    "  --no-project        ignore configured Project board (issues-only mode)",
    "  -h, --help          show this help",
    "",
    "List options:",
    "  --status <v>        filter by board Status (repeatable, prefix match)",
    "  --priority <v>      filter by Priority (repeatable, prefix match)",
    "  --route <v>         filter by Route (repeatable, prefix match)",
    "  --label <v>         filter by label (repeatable, substring/exact)",
    "  --milestone <v>     filter by milestone title (case-insensitive substring)",
    "  --search <text>     filter by title/number substring",
    "  --active            exclude Done and Backlog items",
    "  --all               include Done items (or open+closed in issues-only mode)",
    "  --state <s>         open, closed, or all (issues-only mode; default: open)",
    "  --counts            print counts per status group only",
    "  --limit <N>         max items to fetch (default: 200)",
    "  --verbose           include milestone, labels, and board item ID",
    "  --json              emit compact JSON (omits body unless --with-body)",
    "  --with-body         include issue body in --json output",
    "",
    "View options:",
    "  --comments          include issue comments",
    "  --json              emit JSON",
    "",
    "Set options:",
    "  --status <v>        set Status field (exact or unique prefix match)",
    "  --priority <v>      set Priority field (exact or unique prefix match)",
    "  --route <v>         set Route field (exact or unique prefix match)",
    "  --field <Name=Val>  set any board field by name (repeatable)",
    "  --clear <Name>      clear a board field by name (repeatable)",
    "  --add-label <l,...> add label(s) (repeatable)",
    "  --remove-label <l>  remove label(s) (repeatable)",
    "  --milestone <name>  set milestone",
    "  --add-assignee <u>  add assignee(s) (repeatable)",
    "  --remove-assignee   remove assignee(s) (repeatable)",
    "  --dry-run           print planned changes without mutating GitHub",
    "",
    "Create options:",
    "  --title <text>      issue title (required)",
    "  --body <text>       inline body text",
    "  --body-file <path>  read body from file",
    "  --body-stdin        read body from stdin",
    "  --label <l,...>     add label(s) (repeatable)",
    "  --milestone <name>  set milestone",
    "  --assignee <u,...>  assign user(s) (repeatable)",
    "  --status/--priority/--route/--field  initial board field values",
    "  --dry-run           print planned commands without mutating GitHub",
    "",
    "Close options:",
    "  --reason <r>        completed (default) or 'not planned'",
    "  --comment <text>    closing comment",
    "  --comment-file <p>  read closing comment from file",
    "  --status <v>        board Status to set (default: Done)",
    "  --no-board-status   do not update board Status",
    "  --dry-run           print planned changes without mutating GitHub",
  ].join("\n");
}

function splitCsv(val: string): string[] {
  return val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseIssueNumber(raw: string): number {
  const cleaned = raw.trim().replace(/^#/, "");
  if (!/^\d+$/.test(cleaned)) throw new Error(`invalid issue number: "${raw}"`);
  const n = Number(cleaned);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`invalid issue number: "${raw}"`);
  return n;
}

function parseFieldAssignment(raw: string): { name: string; value: string } {
  const idx = raw.indexOf("=");
  if (idx <= 0) throw new Error(`--field expects Name=Value, got "${raw}"`);
  const name = raw.slice(0, idx).trim();
  const value = raw.slice(idx + 1).trim();
  if (!name) throw new Error(`--field requires a field name, got "${raw}"`);
  return { name, value };
}

export function parseArgs(argv: string[]): ParsedCommand {
  const global: GlobalOptions = {
    cwd: ".",
    noProject: false,
    help: false,
  };

  const rest: string[] = [];
  const nextVal = (arr: string[], i: number, flag: string): [string, number] => {
    const val = arr[i + 1];
    if (val === undefined) throw new Error(`${flag} requires a value`);
    return [val, i + 1];
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      global.help = true;
    } else if (a === "--cwd") {
      [global.cwd, i] = nextVal(argv, i, a);
    } else if (a === "--repo") {
      [global.repo, i] = nextVal(argv, i, a);
    } else if (a === "--project") {
      [global.project, i] = nextVal(argv, i, a);
    } else if (a === "--no-project") {
      global.noProject = true;
    } else {
      rest.push(a);
    }
  }

  if (global.help || rest.length === 0) {
    return { global, command: { kind: "help" } };
  }

  const sub = rest[0];
  const args = rest.slice(1);

  if (sub === "list" || sub === "ls") {
    const cmd: ListArgs = {
      kind: "list",
      statuses: [],
      priorities: [],
      routes: [],
      labels: [],
      active: false,
      all: false,
      state: "open",
      counts: false,
      limit: 200,
      verbose: false,
      json: false,
      withBody: false,
    };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--status") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        cmd.statuses.push(...splitCsv(v));
      } else if (a === "--priority") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        cmd.priorities.push(...splitCsv(v));
      } else if (a === "--route") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        cmd.routes.push(...splitCsv(v));
      } else if (a === "--label") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        cmd.labels.push(...splitCsv(v));
      } else if (a === "--milestone") {
        [cmd.milestone, i] = nextVal(args, i, a);
      } else if (a === "--search") {
        [cmd.search, i] = nextVal(args, i, a);
      } else if (a === "--active") {
        cmd.active = true;
      } else if (a === "--all") {
        cmd.all = true;
      } else if (a === "--state") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        if (v !== "open" && v !== "closed" && v !== "all") {
          throw new Error(`--state must be open, closed, or all (got "${v}")`);
        }
        cmd.state = v;
      } else if (a === "--counts") {
        cmd.counts = true;
      } else if (a === "--limit") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        const n = Number(v);
        if (!Number.isInteger(n) || n <= 0) throw new Error(`invalid --limit "${v}"`);
        cmd.limit = n;
      } else if (a === "--verbose" || a === "-v") {
        cmd.verbose = true;
      } else if (a === "--json") {
        cmd.json = true;
      } else if (a === "--with-body") {
        cmd.withBody = true;
      } else {
        throw new Error(`unknown flag for list: ${a}`);
      }
    }
    return { global, command: cmd };
  }

  if (sub === "view") {
    const cmd: ViewArgs = { kind: "view", numbers: [], comments: false, json: false };
    for (const a of args) {
      if (a === "--comments") cmd.comments = true;
      else if (a === "--json") cmd.json = true;
      else if (a.startsWith("-")) throw new Error(`unknown flag for view: ${a}`);
      else cmd.numbers.push(parseIssueNumber(a));
    }
    if (cmd.numbers.length === 0) throw new Error("view requires at least one issue number");
    return { global, command: cmd };
  }

  if (sub === "set") {
    const cmd: SetArgs = {
      kind: "set",
      numbers: [],
      fields: [],
      clears: [],
      addLabels: [],
      removeLabels: [],
      addAssignees: [],
      removeAssignees: [],
      dryRun: false,
    };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--status") [cmd.status, i] = nextVal(args, i, a);
      else if (a === "--priority") [cmd.priority, i] = nextVal(args, i, a);
      else if (a === "--route") [cmd.route, i] = nextVal(args, i, a);
      else if (a === "--field") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        cmd.fields.push(parseFieldAssignment(v));
      } else if (a === "--clear") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        cmd.clears.push(v.trim());
      } else if (a === "--add-label") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        cmd.addLabels.push(...splitCsv(v));
      } else if (a === "--remove-label") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        cmd.removeLabels.push(...splitCsv(v));
      } else if (a === "--milestone") [cmd.milestone, i] = nextVal(args, i, a);
      else if (a === "--add-assignee") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        cmd.addAssignees.push(...splitCsv(v));
      } else if (a === "--remove-assignee") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        cmd.removeAssignees.push(...splitCsv(v));
      } else if (a === "--dry-run") cmd.dryRun = true;
      else if (a.startsWith("-")) throw new Error(`unknown flag for set: ${a}`);
      else cmd.numbers.push(parseIssueNumber(a));
    }
    if (cmd.numbers.length === 0) throw new Error("set requires at least one issue number");
    const hasBoardEdit =
      cmd.status !== undefined ||
      cmd.priority !== undefined ||
      cmd.route !== undefined ||
      cmd.fields.length > 0 ||
      cmd.clears.length > 0;
    const hasIssueEdit =
      cmd.addLabels.length > 0 ||
      cmd.removeLabels.length > 0 ||
      cmd.milestone !== undefined ||
      cmd.addAssignees.length > 0 ||
      cmd.removeAssignees.length > 0;
    if (!hasBoardEdit && !hasIssueEdit) {
      throw new Error("set requires at least one change flag (e.g. --status, --priority, --label)");
    }
    return { global, command: cmd };
  }

  if (sub === "create") {
    const cmd: CreateArgs = {
      kind: "create",
      title: "",
      bodyStdin: false,
      labels: [],
      assignees: [],
      fields: [],
      dryRun: false,
    };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--title") [cmd.title, i] = nextVal(args, i, a);
      else if (a === "--body") [cmd.body, i] = nextVal(args, i, a);
      else if (a === "--body-file") [cmd.bodyFile, i] = nextVal(args, i, a);
      else if (a === "--body-stdin") cmd.bodyStdin = true;
      else if (a === "--label") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        cmd.labels.push(...splitCsv(v));
      } else if (a === "--milestone") [cmd.milestone, i] = nextVal(args, i, a);
      else if (a === "--assignee") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        cmd.assignees.push(...splitCsv(v));
      } else if (a === "--status") [cmd.status, i] = nextVal(args, i, a);
      else if (a === "--priority") [cmd.priority, i] = nextVal(args, i, a);
      else if (a === "--route") [cmd.route, i] = nextVal(args, i, a);
      else if (a === "--field") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        cmd.fields.push(parseFieldAssignment(v));
      } else if (a === "--dry-run") cmd.dryRun = true;
      else throw new Error(`unknown flag for create: ${a}`);
    }
    if (!cmd.title.trim()) throw new Error("create requires --title");
    const bodySources = [cmd.body !== undefined, cmd.bodyFile !== undefined, cmd.bodyStdin].filter(
      Boolean
    ).length;
    if (bodySources > 1) {
      throw new Error("specify at most one of --body, --body-file, or --body-stdin");
    }
    return { global, command: cmd };
  }

  if (sub === "comment") {
    const cmd: CommentArgs = { kind: "comment", number: 0, bodyStdin: false, dryRun: false };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--body") [cmd.body, i] = nextVal(args, i, a);
      else if (a === "--body-file") [cmd.bodyFile, i] = nextVal(args, i, a);
      else if (a === "--body-stdin") cmd.bodyStdin = true;
      else if (a === "--dry-run") cmd.dryRun = true;
      else if (a.startsWith("-")) throw new Error(`unknown flag for comment: ${a}`);
      else if (cmd.number === 0) cmd.number = parseIssueNumber(a);
      else throw new Error(`comment accepts a single issue number (got extra "${a}")`);
    }
    if (cmd.number === 0) throw new Error("comment requires an issue number");
    const bodySources = [cmd.body !== undefined, cmd.bodyFile !== undefined, cmd.bodyStdin].filter(
      Boolean
    ).length;
    if (bodySources !== 1) {
      throw new Error("comment requires exactly one of --body, --body-file, or --body-stdin");
    }
    return { global, command: cmd };
  }

  if (sub === "close") {
    const cmd: CloseArgs = {
      kind: "close",
      numbers: [],
      reason: "completed",
      status: "Done",
      noBoardStatus: false,
      dryRun: false,
    };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--reason") {
        let v: string;
        [v, i] = nextVal(args, i, a);
        const norm = v.trim().toLowerCase();
        if (norm === "completed") cmd.reason = "completed";
        else if (norm === "not planned" || norm === "not-planned" || norm === "not_planned") {
          cmd.reason = "not planned";
        } else {
          throw new Error(`--reason must be completed or "not planned" (got "${v}")`);
        }
      } else if (a === "--comment") [cmd.comment, i] = nextVal(args, i, a);
      else if (a === "--comment-file") [cmd.commentFile, i] = nextVal(args, i, a);
      else if (a === "--status") [cmd.status, i] = nextVal(args, i, a);
      else if (a === "--no-board-status") cmd.noBoardStatus = true;
      else if (a === "--dry-run") cmd.dryRun = true;
      else if (a.startsWith("-")) throw new Error(`unknown flag for close: ${a}`);
      else cmd.numbers.push(parseIssueNumber(a));
    }
    if (cmd.numbers.length === 0) throw new Error("close requires at least one issue number");
    if (cmd.comment !== undefined && cmd.commentFile !== undefined) {
      throw new Error("specify at most one of --comment or --comment-file");
    }
    return { global, command: cmd };
  }

  if (sub === "fields") {
    const cmd: FieldsArgs = { kind: "fields", json: false };
    for (const a of args) {
      if (a === "--json") cmd.json = true;
      else throw new Error(`unknown flag for fields: ${a}`);
    }
    return { global, command: cmd };
  }

  throw new Error(`unknown command "${sub}". Run logic-board --help for usage.`);
}

export function matchOption(
  input: string,
  options: ProjectFieldOption[],
  fieldName: string
): ProjectFieldOption {
  const needle = input.trim().toLowerCase();
  const exact = options.find((o) => o.name.toLowerCase() === needle);
  if (exact) return exact;
  const prefixed = options.filter((o) => o.name.toLowerCase().startsWith(needle));
  if (prefixed.length === 1) return prefixed[0];
  if (prefixed.length > 1) {
    throw new Error(
      `ambiguous ${fieldName} "${input}". Matches: ${prefixed.map((o) => o.name).join(", ")}`
    );
  }
  throw new Error(
    `unknown ${fieldName} "${input}". Valid options: ${options.map((o) => o.name).join(", ")}`
  );
}

export function matchesFilter(value: string | undefined, filters: string[]): boolean {
  if (filters.length === 0) return true;
  const norm = value?.trim().toLowerCase();
  return filters.some((raw) => {
    const f = raw.trim().toLowerCase();
    if (f === "none" || f === "unset") return !norm;
    if (!norm) return false;
    return norm === f || norm.startsWith(f);
  });
}

function getFieldValueCI(obj: Record<string, unknown>, key: string): string | undefined {
  const want = key.toLowerCase();
  for (const [k, v] of Object.entries(obj)) {
    if (k.toLowerCase() === want && typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

export function normalizeBoardItem(raw: Record<string, unknown>): BoardItem {
  const content = (raw.content ?? {}) as Record<string, unknown>;
  const milestoneObj = raw.milestone as Record<string, unknown> | undefined;
  const labelsRaw = Array.isArray(raw.labels) ? raw.labels : [];
  const labels = labelsRaw
    .map((l) => (typeof l === "string" ? l : String((l as Record<string, unknown>)?.name ?? "")))
    .filter(Boolean);
  const title =
    (typeof raw.title === "string" && raw.title) ||
    (typeof content.title === "string" && content.title) ||
    "(untitled)";
  const num = typeof content.number === "number" ? content.number : undefined;
  return {
    id: String(raw.id ?? ""),
    type: String(content.type ?? "Item"),
    number: num,
    title,
    status: getFieldValueCI(raw, "status"),
    priority: getFieldValueCI(raw, "priority"),
    route: getFieldValueCI(raw, "route"),
    labels,
    milestone: typeof milestoneObj?.title === "string" ? milestoneObj.title : undefined,
    url: typeof content.url === "string" ? content.url : undefined,
    repository: typeof content.repository === "string" ? content.repository : undefined,
    body: typeof content.body === "string" ? content.body : undefined,
    raw,
  };
}

function statusRank(status: string): [number, string] {
  const lower = status.toLowerCase();
  const idx = WORKFLOW_ORDER.findIndex((s) => s.toLowerCase() === lower);
  if (idx >= 0) return [idx, status];
  if (lower === NO_STATUS_LABEL.toLowerCase()) return [100, status];
  if (lower === "done") return [101, status];
  return [50, status.toLowerCase()];
}

function compareItems(a: BoardItem, b: BoardItem): number {
  const pa = a.priority?.toLowerCase() ?? "\uffff";
  const pb = b.priority?.toLowerCase() ?? "\uffff";
  if (pa !== pb) return pa.localeCompare(pb);
  const na = a.number ?? Number.MAX_SAFE_INTEGER;
  const nb = b.number ?? Number.MAX_SAFE_INTEGER;
  return na - nb;
}

export function filterBoardItems(items: BoardItem[], args: ListArgs): BoardItem[] {
  return items.filter((item) => {
    const statusLower = item.status?.toLowerCase() ?? "";
    if (!args.all && args.statuses.length === 0 && statusLower === "done") return false;
    if (args.active && (statusLower === "done" || statusLower === "backlog")) return false;
    if (!matchesFilter(item.status, args.statuses)) return false;
    if (!matchesFilter(item.priority, args.priorities)) return false;
    if (!matchesFilter(item.route, args.routes)) return false;
    if (args.labels.length > 0) {
      const lowerLabels = item.labels.map((l) => l.toLowerCase());
      const ok = args.labels.every((want) => {
        const w = want.toLowerCase();
        return lowerLabels.some((l) => l === w || l.includes(w));
      });
      if (!ok) return false;
    }
    if (args.milestone) {
      const want = args.milestone.toLowerCase();
      if (!item.milestone?.toLowerCase().includes(want)) return false;
    }
    if (args.search) {
      const needle = args.search.toLowerCase().replace(/^#/, "");
      const hay = `${item.number ?? ""} ${item.title}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

function shortPriority(priority?: string): string | undefined {
  if (!priority) return undefined;
  return priority.trim();
}

export function formatBoardList(items: BoardItem[], args: ListArgs): string {
  const filtered = filterBoardItems(items, args);
  if (args.json) {
    const projected = filtered.map((it) => {
      const base: Record<string, unknown> = {
        number: it.number ?? null,
        title: it.title,
        status: it.status ?? null,
        priority: it.priority ?? null,
        route: it.route ?? null,
        labels: it.labels,
        milestone: it.milestone ?? null,
        url: it.url ?? null,
        id: it.id,
        type: it.type,
      };
      if (args.withBody) base.body = it.body ?? "";
      return base;
    });
    return JSON.stringify(projected, null, 2);
  }

  const groups = new Map<string, BoardItem[]>();
  for (const it of filtered) {
    const key = it.status || NO_STATUS_LABEL;
    const list = groups.get(key) ?? [];
    list.push(it);
    groups.set(key, list);
  }

  const keys = [...groups.keys()].sort((a, b) => {
    const [ra, sa] = statusRank(a);
    const [rb, sb] = statusRank(b);
    if (ra !== rb) return ra - rb;
    return sa.localeCompare(sb);
  });

  if (args.counts) {
    const lines = keys.map((k) => `${k}: ${groups.get(k)!.length}`);
    lines.push(`Total: ${filtered.length}`);
    return lines.join("\n");
  }

  if (filtered.length === 0) return "(no matching board items)";

  const out: string[] = [];
  for (const key of keys) {
    const group = groups.get(key)!.sort(compareItems);
    if (out.length > 0) out.push("");
    out.push(`=== ${key} (${group.length}) ===`);
    for (const it of group) {
      const idCol = it.number !== undefined ? `#${it.number}` : "(draft)";
      const tags: string[] = [];
      const pri = shortPriority(it.priority);
      if (pri) tags.push(`[${pri}]`);
      if (it.route) tags.push(`[${it.route}]`);
      let line = `${idCol}  ${tags.length ? `${tags.join(" ")} ` : ""}${it.title}`;
      if (args.verbose) {
        const extras: string[] = [];
        if (it.milestone) extras.push(`milestone=${it.milestone}`);
        if (it.labels.length) extras.push(`labels=${it.labels.join(",")}`);
        if (it.id) extras.push(`id=${it.id}`);
        if (extras.length) line += ` | ${extras.join(" | ")}`;
      }
      out.push(line);
    }
  }
  return out.join("\n");
}

export function formatIssueList(items: IssueSummary[], args: ListArgs): string {
  const filtered = items.filter((it) => {
    if (args.labels.length > 0) {
      const lower = it.labels.map((l) => l.toLowerCase());
      if (
        !args.labels.every((w) =>
          lower.some((l) => l === w.toLowerCase() || l.includes(w.toLowerCase()))
        )
      ) {
        return false;
      }
    }
    if (args.milestone && !it.milestone?.toLowerCase().includes(args.milestone.toLowerCase())) {
      return false;
    }
    if (args.search) {
      const needle = args.search.toLowerCase().replace(/^#/, "");
      if (!`${it.number} ${it.title}`.toLowerCase().includes(needle)) return false;
    }
    return true;
  });

  if (args.json) return JSON.stringify(filtered, null, 2);
  if (args.counts) return `Issues (${args.all ? "all" : args.state}): ${filtered.length}`;
  if (filtered.length === 0) return "(no matching issues)";

  return filtered
    .map((it) => {
      const labels = it.labels.length ? `[${it.labels.join(", ")}] ` : "";
      let line = `#${it.number}  ${it.state}  ${labels}${it.title}`;
      if (args.verbose && it.milestone) line += ` | milestone=${it.milestone}`;
      return line;
    })
    .join("\n");
}

export function formatIssueView(details: IssueDetail[], includeComments: boolean): string {
  const blocks: string[] = [];
  for (const d of details) {
    const lines: string[] = [`=== #${d.number} [${d.state}] ${d.title} ===`];
    if (d.url) lines.push(`URL: ${d.url}`);
    if (d.labels.length) lines.push(`Labels: ${d.labels.join(", ")}`);
    if (d.milestone) lines.push(`Milestone: ${d.milestone}`);
    if (d.assignees.length) lines.push(`Assignees: ${d.assignees.join(", ")}`);
    lines.push("");
    lines.push(d.body.trim() || "(no body)");
    if (includeComments && d.comments && d.comments.length > 0) {
      lines.push("");
      lines.push(`--- Comments (${d.comments.length}) ---`);
      for (const c of d.comments) {
        lines.push(`[${c.createdAt}] ${c.author}:`);
        lines.push(c.body.trim());
        lines.push("");
      }
    }
    blocks.push(lines.join("\n").trimEnd());
  }
  return blocks.join("\n\n");
}

export function formatFields(
  project: { title?: string; id: string },
  ref: ProjectRef,
  fields: ProjectField[]
): string {
  const lines: string[] = [
    `Project: ${project.title ? `${project.title} ` : ""}(${ref.owner}#${ref.number}, id=${project.id})`,
  ];
  for (const f of fields) {
    if (f.type === "ProjectV2SingleSelectField" && f.options?.length) {
      lines.push(`- ${f.name} (single-select): ${f.options.map((o) => o.name).join(" | ")}`);
    } else if (f.type === "ProjectV2IterationField") {
      lines.push(`- ${f.name} (iteration)`);
    } else if (f.type === "ProjectV2Field") {
      lines.push(`- ${f.name}`);
    }
  }
  return lines.join("\n");
}

function resolveContext(
  global: GlobalOptions,
  runner: CommandRunner
): { cwd: string; repo: string | null; project: ProjectRef | null } {
  const cwd = resolve(global.cwd);
  const cfg = parseBoardConfig(readCoordinatorConfig(cwd, runner));
  const repo = global.repo ?? cfg.repo ?? detectGitHubRepo(cwd, runner);
  const project = global.noProject
    ? null
    : global.project
      ? parseProjectSpec(global.project)
      : (cfg.project ?? null);
  if (global.project && !global.noProject && !project) {
    throw new Error(`invalid --project "${global.project}". Use owner#N or a GitHub project URL.`);
  }
  return { cwd, repo, project };
}

function fetchProjectMeta(
  project: ProjectRef,
  runner: CommandRunner,
  cwd: string
): { projectId: string; title?: string; fields: ProjectField[] } {
  const viewRes = runner(
    ["gh", "project", "view", String(project.number), "--owner", project.owner, "--format", "json"],
    { cwd }
  );
  if (viewRes.code !== 0) throw new Error(formatGhError("gh project view", viewRes));
  const view = parseJson<{ id: string; title?: string }>(viewRes.stdout, "project view JSON");

  const fieldRes = runner(
    [
      "gh",
      "project",
      "field-list",
      String(project.number),
      "--owner",
      project.owner,
      "--format",
      "json",
    ],
    { cwd }
  );
  if (fieldRes.code !== 0) throw new Error(formatGhError("gh project field-list", fieldRes));
  const fieldData = parseJson<{ fields: ProjectField[] }>(fieldRes.stdout, "project fields JSON");
  return { projectId: view.id, title: view.title, fields: fieldData.fields ?? [] };
}

function fetchBoardItems(
  project: ProjectRef,
  limit: number,
  runner: CommandRunner,
  cwd: string
): { items: BoardItem[]; totalCount: number } {
  const res = runner(
    [
      "gh",
      "project",
      "item-list",
      String(project.number),
      "--owner",
      project.owner,
      "--limit",
      String(limit),
      "--format",
      "json",
    ],
    { cwd }
  );
  if (res.code !== 0) throw new Error(formatGhError("gh project item-list", res));
  const data = parseJson<{ items?: Record<string, unknown>[]; totalCount?: number }>(
    res.stdout,
    "project items JSON"
  );
  const items = (data.items ?? []).map(normalizeBoardItem);
  return { items, totalCount: data.totalCount ?? items.length };
}

function findField(fields: ProjectField[], name: string): ProjectField {
  const needle = name.trim().toLowerCase();
  const field = fields.find((f) => f.name.toLowerCase() === needle);
  if (!field) {
    const names = fields.map((f) => f.name).join(", ");
    throw new Error(`unknown board field "${name}". Available fields: ${names}`);
  }
  return field;
}

function buildFieldEditArgs(
  projectId: string,
  itemId: string,
  field: ProjectField,
  value: string | null
): { args: string[]; label: string } {
  const base = [
    "gh",
    "project",
    "item-edit",
    "--project-id",
    projectId,
    "--id",
    itemId,
    "--field-id",
    field.id,
  ];
  if (value === null) {
    return { args: [...base, "--clear"], label: `${field.name}=<clear>` };
  }
  if (field.type === "ProjectV2SingleSelectField") {
    const opt = matchOption(value, field.options ?? [], field.name);
    return {
      args: [...base, "--single-select-option-id", opt.id],
      label: `${field.name}="${opt.name}"`,
    };
  }
  return { args: [...base, "--text", value], label: `${field.name}="${value}"` };
}

function readTextSource(
  inline: string | undefined,
  filePath: string | undefined,
  fromStdin: boolean
): string | undefined {
  if (inline !== undefined) return inline;
  if (filePath !== undefined) return readFileSync(filePath, "utf8");
  if (fromStdin) return readFileSync(0, "utf8");
  return undefined;
}

function normalizeIssueDetail(raw: Record<string, unknown>): IssueDetail {
  const labelsRaw = Array.isArray(raw.labels) ? raw.labels : [];
  const assigneesRaw = Array.isArray(raw.assignees) ? raw.assignees : [];
  const milestoneObj = raw.milestone as Record<string, unknown> | undefined;
  const commentsRaw = Array.isArray(raw.comments) ? raw.comments : undefined;
  return {
    number: Number(raw.number),
    title: String(raw.title ?? ""),
    state: String(raw.state ?? ""),
    body: typeof raw.body === "string" ? raw.body : "",
    labels: labelsRaw
      .map((l) => (typeof l === "string" ? l : String((l as Record<string, unknown>)?.name ?? "")))
      .filter(Boolean),
    assignees: assigneesRaw
      .map((a) => (typeof a === "string" ? a : String((a as Record<string, unknown>)?.login ?? "")))
      .filter(Boolean),
    milestone: typeof milestoneObj?.title === "string" ? milestoneObj.title : undefined,
    url: typeof raw.url === "string" ? raw.url : undefined,
    comments: commentsRaw?.map((c) => {
      const obj = c as Record<string, unknown>;
      const author = (obj.author as Record<string, unknown> | undefined)?.login;
      return {
        author: typeof author === "string" ? author : "unknown",
        createdAt: typeof obj.createdAt === "string" ? obj.createdAt : "",
        body: typeof obj.body === "string" ? obj.body : "",
      };
    }),
  };
}

function collectBoardEdits(input: {
  status?: string;
  priority?: string;
  route?: string;
  fields: Array<{ name: string; value: string }>;
  clears?: string[];
}): Array<{ name: string; value: string | null }> {
  const edits: Array<{ name: string; value: string | null }> = [];
  if (input.status !== undefined) edits.push({ name: "Status", value: input.status });
  if (input.priority !== undefined) edits.push({ name: "Priority", value: input.priority });
  if (input.route !== undefined) edits.push({ name: "Route", value: input.route });
  for (const f of input.fields) edits.push({ name: f.name, value: f.value });
  for (const c of input.clears ?? []) edits.push({ name: c, value: null });
  return edits;
}

export function main(
  argv: string[] = process.argv.slice(2),
  io: {
    runner?: CommandRunner;
    writeOut?: (s: string) => void;
    writeErr?: (s: string) => void;
    readStdin?: () => string;
  } = {}
): number {
  const runner = io.runner ?? defaultRunner;
  const writeOut = io.writeOut ?? ((s: string) => process.stdout.write(`${s}\n`));
  const writeErr = io.writeErr ?? ((s: string) => process.stderr.write(`${s}\n`));
  const readStdin = io.readStdin ?? (() => readFileSync(0, "utf8"));

  let parsed: ParsedCommand;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    writeErr(`logic-board: ${(err as Error).message}`);
    writeErr(usageText());
    return 2;
  }

  if (parsed.command.kind === "help") {
    writeOut(usageText());
    return 0;
  }

  try {
    const ctx = resolveContext(parsed.global, runner);
    const cmd = parsed.command;

    if (cmd.kind === "list") {
      if (ctx.project) {
        const { items, totalCount } = fetchBoardItems(ctx.project, cmd.limit, runner, ctx.cwd);
        if (totalCount > items.length) {
          writeErr(
            `logic-board: fetched ${items.length} of ${totalCount} board items; pass --limit ${totalCount} to see all`
          );
        }
        writeOut(formatBoardList(items, cmd));
        return 0;
      }
      const state = cmd.all ? "all" : cmd.state;
      const ghArgs = ["gh", "issue", "list"];
      if (ctx.repo) ghArgs.push("--repo", ctx.repo);
      ghArgs.push(
        "--state",
        state,
        "--limit",
        String(cmd.limit),
        "--json",
        "number,title,state,labels,milestone,assignees,url"
      );
      const res = runner(ghArgs, { cwd: ctx.cwd });
      if (res.code !== 0) throw new Error(formatGhError("gh issue list", res));
      const raw = parseJson<Record<string, unknown>[]>(res.stdout, "issue list JSON");
      const summaries: IssueSummary[] = raw.map(normalizeIssueDetail);
      writeOut(formatIssueList(summaries, cmd));
      return 0;
    }

    if (cmd.kind === "view") {
      const fields = cmd.comments
        ? "number,title,state,body,labels,milestone,assignees,url,comments"
        : "number,title,state,body,labels,milestone,assignees,url";
      const details: IssueDetail[] = [];
      for (const n of cmd.numbers) {
        const ghArgs = ["gh", "issue", "view", String(n)];
        if (ctx.repo) ghArgs.push("--repo", ctx.repo);
        ghArgs.push("--json", fields);
        const res = runner(ghArgs, { cwd: ctx.cwd });
        if (res.code !== 0) throw new Error(formatGhError(`gh issue view ${n}`, res));
        details.push(
          normalizeIssueDetail(parseJson<Record<string, unknown>>(res.stdout, "issue JSON"))
        );
      }
      if (cmd.json) {
        writeOut(JSON.stringify(details.length === 1 ? details[0] : details, null, 2));
      } else {
        writeOut(formatIssueView(details, cmd.comments));
      }
      return 0;
    }

    if (cmd.kind === "fields") {
      if (!ctx.project) {
        throw new Error(
          "no Project board configured in .agents/coordinator.md (pass --project owner#N)"
        );
      }
      const meta = fetchProjectMeta(ctx.project, runner, ctx.cwd);
      if (cmd.json) {
        writeOut(
          JSON.stringify({ id: meta.projectId, title: meta.title, fields: meta.fields }, null, 2)
        );
      } else {
        writeOut(formatFields({ id: meta.projectId, title: meta.title }, ctx.project, meta.fields));
      }
      return 0;
    }

    if (cmd.kind === "set") {
      const boardEdits = collectBoardEdits(cmd);
      const hasIssueEdit =
        cmd.addLabels.length > 0 ||
        cmd.removeLabels.length > 0 ||
        cmd.milestone !== undefined ||
        cmd.addAssignees.length > 0 ||
        cmd.removeAssignees.length > 0;

      let meta: { projectId: string; title?: string; fields: ProjectField[] } | null = null;
      let itemByNum = new Map<number, BoardItem>();
      if (boardEdits.length > 0) {
        if (!ctx.project) {
          throw new Error(
            "no Project board configured for board field updates (pass --project owner#N or use label/milestone flags)"
          );
        }
        meta = fetchProjectMeta(ctx.project, runner, ctx.cwd);
        const { items } = fetchBoardItems(ctx.project, 200, runner, ctx.cwd);
        for (const it of items) {
          if (it.number !== undefined) itemByNum.set(it.number, it);
        }
      }

      const lines: string[] = [];
      for (const n of cmd.numbers) {
        if (hasIssueEdit) {
          const editArgs = ["gh", "issue", "edit", String(n)];
          if (ctx.repo) editArgs.push("--repo", ctx.repo);
          for (const l of cmd.addLabels) editArgs.push("--add-label", l);
          for (const l of cmd.removeLabels) editArgs.push("--remove-label", l);
          if (cmd.milestone !== undefined) editArgs.push("--milestone", cmd.milestone);
          for (const a of cmd.addAssignees) editArgs.push("--add-assignee", a);
          for (const a of cmd.removeAssignees) editArgs.push("--remove-assignee", a);
          if (cmd.dryRun) {
            lines.push(`[dry-run] #${n}: ${editArgs.join(" ")}`);
          } else {
            const res = runner(editArgs, { cwd: ctx.cwd });
            if (res.code !== 0) throw new Error(formatGhError(`gh issue edit ${n}`, res));
            lines.push(`#${n}: updated issue metadata`);
          }
        }

        if (boardEdits.length > 0 && meta && ctx.project) {
          const existing = itemByNum.get(n);
          let itemId = existing?.id ?? "";
          if (!itemId) {
            if (!ctx.repo) {
              throw new Error(`#${n} is not on the board and no repo is configured to add it`);
            }
            const url = `https://github.com/${ctx.repo}/issues/${n}`;
            if (cmd.dryRun) {
              itemId = `<new-item-${n}>`;
              lines.push(
                `[dry-run] #${n}: gh project item-add ${ctx.project.number} --owner ${ctx.project.owner} --url ${url}`
              );
            } else {
              const addRes = runner(
                [
                  "gh",
                  "project",
                  "item-add",
                  String(ctx.project.number),
                  "--owner",
                  ctx.project.owner,
                  "--url",
                  url,
                  "--format",
                  "json",
                ],
                { cwd: ctx.cwd }
              );
              if (addRes.code !== 0)
                throw new Error(formatGhError(`gh project item-add #${n}`, addRes));
              const added = parseJson<{ id: string }>(addRes.stdout, "item-add JSON");
              itemId = added.id;
              lines.push(`#${n}: added to board (${itemId})`);
            }
          }

          const updatedLabels: string[] = [];
          for (const edit of boardEdits) {
            const field = findField(meta.fields, edit.name);
            const built = buildFieldEditArgs(meta.projectId, itemId, field, edit.value);
            if (cmd.dryRun) {
              lines.push(`[dry-run] #${n}: ${built.label} (${built.args.join(" ")})`);
            } else {
              const res = runner(built.args, { cwd: ctx.cwd });
              if (res.code !== 0)
                throw new Error(formatGhError(`gh project item-edit #${n} ${field.name}`, res));
              updatedLabels.push(built.label);
            }
          }
          if (!cmd.dryRun && updatedLabels.length > 0) {
            lines.push(`#${n}: ${updatedLabels.join(", ")}`);
          }
        }
      }
      writeOut(lines.join("\n"));
      return 0;
    }

    if (cmd.kind === "create") {
      const body = cmd.bodyStdin
        ? readStdin()
        : (readTextSource(cmd.body, cmd.bodyFile, false) ?? "");
      const ghArgs = ["gh", "issue", "create"];
      if (ctx.repo) ghArgs.push("--repo", ctx.repo);
      ghArgs.push("--title", cmd.title, "--body-file", "-");
      for (const l of cmd.labels) ghArgs.push("--label", l);
      if (cmd.milestone) ghArgs.push("--milestone", cmd.milestone);
      for (const a of cmd.assignees) ghArgs.push("--assignee", a);

      const boardEdits = collectBoardEdits(cmd);
      if (cmd.dryRun) {
        writeOut(`[dry-run] ${ghArgs.join(" ")}`);
        if (ctx.project) {
          const meta = boardEdits.length ? fetchProjectMeta(ctx.project, runner, ctx.cwd) : null;
          writeOut(`[dry-run] add to board ${ctx.project.owner}#${ctx.project.number}`);
          if (meta) {
            for (const edit of boardEdits) {
              const field = findField(meta.fields, edit.name);
              const built = buildFieldEditArgs(meta.projectId, "<new-item>", field, edit.value);
              writeOut(`[dry-run] set ${built.label}`);
            }
          }
        }
        return 0;
      }

      const res = runner(ghArgs, { cwd: ctx.cwd, stdin: body });
      if (res.code !== 0) throw new Error(formatGhError("gh issue create", res));
      const url = res.stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? "";
      const numMatch = /\/issues\/(\d+)$/.exec(url);
      const issueNum = numMatch ? Number(numMatch[1]) : undefined;

      if (ctx.project && url) {
        const addRes = runner(
          [
            "gh",
            "project",
            "item-add",
            String(ctx.project.number),
            "--owner",
            ctx.project.owner,
            "--url",
            url,
            "--format",
            "json",
          ],
          { cwd: ctx.cwd }
        );
        if (addRes.code !== 0) throw new Error(formatGhError("gh project item-add", addRes));
        const added = parseJson<{ id: string }>(addRes.stdout, "item-add JSON");
        if (boardEdits.length > 0) {
          const meta = fetchProjectMeta(ctx.project, runner, ctx.cwd);
          for (const edit of boardEdits) {
            const field = findField(meta.fields, edit.name);
            const built = buildFieldEditArgs(meta.projectId, added.id, field, edit.value);
            const editRes = runner(built.args, { cwd: ctx.cwd });
            if (editRes.code !== 0) {
              throw new Error(formatGhError(`gh project item-edit ${field.name}`, editRes));
            }
          }
        }
      }

      writeOut(`${issueNum !== undefined ? `#${issueNum}` : ""}\t${url}`.trim());
      return 0;
    }

    if (cmd.kind === "comment") {
      const body = cmd.bodyStdin
        ? readStdin()
        : (readTextSource(cmd.body, cmd.bodyFile, false) ?? "");
      const ghArgs = ["gh", "issue", "comment", String(cmd.number)];
      if (ctx.repo) ghArgs.push("--repo", ctx.repo);
      ghArgs.push("--body-file", "-");
      if (cmd.dryRun) {
        writeOut(`[dry-run] ${ghArgs.join(" ")} (${body.length} chars)`);
        return 0;
      }
      const res = runner(ghArgs, { cwd: ctx.cwd, stdin: body });
      if (res.code !== 0) throw new Error(formatGhError(`gh issue comment ${cmd.number}`, res));
      writeOut(`#${cmd.number}: commented`);
      return 0;
    }

    if (cmd.kind === "close") {
      const comment =
        cmd.comment !== undefined
          ? cmd.comment
          : cmd.commentFile !== undefined
            ? readFileSync(cmd.commentFile, "utf8")
            : undefined;

      let meta: { projectId: string; title?: string; fields: ProjectField[] } | null = null;
      let statusField: ProjectField | null = null;
      let statusOpt: ProjectFieldOption | null = null;
      const itemByNum = new Map<number, BoardItem>();
      if (ctx.project && !cmd.noBoardStatus) {
        meta = fetchProjectMeta(ctx.project, runner, ctx.cwd);
        const found = meta.fields.find((f) => f.name.toLowerCase() === "status");
        if (found && found.type === "ProjectV2SingleSelectField" && found.options?.length) {
          statusField = found;
          statusOpt = matchOption(cmd.status, found.options, found.name);
        }
        const { items } = fetchBoardItems(ctx.project, 200, runner, ctx.cwd);
        for (const it of items) {
          if (it.number !== undefined) itemByNum.set(it.number, it);
        }
      }

      const lines: string[] = [];
      for (const n of cmd.numbers) {
        const ghArgs = ["gh", "issue", "close", String(n)];
        if (ctx.repo) ghArgs.push("--repo", ctx.repo);
        ghArgs.push("--reason", cmd.reason);
        if (comment !== undefined) ghArgs.push("--comment", comment);
        if (cmd.dryRun) {
          lines.push(`[dry-run] #${n}: ${ghArgs.join(" ")}`);
        } else {
          const res = runner(ghArgs, { cwd: ctx.cwd });
          if (res.code !== 0) throw new Error(formatGhError(`gh issue close ${n}`, res));
        }

        const item = itemByNum.get(n);
        if (meta && statusField && statusOpt && item) {
          const editArgs = [
            "gh",
            "project",
            "item-edit",
            "--project-id",
            meta.projectId,
            "--id",
            item.id,
            "--field-id",
            statusField.id,
            "--single-select-option-id",
            statusOpt.id,
          ];
          if (cmd.dryRun) {
            lines.push(`[dry-run] #${n}: ${statusField.name}="${statusOpt.name}"`);
          } else {
            const editRes = runner(editArgs, { cwd: ctx.cwd });
            if (editRes.code !== 0) {
              throw new Error(
                formatGhError(`gh project item-edit #${n} ${statusField.name}`, editRes)
              );
            }
            lines.push(`#${n}: closed (${cmd.reason}), ${statusField.name}="${statusOpt.name}"`);
          }
        } else if (!cmd.dryRun) {
          lines.push(`#${n}: closed (${cmd.reason})`);
        }
      }
      writeOut(lines.join("\n"));
      return 0;
    }

    return 0;
  } catch (err) {
    writeErr(`logic-board: ${(err as Error).message}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exit(main());
}
