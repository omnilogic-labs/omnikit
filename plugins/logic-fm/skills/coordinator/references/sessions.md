# Coordinator sessions: resume and restart

A coordinator session runs for hours, and its context fills. This page covers starting a session cleanly and
handing over to a fresh one.

## At setup

1. **Release stale lanes.** For each worktree in `logic-wt list`, a lane is free when its tree is clean, its
   branch is pushed, and its claim (the task's lane note or last ledger write) is more than a day old. Release it:
   set the task back to `planned` with a note "released: clean, pushed, idle since <date>", and `logic-wt remove`
   the worktree. The pushed branch keeps the work; a new delegate continues from it.
2. **Check the disk** (`ledger status` prints a `Disk:` line, or `df -h`). Check it again at each wave.
3. Above 80% used, prune without asking: free lanes' worktrees and their build output (for example `target/`,
   `node_modules/`, `.venv/`), and the repo's build caches through its own prune command when it has one. Never
   prune a claimed lane, a running worker's files, or anything the repo's AGENTS.md says to keep. Tell the owner
   in one line what was freed.

## Handing over to a fresh session

At about 200k tokens of context, hand over:

1. Write the handoff: `ledger now -` with what is in flight and what comes next, plus the repo's handoff file if
   its AGENTS.md names one.
2. List the live workers (background agents, external jobs, child lanes; `/sweep quiet` lists the jobs). Wait for each to report, or have it
   commit its work on its branch and stop. Record each result in the ledger.
3. Only when no worker of yours is running, tell the owner: "Handoff written; safe to restart. Start a fresh
   session and resume the coordinator." Never say "safe to restart" while a worker is running.

The fresh session resumes from `ledger status` (SKILL.md, Setup).
