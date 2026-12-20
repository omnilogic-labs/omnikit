import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { BASH } from "./bash";
import {
  formatBoardList,
  formatFields,
  formatGhError,
  formatIssueList,
  formatIssueView,
  main,
  matchOption,
  normalizeBoardItem,
  parseArgs,
  parseBoardConfig,
  parseGitRemoteRepo,
  parseProjectSpec,
  parseRepoSpec,
  stripBom,
  type CommandRunner,
  type ProjectField,
  type RunResult,
} from "../plugins/logic-fm/lib/board";

const REPO = join(import.meta.dir, "..");
const BOARD_BIN = join(REPO, "plugins/logic-fm/bin/logic-board");

const SAMPLE_FIELDS: ProjectField[] = [
  { id: "F_TITLE", name: "Title", type: "ProjectV2Field" },
  {
    id: "F_STATUS",
    name: "Status",
    type: "ProjectV2SingleSelectField",
    options: [
      { id: "O_READY", name: "Ready to Land" },
      { id: "O_PROG", name: "In Progress" },
      { id: "O_REV", name: "In Review" },
      { id: "O_TODO", name: "Todo" },
      { id: "O_PARK", name: "Parked" },
      { id: "O_BACK", name: "Backlog" },
      { id: "O_DONE", name: "Done" },
    ],
  },
  {
    id: "F_PRI",
    name: "Priority",
    type: "ProjectV2SingleSelectField",
    options: [
      { id: "O_P0", name: "P0 (Land First)" },
      { id: "O_P1", name: "P1 (High)" },
      { id: "O_P2", name: "P2 (Medium)" },
    ],
  },
  {
    id: "F_ROUTE",
    name: "Route",
    type: "ProjectV2SingleSelectField",
    options: [
      { id: "O_NEON", name: "Neon" },
      { id: "O_ASTRA", name: "Astra" },
    ],
  },
  { id: "F_NOTE", name: "Note", type: "ProjectV2Field" },
];

const SAMPLE_RAW_ITEMS = [
  {
    id: "PVTI_403",
    title: "Land Wave 31",
    status: "Ready to Land",
    priority: "P0 (Land First)",
    route: "Neon",
    labels: ["priority:p0", "area:gameplay"],
    milestone: { title: "Wave 31+" },
    content: {
      number: 403,
      type: "Issue",
      title: "Land Wave 31",
      body: "Very long markdown body that must stay hidden in list view.",
      repository: "org/repo",
      url: "https://github.com/org/repo/issues/403",
    },
  },
  {
    id: "PVTI_407",
    title: "Drop Pod v2",
    status: "Todo",
    priority: "P1 (High)",
    route: "Astra",
    labels: ["priority:p1"],
    milestone: { title: "Wave 31+" },
    content: {
      number: 407,
      type: "Issue",
      title: "Drop Pod v2",
      body: "Another body.",
      repository: "org/repo",
      url: "https://github.com/org/repo/issues/407",
    },
  },
  {
    id: "PVTI_410",
    title: "Old Backlog Task",
    status: "Backlog",
    priority: "P2 (Medium)",
    route: "Neon",
    labels: [],
    content: {
      number: 410,
      type: "Issue",
      title: "Old Backlog Task",
      body: "",
      repository: "org/repo",
      url: "https://github.com/org/repo/issues/410",
    },
  },
  {
    id: "PVTI_300",
    title: "Already Done",
    status: "Done",
    priority: "P0 (Land First)",
    route: "Neon",
    labels: [],
    content: {
      number: 300,
      type: "Issue",
      title: "Already Done",
      body: "",
      repository: "org/repo",
      url: "https://github.com/org/repo/issues/300",
    },
  },
  {
    id: "PVTI_DRAFT",
    title: "Draft Idea",
    status: "In Progress",
    labels: [],
    content: { type: "DraftIssue", title: "Draft Idea", body: "secret" },
  },
];

function makeRunner(
  handler: (cmd: string[], opts?: { cwd?: string; stdin?: string }) => RunResult
) {
  const calls: Array<{ cmd: string[]; stdin?: string }> = [];
  const runner: CommandRunner = (cmd, opts) => {
    calls.push({ cmd, stdin: opts?.stdin });
    return handler(cmd, opts);
  };
  return { calls, runner };
}

function runMain(argv: string[], runner: CommandRunner, stdinText = "") {
  const out: string[] = [];
  const err: string[] = [];
  const code = main(argv, {
    runner,
    writeOut: (s) => out.push(s),
    writeErr: (s) => err.push(s),
    readStdin: () => stdinText,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("logic-board config parsing", () => {
  test("parses repo specs and ignores generic keywords", () => {
    expect(parseRepoSpec("numinous-engineering/garden-of-engines")).toBe(
      "numinous-engineering/garden-of-engines"
    );
    expect(parseRepoSpec("https://github.com/org/repo.git")).toBe("org/repo");
    expect(parseRepoSpec("[repo](https://github.com/org/repo)")).toBe("org/repo");
    expect(parseRepoSpec("github")).toBeNull();
    expect(parseRepoSpec("none")).toBeNull();
  });

  test("parses project specs from URLs, parentheticals, and shorthand", () => {
    expect(
      parseProjectSpec(
        "https://github.com/orgs/numinous-engineering/projects/1 (numinous-engineering#1)"
      )
    ).toEqual({ owner: "numinous-engineering", number: 1 });
    expect(parseProjectSpec("https://github.com/users/alice/projects/4")).toEqual({
      owner: "alice",
      number: 4,
    });
    expect(parseProjectSpec("[board](https://github.com/orgs/acme/projects/7)")).toEqual({
      owner: "acme",
      number: 7,
    });
    expect(parseProjectSpec("acme#12")).toEqual({ owner: "acme", number: 12 });
    expect(parseProjectSpec("@me#2")).toEqual({ owner: "@me", number: 2 });
    expect(parseProjectSpec("none")).toBeNull();
  });

  test("parses .agents/coordinator.md bullets, bold keys, and backticks", () => {
    const md = [
      "- **Issue tracker:** `numinous-engineering/garden-of-engines`",
      "- **Project board:** https://github.com/orgs/numinous-engineering/projects/1 (numinous-engineering#1)",
    ].join("\n");
    expect(parseBoardConfig(md)).toEqual({
      repo: "numinous-engineering/garden-of-engines",
      project: { owner: "numinous-engineering", number: 1 },
    });
    expect(parseBoardConfig("Issue tracker: github\nProject board: none\n")).toEqual({});
  });

  test("parses SSH and HTTPS git remotes", () => {
    expect(parseGitRemoteRepo("git@github.com:org/repo.git")).toBe("org/repo");
    expect(parseGitRemoteRepo("ssh://git@github.com/org/repo.git")).toBe("org/repo");
    expect(parseGitRemoteRepo("https://github.com/org/repo.git")).toBe("org/repo");
    expect(parseGitRemoteRepo("https://gitlab.com/org/repo.git")).toBeNull();
  });
});

describe("logic-board argument parsing and option matching", () => {
  test("parses all subcommands and global flags", () => {
    expect(parseArgs(["--help"]).command.kind).toBe("help");
    expect(parseArgs([]).command.kind).toBe("help");

    const ls = parseArgs([
      "--repo",
      "org/repo",
      "ls",
      "--status",
      "Ready to Land",
      "--priority",
      "P0",
      "--route",
      "Neon",
      "--counts",
      "--all",
    ]);
    expect(ls.global.repo).toBe("org/repo");
    expect(ls.command.kind).toBe("list");
    if (ls.command.kind === "list") {
      expect(ls.command.statuses).toEqual(["Ready to Land"]);
      expect(ls.command.priorities).toEqual(["P0"]);
      expect(ls.command.routes).toEqual(["Neon"]);
      expect(ls.command.counts).toBe(true);
      expect(ls.command.all).toBe(true);
    }

    const view = parseArgs(["view", "#403", "404", "--comments"]);
    expect(view.command).toEqual({
      kind: "view",
      numbers: [403, 404],
      comments: true,
      json: false,
    });

    const set = parseArgs([
      "set",
      "403",
      "#404",
      "--status",
      "In Progress",
      "--field",
      "Note=check logs",
      "--clear",
      "Route",
      "--add-label",
      "a,b",
      "--dry-run",
    ]);
    expect(set.command.kind).toBe("set");
    if (set.command.kind === "set") {
      expect(set.command.numbers).toEqual([403, 404]);
      expect(set.command.fields).toEqual([{ name: "Note", value: "check logs" }]);
      expect(set.command.clears).toEqual(["Route"]);
      expect(set.command.addLabels).toEqual(["a", "b"]);
      expect(set.command.dryRun).toBe(true);
    }

    const close = parseArgs(["close", "12", "--reason", "not-planned", "--no-board-status"]);
    expect(close.command).toEqual({
      kind: "close",
      numbers: [12],
      reason: "not planned",
      status: "Done",
      noBoardStatus: true,
      dryRun: false,
    });
  });

  test("rejects invalid arguments clearly", () => {
    expect(() => parseArgs(["bogus"])).toThrow("unknown command");
    expect(() => parseArgs(["view"])).toThrow("at least one issue number");
    expect(() => parseArgs(["set", "1"])).toThrow("at least one change flag");
    expect(() => parseArgs(["create"])).toThrow("requires --title");
    expect(() => parseArgs(["comment", "1"])).toThrow("exactly one");
  });

  test("matches single-select options by exact name or unique prefix", () => {
    const priOpts = SAMPLE_FIELDS.find((f) => f.name === "Priority")!.options!;
    const stOpts = SAMPLE_FIELDS.find((f) => f.name === "Status")!.options!;
    expect(matchOption("p0", priOpts, "Priority").name).toBe("P0 (Land First)");
    expect(matchOption("ready", stOpts, "Status").name).toBe("Ready to Land");
    expect(() => matchOption("in", stOpts, "Status")).toThrow("ambiguous Status");
    expect(() => matchOption("nope", stOpts, "Status")).toThrow("Valid options:");
  });
});

describe("logic-board formatting", () => {
  const items = SAMPLE_RAW_ITEMS.map(normalizeBoardItem);

  test("groups in workflow order, omits Done and bodies by default", () => {
    const parsed = parseArgs(["list"]).command;
    if (parsed.kind !== "list") throw new Error("expected list");
    const text = formatBoardList(items, parsed);
    expect(text).toContain("=== Ready to Land (1) ===");
    expect(text).toContain("=== In Progress (1) ===");
    expect(text).toContain("=== Todo (1) ===");
    expect(text).toContain("=== Backlog (1) ===");
    expect(text).not.toContain("Already Done");
    expect(text).not.toContain("Very long markdown body");
    expect(text).not.toContain("PVTI_403");
    expect(text.indexOf("Ready to Land")).toBeLessThan(text.indexOf("In Progress"));
    expect(text.indexOf("In Progress")).toBeLessThan(text.indexOf("Todo"));
    expect(text).toContain("(draft)  Draft Idea");
  });

  test("supports --active, --all, --counts, --verbose, and --json", () => {
    const active = parseArgs(["list", "--active"]).command;
    if (active.kind !== "list") throw new Error("expected list");
    expect(formatBoardList(items, active)).not.toContain("Backlog");

    const all = parseArgs(["list", "--all", "--counts"]).command;
    if (all.kind !== "list") throw new Error("expected list");
    expect(formatBoardList(items, all)).toContain("Done: 1");
    expect(formatBoardList(items, all)).toContain("Total: 5");

    const verbose = parseArgs(["list", "--status", "Ready", "--verbose"]).command;
    if (verbose.kind !== "list") throw new Error("expected list");
    const vText = formatBoardList(items, verbose);
    expect(vText).toContain("milestone=Wave 31+");
    expect(vText).toContain("id=PVTI_403");

    const json = parseArgs(["list", "--status", "Ready", "--json"]).command;
    if (json.kind !== "list") throw new Error("expected list");
    const parsedJson = JSON.parse(formatBoardList(items, json)) as Record<string, unknown>[];
    expect(parsedJson).toHaveLength(1);
    expect(parsedJson[0]).not.toHaveProperty("body");

    const withBody = parseArgs(["list", "--status", "Ready", "--json", "--with-body"]).command;
    if (withBody.kind !== "list") throw new Error("expected list");
    const parsedBody = JSON.parse(formatBoardList(items, withBody)) as Record<string, unknown>[];
    expect(parsedBody[0].body).toContain("Very long markdown body");
  });

  test("formats issues-only fallback, issue view, and fields", () => {
    const ls = parseArgs(["list"]).command;
    if (ls.kind !== "list") throw new Error("expected list");
    const issueText = formatIssueList(
      [{ number: 12, title: "Bug", state: "OPEN", labels: ["kind:bug"], assignees: [] }],
      ls
    );
    expect(issueText).toBe("#12  OPEN  [kind:bug] Bug");

    const viewText = formatIssueView(
      [
        {
          number: 403,
          title: "Land Wave 31",
          state: "OPEN",
          labels: ["priority:p0"],
          assignees: ["mike"],
          milestone: "Wave 31+",
          url: "https://github.com/org/repo/issues/403",
          body: "Details here",
          comments: [{ author: "alice", createdAt: "2026-12-20T00:00:00Z", body: "LGTM" }],
        },
      ],
      true
    );
    expect(viewText).toContain("=== #403 [OPEN] Land Wave 31 ===");
    expect(viewText).toContain("--- Comments (1) ---");
    expect(viewText).toContain("alice:\nLGTM");

    const fText = formatFields(
      { id: "PVT_1", title: "Board" },
      { owner: "org", number: 1 },
      SAMPLE_FIELDS
    );
    expect(fText).toContain("Project: Board (org#1, id=PVT_1)");
    expect(fText).toContain("Priority (single-select): P0 (Land First) | P1 (High) | P2 (Medium)");
  });
});

describe("logic-board end-to-end mocked workflows", () => {
  test("strips UTF-8 BOM and warns when totalCount exceeds fetched items", () => {
    const { runner } = makeRunner((cmd) => {
      if (cmd[1] === "project" && cmd[2] === "item-list") {
        return {
          code: 0,
          stdout: `\uFEFF${JSON.stringify({ items: [SAMPLE_RAW_ITEMS[0]], totalCount: 56 })}`,
          stderr: "",
        };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    });

    const res = runMain(["--repo", "org/repo", "--project", "org#1", "list"], runner);
    expect(res.code).toBe(0);
    expect(res.out).toContain("#403");
    expect(res.err).toContain("fetched 1 of 56 board items");
  });

  test("set updates existing item, auto-adds unboarded item, and updates labels", () => {
    const { calls, runner } = makeRunner((cmd) => {
      if (cmd[1] === "project" && cmd[2] === "view") {
        return { code: 0, stdout: JSON.stringify({ id: "PVT_1", title: "Board" }), stderr: "" };
      }
      if (cmd[1] === "project" && cmd[2] === "field-list") {
        return { code: 0, stdout: JSON.stringify({ fields: SAMPLE_FIELDS }), stderr: "" };
      }
      if (cmd[1] === "project" && cmd[2] === "item-list") {
        return {
          code: 0,
          stdout: JSON.stringify({ items: [SAMPLE_RAW_ITEMS[0]], totalCount: 1 }),
          stderr: "",
        };
      }
      if (cmd[1] === "project" && cmd[2] === "item-add") {
        return { code: 0, stdout: JSON.stringify({ id: "PVTI_NEW_999" }), stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    const res = runMain(
      [
        "--repo",
        "org/repo",
        "--project",
        "org#1",
        "set",
        "403",
        "999",
        "--status",
        "In Review",
        "--priority",
        "P0",
        "--add-label",
        "status:parked",
      ],
      runner
    );
    expect(res.code).toBe(0);
    expect(res.out).toContain("#999: added to board (PVTI_NEW_999)");
    expect(
      calls.some(
        (c) =>
          c.cmd.includes("item-add") && c.cmd.includes("https://github.com/org/repo/issues/999")
      )
    ).toBe(true);
    expect(calls.some((c) => c.cmd.includes("item-edit") && c.cmd.includes("O_REV"))).toBe(true);
    expect(calls.some((c) => c.cmd.includes("item-edit") && c.cmd.includes("O_P0"))).toBe(true);
    expect(
      calls.some(
        (c) => c.cmd[1] === "issue" && c.cmd[2] === "edit" && c.cmd.includes("status:parked")
      )
    ).toBe(true);
  });

  test("set --dry-run performs no mutating gh calls", () => {
    const { calls, runner } = makeRunner((cmd) => {
      if (cmd[1] === "project" && cmd[2] === "view") {
        return { code: 0, stdout: JSON.stringify({ id: "PVT_1", title: "Board" }), stderr: "" };
      }
      if (cmd[1] === "project" && cmd[2] === "field-list") {
        return { code: 0, stdout: JSON.stringify({ fields: SAMPLE_FIELDS }), stderr: "" };
      }
      if (cmd[1] === "project" && cmd[2] === "item-list") {
        return {
          code: 0,
          stdout: JSON.stringify({ items: [SAMPLE_RAW_ITEMS[0]], totalCount: 1 }),
          stderr: "",
        };
      }
      if (cmd[0] === "git") return { code: 1, stdout: "", stderr: "" };
      throw new Error(`unexpected mutating call: ${cmd.join(" ")}`);
    });

    const res = runMain(
      ["--repo", "org/repo", "--project", "org#1", "set", "403", "--status", "Parked", "--dry-run"],
      runner
    );
    expect(res.code).toBe(0);
    expect(res.out).toContain('[dry-run] #403: Status="Parked"');
    expect(calls.some((c) => c.cmd.includes("item-edit"))).toBe(false);
  });

  test("create pipes stdin body, adds to board, and sets initial fields", () => {
    const { calls, runner } = makeRunner((cmd) => {
      if (cmd[1] === "issue" && cmd[2] === "create") {
        return { code: 0, stdout: "https://github.com/org/repo/issues/500\n", stderr: "" };
      }
      if (cmd[1] === "project" && cmd[2] === "item-add") {
        return { code: 0, stdout: JSON.stringify({ id: "PVTI_500" }), stderr: "" };
      }
      if (cmd[1] === "project" && cmd[2] === "view") {
        return { code: 0, stdout: JSON.stringify({ id: "PVT_1", title: "Board" }), stderr: "" };
      }
      if (cmd[1] === "project" && cmd[2] === "field-list") {
        return { code: 0, stdout: JSON.stringify({ fields: SAMPLE_FIELDS }), stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    const res = runMain(
      [
        "--repo",
        "org/repo",
        "--project",
        "org#1",
        "create",
        "--title",
        "New slice",
        "--body-stdin",
        "--status",
        "Todo",
        "--priority",
        "P1",
      ],
      runner,
      "Line 1\nLine 2"
    );
    expect(res.code).toBe(0);
    expect(res.out).toBe("#500\thttps://github.com/org/repo/issues/500");
    const createCall = calls.find((c) => c.cmd[1] === "issue" && c.cmd[2] === "create");
    expect(createCall?.stdin).toBe("Line 1\nLine 2");
    expect(calls.some((c) => c.cmd.includes("item-edit") && c.cmd.includes("O_TODO"))).toBe(true);
    expect(calls.some((c) => c.cmd.includes("item-edit") && c.cmd.includes("O_P1"))).toBe(true);
  });

  test("close closes issues and moves Status to Done unless --no-board-status", () => {
    const { calls, runner } = makeRunner((cmd) => {
      if (cmd[1] === "project" && cmd[2] === "view") {
        return { code: 0, stdout: JSON.stringify({ id: "PVT_1", title: "Board" }), stderr: "" };
      }
      if (cmd[1] === "project" && cmd[2] === "field-list") {
        return { code: 0, stdout: JSON.stringify({ fields: SAMPLE_FIELDS }), stderr: "" };
      }
      if (cmd[1] === "project" && cmd[2] === "item-list") {
        return {
          code: 0,
          stdout: JSON.stringify({ items: [SAMPLE_RAW_ITEMS[0]], totalCount: 1 }),
          stderr: "",
        };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    const res = runMain(
      [
        "--repo",
        "org/repo",
        "--project",
        "org#1",
        "close",
        "403",
        "--comment",
        "Landed in abc123.",
      ],
      runner
    );
    expect(res.code).toBe(0);
    expect(res.out).toContain('#403: closed (completed), Status="Done"');
    expect(calls.some((c) => c.cmd.includes("item-edit") && c.cmd.includes("O_DONE"))).toBe(true);
  });

  test("appends scope refresh hint when gh reports missing project scope", () => {
    const err = formatGhError("gh project item-list", {
      code: 1,
      stdout: "",
      stderr: "error: your authentication token is missing required scopes [read:project]",
    });
    expect(err).toContain("gh auth refresh -s project");
  });

  test("stripBom only removes a leading BOM", () => {
    expect(stripBom("\uFEFF{}")).toBe("{}");
    expect(stripBom("{}")).toBe("{}");
  });

  test("CLI wrapper bin/logic-board prints help cleanly", () => {
    const res = Bun.spawnSync([BASH, BOARD_BIN, "--help"], { stdout: "pipe", stderr: "pipe" });
    expect(res.exitCode).toBe(0);
    expect(res.stdout.toString()).toContain("Usage: logic-board <command>");
  });
});
