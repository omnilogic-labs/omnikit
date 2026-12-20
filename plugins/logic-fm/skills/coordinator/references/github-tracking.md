# Lightweight GitHub Issues and Project board tracking

Use plain `gh` CLI commands against GitHub Issues and a GitHub Project v2 board instead of retired `scripts/ledger` tooling or local repo task files (such as `.agents/HANDOFF.md`).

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

## Cheap read commands

Fetch open issues and board state with small JSON projections:

```bash
gh issue list --state open --limit 100 --json number,title,labels,milestone
gh project item-list <number> --owner <owner> --format json
```

Pass `--repo <owner>/<repo>` when running outside the target checkout or when `Issue tracker` in `.agents/coordinator.md` points to another repository.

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

- **Setup:** Inspect the Project board (if configured) and open issues alongside `git log`, open branches, and worktree status before dispatching new work.
- **Dispatch:** Move the issue's board `Status` to `In Progress` and reference `#N` in the worker brief's `Ownership:` field.
- **Ready branches and review:** Move verified, pushed task branches awaiting integration to `Ready to Land`. Move waves currently under audit to `In Review`.
- **Landing:** Close landed issues with the landing commit SHA and set board `Status` to `Done`:
  ```bash
  gh issue close <N> --reason completed --comment "Landed in <sha>."
  ```
- **Coalescing and superseded work:** Close duplicate or superseded issues with `--reason "not planned"`, citing the successor `#M` or commit SHA. Never delete issue history.
  ```bash
  gh issue close <N> --reason "not planned" --comment "Superseded by #<M> (<sha>)."
  ```
- **Parking and owner notes:** Move blocked or round-capped visual items to `Parked` (optionally add `status:parked`) with evidence or archive paths in a comment. Record task-scoped owner feedback as a comment on that issue; never promote one-off task feedback into standing repo rules.
