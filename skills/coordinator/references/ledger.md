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
under the run. GitHub allows at most 100 sub-issues per parent. Aim for 3 to 12 tasks per goal, and split a goal
that grows past about 15.

On GitHub a goal is an issue labelled `goal`, a sub-issue of the run, titled `<goal>: <what it delivers>`; its
tasks are its sub-issues. In file mode each goal is a `### Goal: <goal>` heading in the Tasks section, with its
own task table. Every command walks the tree (run, then goals, then tasks), so `status`, `index`, `grep`, `ref`
and `land` see every task. `land` closes a goal once its last task closes. `status` counts tasks found right under
the run, so `regroup` can move them.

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
| `state <task> <state> [--round n]`              | swaps the `state:` label; `merged` and `dropped` close the issue; `building` warns of |
|                                                 | Files shared with a task in `building` or `fixing`; `stopped` and `planned` post and  |
|                                                 | print the task branch's pushed sha and commits ahead of base                          |
| `close <task> <worktree> [--head TEXT]`         | a passed task in one call: the `Evidence` command, the saved reply (moved aside),     |
|                                                 | `passed`, the `Release` command; prints four lines; with `Evidence reuse` set, it may |
|                                                 | use an ancestor's evidence (see Closing a task)                                       |
| `brief <task> <worktree> [--role ROLE]`         | nothing; prints the whole dispatch brief (see Briefs); `--role integrate` takes       |
|                                                 | `<task,task...>` and the wave worktree                                                |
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

`<task>` is a task name, an issue number, `#n` or `owner/repo#n`. With more than one open run in the repo (two coordinators),
pass `--run <n>` on every call, or set `LEDGER_RUN`. Each coordinator touches only its own run.

## Briefs

`ledger brief <task> <worktree>` prints a delegate's whole prompt as plain text, built only from fixed text, the
ledger and `.agents/coordinator.md`. Pass it on unchanged and add only the owner's words, quoted. In order:

1. `Task:` the reference (`ledger ref`) and `Worktree:` the path; then, when the ledger recorded the task's branch
   on `stopped` or `planned`, where to resume, read again from the branch as it is now.
2. Read the issue with its comments (file mode: the task's plan section), AGENTS.md and the docs it links, and
   `.agents/coordinator.md`; build the way they say; nothing in the brief overrides them.
3. Owner notes, verbatim as the ledger stores them: the run's, the task's, and every standing note (on GitHub a
   standing note on another issue is fetched from the comment the run body links).
4. When the task has a review, the latest review's FAIL, UNVERIFIED, MISSES and UNJUDGED lines.
5. The `Known issues` line of Now and the list lines under it (Layout), or "none recorded".
6. The text under a `## Brief` heading in `.agents/coordinator.md`, when there is one (`config.md`).
7. When `.agents/coordinator.md` is not committed in the worktree, its `Task check`, `App up` and `App down` lines.
8. The expected outcome: every acceptance criterion met on the final commit; if something real stops the worker,
   report blocked with what is done and what remains.
9. The reply: ten lines or fewer, saved to the worktree's `ledger-reply.md` Git path, printed in full.

`--role integrate` takes the passed tasks as one comma-separated argument and the wave worktree. It lists each task's
reference, branch and tip, leaves out the resume point and review lines, uses the `## Integrate brief` heading
(falling back to `## Brief`), adds `Wave check` when the config is not committed, and expects every task landed,
each task's plays run on the branch, and the Wave check passing once on the final commit.

## Closing a task

`ledger close <task> <worktree>` runs the `Evidence` command for the worktree's final commit. A commit that only adds
check definitions or evidence (screenshots, logs) has no run of its own when the repo lets it reuse its parent's.
With `Evidence reuse: <glob list>` set, when the final commit's evidence fails, `close` walks back along first
parents to each ancestor whose changes up to the final commit all match those globs, and runs `Evidence` with that
ancestor as `{sha}`. It stops at the first change outside the globs (or 50 commits). The `evidence:` line names the
commit it used: `run 7 PASS on <sha> (reused from <short>; later commits to <short> change only checks/**)`. With no
setting, only the final commit counts.

## States

`planned`, `building`, `verifying`, `fixing` (with `--round n`), `passed`, `stopped`, `blocked`, `merged`,
`dropped`. `building`: a delegate has it. `stopped`: its worker ended before it passed; its work is on its
branch. `passed`: passing evidence covers the task and it can enter wave integration.
Initial checks run on the task's final commit. Fix rounds cite new runs for affected checks and plays and prior
runs for untouched criteria. A fix that only adds evidence files may use its parent commit's full check when
the repo allows it.
`verifying`: its wave is under review on the integration branch. `fixing`:
back with its delegate after a failed review. On
GitHub they are labels (`state:building`, `round:2`) and `merged`/`dropped` are the issue closed as completed or
not planned. Other labels: `run`, `task`, `tier:deep`/`tier:fast`/`tier:express`, and `wave:<name>` from the plan.

## Quiet by default

Comments are only for results: delegate reports, review verdicts, wave results, owner notes, blocked reasons. The
helper escapes every `@name` it posts; never mention people in the ledger by other means.

## Layout

The run epic body has four marked sections the helper edits in place: the goal, **Now** (what is in flight and
what comes next; it replaces handoff notes), **Plan** (the plan's text outside its task sections: goal, waves,
risks), and **Standing owner notes** (one line per standing note, linking its comment; notes about one task or
the run are not listed, they stay on their ticket).

Start **Now** with a short `Known issues` line for base bugs, flaky tests and environment quirks. Carry it
forward on each `ledger now` update so `ledger status` shows it on resume.

A goal issue's body is the plan's text under its `## Goal:` heading. A task issue's title is `<name>: <goal>` and its body is the planner's task section, verbatim. Comment headings:

- `**Delegate (<tier>), <branch>, <commit>**` then the delegate's reply.
- `**Review round n: PASS**` (or FAIL) then the reviewer's lines for that task. `status` lists every line in a
  review that says CLOSE.
- `**Owner note**, <date>, <how it arrived>, <reach>` then the words as a quote block. The reach is
  `this task only`, `this run only` or `standing`.
- On the run: `**Wave <w> review round n: PASS**` (or FAIL) with the reviewer's whole reply, and
  `**Wave <w> landed:** <sha>`, the tasks, and the check result.

## Status

`ledger status` prints about 30 lines:

```text
Run #12: Add a --json flag to every command
Now:
  Wave 2 building; json-core landed in 4f1c2aa.
Wave now: 2
building: json-cmds #15 (deep)
ready: json-tests #17 (fast)
merged: 3, dropped: 1, open: 5
goal json-flag #13: open 4, merged 3, dropped 1
CLOSE json-core #14 (fast): look CLOSE: table spacing tighter than the reference
OWNER json-docs #16 (fast, round 2), 2026-11-03, in chat, this task only: keep the old flag names in the examples
Standing owner notes: 1 (in the run body)
Disk: 64% used, 180G free on /
```

The last line is the disk use of the repo's filesystem (`sessions.md`, At setup). Each task shows its delegate
tier and fix round; `express` is a fast-tier delegate whose task the wave reviewer skips. `ready` tasks have every
"blocked by" task closed; `waiting` ones do not. Read this, not the issues.

An `OWNER` line is an owner note with its reach: one line for each note among the run's last ten comments and each
open task's last four, cut at 160 characters. Notes on finished tasks are not shown.

## Reading cheaply

Read in this order and stop as soon as you know enough:

1. `ledger status`: the resume view, about 30 lines.
2. `ledger index`: one cached line per open task (gist, then what it waits on). A fast-tier reader keeps it
   current; you never read the tasks yourself to build it.
3. `ledger show <task> --brief`: the task's Goal, Tier, Wave and Depends lines and its last result.
4. `ledger comments <task> --heads`, then `ledger show <task>` (trimmed), and `--full` only for a quote.
5. `ledger grep <text>` to find which task mentions something, instead of opening several.

Never run `gh issue view` on a thread or `gh api` without `--jq`. Raw `gh` is fine for things the helper does not cover; give it `--json <fields>` and `--jq`.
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

A task is summarised again only after it changes. The cache is `.agents/ledger-index.tsv`, kept out of git. Use the index for a run of more than about ten open
tasks; below that, `status` and `show --brief` are cheaper than a dispatch.

## Writing cheaply

- Post a saved reply with `ledger note <task> --from <path> --head ...`, giving a reply file or a worktree
  directory. With no saved reply, pass the note on stdin. A posted reply gets a `.posted` suffix; a failed write
  leaves it to retry.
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

The plan format is in `roles/planner.md`. Tasks before any goal heading go to a goal named after the plan file.
`import` refuses a plan that would put more than 100 tasks under one goal, and a field line missing its bold
markers fails the import and names the line. `init` reuses an open run with the same title, and saves the run's number in `.agents/ledger-run` (kept out of git): GitHub's label-filtered issue list can miss a run opened seconds earlier, so later commands read that number before searching. A plan file can be deleted once imported on GitHub; in file mode it is the task text, so keep it until the
run finishes.
