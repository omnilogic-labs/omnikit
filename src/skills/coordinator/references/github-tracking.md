# Lightweight GitHub Issues and Project board tracking

Use `logic-board` (or the raw `gh` fallback below) against GitHub Issues and a GitHub Project v2 board instead of retired `scripts/ledger` tooling or local repo task files (such as `.agents/HANDOFF.md`).

## Why GitHub over local task files

Active queues, branch pointers, priorities, and parked items change frequently across parallel lanes and hosts. Keeping them in GitHub Issues and a Project v2 board avoids merge churn in git and prevents branch-local state from drifting out of sync.

## Auth requirement

Project board commands require the `project` token scope. Check scopes with:

```bash
gh auth status
```

If `project` is missing, stop and ask the owner to run:

```bash
gh auth refresh -s project
```

Issues and milestones work without the `project` scope; only Project v2 board commands require it.

## Preferred CLI: `logic-board`

`logic-board` reads `Issue tracker` and `Project board` automatically from `.agents/coordinator.md` (falling back to the git `origin` remote and issues-only mode when no Project board is configured). It prints compact, grouped output without dumping issue bodies, handles UTF-8 BOMs and shell quoting safely on Windows, macOS, and Linux, and supports prefix matching for single-select fields (such as `P0` for `P0 (Land First)`).

```bash
# Compact grouped board view (excludes Done by default)
logic-board list
logic-board list --active
logic-board list --status "Ready to Land" --priority P0
logic-board list --priority P1 --route Astra
logic-board list --counts

# Read full details for specific issues
logic-board view 403 404
logic-board view 403 --comments

# Inspect board fields and single-select options
logic-board fields

# Update one or more issues in one call (auto-adds to board if missing)
logic-board set 403 404 --status "In Progress"
logic-board set 405 --status "Ready to Land" --priority P0 --route Neon
logic-board set 407 --add-label "status:parked" --status Parked
logic-board set 403 --status "In Review" --dry-run

# Create an issue, add it to the board, and set initial fields
logic-board create --title "<title>" --body "<short body>" --label "priority:p1,kind:feature" --status Todo --priority P1

# Comment on an issue (or pipe multiline text with --body-stdin)
logic-board comment 403 --body "<note or evidence paths>"

# Close one or more issues and move board Status to Done
logic-board close 403 404 --reason completed --comment "Landed in <sha>."
logic-board close 409 --reason "not planned" --comment "Superseded by #410 (<sha>)."
```

<!-- @if windows -->

`logic-board` has a `logic-board.cmd` shim in `~/.local/bin`, so it works directly from PowerShell and cmd as well as Git Bash.

<!-- @endif -->

## Raw `gh` fallback

If `logic-board` is not installed, use plain tabular `gh` commands instead of raw `--format json` dumps (`gh project item-list --format json` embeds every issue's full body and quickly overflows tool output):

```bash
# Compact tabular reads (raise --limit when there are more than 30 items)
gh issue list --state open --limit 100
gh project item-list <number> --owner <owner> --limit 100 --field Status --field Priority --field Route
gh issue view <N>

# Writes by field name and URL (no GraphQL node-ID lookups required)
gh issue create --title "<title>" --body "<body>" --label "priority:p1,kind:feature"
gh issue comment <N> --body "<note or evidence paths>"
gh issue close <N> --reason completed --comment "Landed in <sha>."
gh project item-add <number> --owner <owner> --url <issue-url>
gh project item-edit <number> --owner <owner> --url <issue-url> --field "Status" --value "In Progress"
```

Pass `--repo <owner>/<repo>` to `gh issue` commands when running outside the target checkout or when `Issue tracker` in `.agents/coordinator.md` points to another repository.

## Board columns and fields

Use these `Status` single-select columns on the Project v2 board (adapt to an existing board's columns when already configured):

- `Ready to Land`: verified, pushed task branches waiting for integration onto the base branch.
- `Todo`: scoped work ready to dispatch.
- `In Progress`: actively assigned to a running lane.
- `In Review`: waves or changes currently under audit.
- `Parked`: blocked items or visual work capped after failed rounds, kept with evidence paths.
- `Backlog`: unscheduled future ideas or lower-priority slices.
- `Done`: landed work whose issue is closed.

Optional single-select fields:

- `Priority`: `P0`, `P1`, `P2`, `P3`.
- `Route` (or owner role): tracks who or which lane type owns the item.

## Clean label hygiene

Keep labels small and orthogonal:

- `priority:p0`, `priority:p1`, `priority:p2`, `priority:p3`
- `area:<domain>`
- `kind:<type>` (for example `kind:bug`, `kind:feature`, `kind:docs`)
- `status:parked`
- `owner` (items awaiting owner action)

Avoid per-wave or per-state label sprawl (`wave:*`, `state:*`, `tier:*`, `round:*`). Use Project board columns for status and milestones for wave or release grouping.

## Lifecycle updates

- **Setup:** Run `logic-board list` alongside `git log`, open branches, and worktree status before dispatching new work. Use `logic-board view <N...>` only for the specific issues you plan to act on.
- **New slice:** Run `logic-board create --title ... --status Todo` (or `Backlog`).
- **Dispatch:** Move dispatched issues with `logic-board set <N...> --status "In Progress"` and reference `#N` in the worker brief's `Ownership:` field.
- **Ready branches and review:** Move verified, pushed task branches awaiting integration to `Ready to Land`. Move waves currently under audit to `In Review`.
- **Landing:** Close landed issues with `logic-board close <N...> --reason completed --comment "Landed in <sha>."` (also moves board `Status` to `Done`).
- **Coalescing and superseded work:** Close duplicate or superseded issues with `logic-board close <N> --reason "not planned" --comment "Superseded by #<M> (<sha>)."`. Never delete issue history.
- **Parking and owner notes:** Move blocked or round-capped visual items with `logic-board set <N> --status Parked --add-label status:parked` and record evidence or archive paths with `logic-board comment <N> --body ...`. Record task-scoped owner feedback as a comment on that issue; never promote one-off task feedback into standing repo rules.
