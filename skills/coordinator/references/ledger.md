# The ledger

The ledger is the coordinator's record of where the work stands, so a fresh context can resume from it. Only the
coordinator writes it, and only through `scripts/ledger` (in the skill's `scripts/` folder; run it from Git Bash on Windows). Workers
never write to it.

It has two backends, picked by the `Ledger` setting in `.agents/coordinator.md` (see `config.md`):

- `github` (the default when `gh` is signed in and the origin is on GitHub): a run epic issue, goal issues under
  it, and task issues under their goal, in the `Ledger repo` (default: the origin's repo).
- `file`: `.agents/ledger.md` in the main checkout, kept out of git through `.git/info/exclude`. Nothing about
  the ledger is ever committed in either mode.

## The hierarchy

The ledger is a tree: the run holds goals (or milestones), and each goal holds its tasks. Never put tasks right
under the run. A goal of about 3 to 12 tasks is a fan-out a person can read at a glance, where a run of a hundred
flat tasks is not; and GitHub allows at most 100 sub-issues per parent (and 8 levels of nesting), so a flat run
stops importing at its hundredth task. Split a goal that grows past about 15 tasks.

On GitHub a goal is an issue labelled `goal`, a sub-issue of the run, titled `<goal>: <what it delivers>`; its
tasks are its sub-issues. In file mode each goal is a `### Goal: <goal>` heading in the Tasks section, with its
own task table. Every command walks the tree (run, then goals, then tasks), so `status`, `index`, `grep`, `ref`
and `land` see every task. `land` closes a goal once its last task closes. A task found right under the run
(from before goals) is still listed, and `status` counts those so `regroup` can move them.

## Commands

| Command                                         | What it writes                                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------------------------- |
| `status`                                        | nothing; prints the resume view                                                       |
| `config`                                        | nothing; prints mode, repo, run, project and plan dir                                 |
| `labels`                                        | creates the label set (idempotent; `init` and `import` call it)                       |
| `init <goal>`                                   | opens the run epic                                                                    |
| `import <plan.md>`                              | one goal issue per new `## Goal:` under the run, one task issue per `## Task: <name>` |
|                                                 | under its goal, with labels and "blocked by" links; skips names that already exist    |
| `regroup <goal\|#n\|run> <task...>`             | moves existing tasks (names or numbers) under a goal, opening it under the run when   |
|                                                 | missing; `run` moves issues under the run and labels them `goal`                      |
| `state <task> <state> [--round n]`              | swaps the `state:` label (silent); `merged` and `dropped` close the issue             |
| `note <task\|run> <file\|-> [--head TEXT]`      | a comment: a delegate report, a verdict, a blocked reason                             |
| `note <task\|run> --from <path> [--head TEXT]`  | a comment from a saved reply file or worktree directory (see Writing cheaply)         |
| `owner <task\|run> <file\|-> --by WHO [--date]` | a comment quoting the owner's exact words on the task (or run) they are about         |
| `owner ... --standing`                          | the same, marked standing, and a link in the run's Standing owner notes list          |
| `land <wave> <sha> <task...> [--check TEXT]`    | adds `Landed: <sha>` to each task body, closes them, one result comment on the run    |
| `now <file\|->`                                 | replaces the run's "Now" section (silent)                                             |
| `ref <task>`                                    | nothing; prints `owner/repo#n` (file mode: `<plan path>#<task>`) for a dispatch       |
| `show <task> [--brief] [--last N] [--full]`     | nothing; the task as text: body (or `--brief`: its Goal, Tier, Wave, Depends lines)   |
|                                                 | and its last N results (default 1), each trimmed to 15 lines unless `--full`          |
| `comments <task\|run> [--since DATE] [--heads]` | nothing; the task's (or run's) results; `--heads` gives one line each                 |
| `grep <regex> [--closed]`                       | nothing; matching lines across the run's open tasks, as `#n task: line`               |
| `index [--stale \| --save <file\|->]`           | nothing on GitHub; the cached one-line gists (see Reading cheaply)                    |
| `sync`                                          | replays writes queued while GitHub was unreachable                                    |

`ruling` is the old name for `owner` and still works, with the same meaning: a note about its task unless
`--standing` is passed. How to choose the reach, and what a standing note becomes, is in `owner-notes.md`.

`<task>` is a task name, an issue number, `#n` or `owner/repo#n`. With more than one open run in the repo (two coordinators),
pass `--run <n>` on every call, or set `LEDGER_RUN`. Each coordinator touches only its own run.

## States

`planned`, `building`, `verifying`, `fixing` (with `--round n`), `passed`, `blocked`, `merged`, `dropped`.
`building`: a delegate has it. `passed`: its delegate's report names a recorded run on the final commit for every
check; it waits for the wave review. `verifying`: its wave is under review on the integration branch. `fixing`:
back with its delegate after a failed review. On
GitHub they are labels (`state:building`, `round:2`) and `merged`/`dropped` are the issue closed as completed or
not planned. Other labels: `run`, `task`, `tier:deep`/`tier:fast`/`tier:express`, and `wave:<name>` from the plan.

## Quiet by default

People who watch the repo get an email for every new issue and comment. So:

- State changes are label and body edits, which notify no one.
- Comments are only for results: delegate reports, review verdicts, wave results, owner notes, blocked reasons.
- The helper escapes every `@name` it posts (a zero-width space after the `@`), so nothing it writes mentions
  anyone. Never mention people in the ledger by other means.
- Bulk writes pause one second between creates (`LEDGER_THROTTLE` changes it), well under GitHub's limit of about
  80 created items a minute.

## Layout

The run epic body has four marked sections the helper edits in place: the goal, **Now** (what is in flight and
what comes next; it replaces handoff notes), **Plan** (the plan's text outside its task sections: goal, waves,
risks), and **Standing owner notes** (one line per standing note, linking its comment; notes about one task or
the run are not listed, they stay on their ticket).

A goal issue's body is the plan's text under its `## Goal:` heading. A task issue's title is `<name>: <goal>` and its body is the planner's task section, verbatim. Comment headings:

- `**Delegate (<tier>), <branch>, <commit>**` then the delegate's reply.
- `**Review round n: PASS**` (or FAIL) then the reviewer's lines for that task. `status` lists every line in a
  review that says CLOSE.
- `**Owner note**, <date>, <how it arrived>, <reach>` then the words as a quote block. The reach is
  `this task only`, `this run only` or `standing`.
- On the run: `**Wave <w> review round n: PASS**` (or FAIL) with the reviewer's whole reply, and
  `**Wave <w> landed:** <sha>`, the tasks, and the check result.

## Status

`ledger status` makes one GraphQL query for the run and one per goal, and prints about 30 lines:

```text
Run #12: Add a --json flag to every command
Now:
  Wave 2 building; json-core landed in 4f1c2aa.
Wave now: 2
building: json-cmds #15 (deep)
fixing: json-docs #16 (fast, round 2)
ready: json-tests #17 (fast)
waiting: json-release #18 (fast)
blocked: json-auth #19 (fast): Needs staging credentials (owner item posted)
merged: 3, dropped: 1, open: 5
goal json-flag #13: open 4, merged 3, dropped 1
goal json-docs #20: open 1, merged 0, dropped 0
CLOSE json-core #14 (fast): look CLOSE: table spacing tighter than the reference
OWNER run, 2026-11-03, in chat, this run only: fix what the reviewers find tonight, do not wait for me
OWNER json-docs #16 (fast, round 2), 2026-11-03, in chat, this task only: keep the old flag names in the examples
Standing owner notes: 1 (in the run body)
  2026-11-02, in chat: never print secrets, in any command
Disk: 64% used, 180G free on /
```

The last line is the disk use of the repo's filesystem (`sessions.md`, At setup). Each task shows its delegate
tier and fix round; `express` is a fast-tier delegate whose task the wave reviewer skips. `ready` tasks have every
"blocked by" task closed; `waiting` ones do not. Read this, not the issues.

An `OWNER` line is an owner note with its reach: one line for each note among the run's last ten comments and each
open task's last four, cut at 160 characters. A task's line is about that task alone: its words go to the task's
next worker (after asking the owner, when they only float an idea) and apply nowhere else. A run note ends when its
own words say, so read its date. Notes on finished tasks are not shown. Only the notes listed under
`Standing owner notes` hold beyond the run. A run opened before notes had a reach gets one more line counting its
old "rulings"; none of them is standing until the owner says so.

## Reading cheaply

Every token the coordinator reads stays in its context for the rest of the run, so it reads the least that
answers the question. Measured on a real 71-task run (task bodies average about 900 tokens):

- The GitHub REST API (`gh api repos/.../issues/n` plus its comments) costs about 2.3 times the text it carries:
  URLs, node ids, authors, reaction groups. `gh issue view --json` with a field list costs about 1.2 times.
- Most of the cost is task bodies, not the envelope. So the win is not reading bodies at all.

Read in this order and stop as soon as you know enough:

1. `ledger status`: the resume view, about 30 lines.
2. `ledger index`: one cached line per open task (gist, then what it waits on). A fast-tier reader keeps it
   current; you never read the tasks yourself to build it.
3. `ledger show <task> --brief`: the task's Goal, Tier, Wave and Depends lines and its last result.
4. `ledger comments <task> --heads`, then `ledger show <task>` (trimmed), and `--full` only for a quote.
5. `ledger grep <text>` to find which task mentions something, instead of opening several.

Never paste tool output into context when a summary will do, and never run `gh issue view` on a thread or `gh api`
without `--jq`. Raw `gh` is fine for things the helper does not cover; give it `--json <fields>` and `--jq`.
Note that `gh issue view <n> --comments`, piped, prints the comments only and not the body.

**The index reader.** When `ledger index` shows `(stale)` lines, dispatch one reader on the host's lightest
model (`hosts.md`, The index reader) with this brief, filled in:

```text
Run `<skill dir>/scripts/ledger index --stale > <tmp>/stale.txt` in <repo>. Each block starts
`=== #<n> <task> [<state>]`. For each block write one line, `#<n> <gist> | <open question, or what it
waits on, or ->`, at most 20 words, from the block alone. Write the lines to <tmp>/gists.txt, run
`<skill dir>/scripts/ledger index --save <tmp>/gists.txt`, and reply with its output only.
Never write to GitHub.
```

`--stale` fetches every changed task in one query and records the `updatedAt` it saw; `--save` stamps each gist
with that time. A task is summarised again only after it changes, so a resume costs nothing for quiet tasks.
The cache is `.agents/ledger-index.tsv`, kept out of git. Use the index for a run of more than about ten open
tasks; below that, `status` and `show --brief` are cheaper than a dispatch.

**Workers read their own task.** Never paste plan text into a brief: pass the reference. A worker reads its task
with `gh issue view <n> -R <owner/repo> --json title,body --jq '.title, .body'` (the body only, no comments,
no envelope), or `ledger show <task> --last 0` if it has the helper.

## Writing cheaply

- Post a saved reply with `ledger note <task> --from <path> --head ...`. Pass a reply file directly or pass a
  worktree directory. In a directory, the helper first looks for the worker's saved reply at
  `$(git rev-parse --git-path ledger-reply.md)` in that worktree's private Git directory. If the file is
  missing, it looks for `ledger-reply.md` at the checkout root.
- Once the note is posted or queued, the helper appends `.posted` to the reply's filename. A failed write
  leaves the reply available to retry. If there is no saved reply, pass the note on stdin.
- Every write confirms in one line (a comment URL, or `ledger: #n is building`). Do not read the issue back.

## The project board

`Project: <owner>/<number>` adds each task to an org-level Projects v2 board and mirrors its state into a
single-select field named `State` (options named like the states). It is optional: labels are the source of
truth, and a board update that fails (for example without the `project` scope; `gh auth refresh -s project` adds
it) is reported and skipped.

## When GitHub fails

If a write fails and GitHub is unreachable or rate limited, the helper appends the command and its text to
`.agents/ledger-queue.jsonl` (also kept out of git) and returns success. Later writes queue behind it, so order is
kept, and the next write (or `ledger sync`) replays the queue first. `status` needs GitHub; when it is down,
work from your own context until it is back. `Ledger: file` runs the whole loop with no GitHub at all.

## Plans

The planner writes the plan into the plan dir (default `.agents/plans/`, kept out of git). A `## Goal: <goal>`
heading starts a goal, with a line on what it delivers; the tasks after it belong to it. `## Goal: #<n>` adds the
tasks after it to an existing goal issue. Tasks before any goal heading go to a goal named after the plan file.
`import` refuses a plan that would put more than 100 tasks under one goal. Each task is a
`## Task: <name>` section with `**Goal:**`, `**Files:**`, `**Steps:**`, `**Tier:**`, `**Wave:**`,
`**Depends on:**` and the acceptance criteria; `import` reads the goal, tier, wave and dependencies from those
lines, with or without a leading `- `; a field line missing its bold markers fails the import and names the line. `init` reuses an open run with the same title, and saves the run's number in `.agents/ledger-run` (kept out of git): GitHub's label-filtered issue list can miss a run opened seconds earlier, so later commands read that number before searching. A plan file can be deleted once imported on GitHub; in file mode it is the task text, so keep it until the
run finishes.
