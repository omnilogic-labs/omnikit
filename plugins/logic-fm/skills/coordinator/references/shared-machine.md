# Workers on one shared machine

Read this when delegates and reviewers run on the same machine as you and each other. The role prompts carry the
worker side (long commands in the background, own log names, own processes only, no long waits). This is your side.

- **Hold long waits on the outside world yourself.** A worker blocked in a long sleep cannot be steered. Split a
  task that waits on the outside world (a deploy settling, an instance sleeping, anything over about 15 minutes):
  a short worker starts it and records the time, you wait with a background timer, and a fresh short worker
  measures the result. A test or check run is not such a wait: the worker runs it in the background and waits.
- **Watch for stalls with `/sweep`.** The periodic watch is the `/sweep` command, on a timer (for example
  `/loop 60m /sweep`) or by hand; the timer and the owner's manual check run the same code. It lists worker jobs
  that finished since the last sweep, those still running, and stale ones (output unchanged for 20 minutes or
  more), the ledger's head and disk line, and lanes left clean and idle over a day, and hands that to you as a
  prompt (`/sweep quiet` only shows it). A worker saying it is "waiting for the check" is a claim: ask a stale
  one what its log shows, or stop it and redispatch.
- **Check the disk at setup and at each wave** (the `Disk:` line of `ledger status`). Worktrees, per-lane
  databases and test containers fill it, and a full disk fails every check for reasons unrelated to the code.
  Above 80% used, prune free lanes and build caches without asking (`sessions.md`, At setup); the repo's
  AGENTS.md names anything that must never be pruned.
- **Profile once, at the end.** Delegates hold the GPU or a compile slot only for a capture or build itself.
  Performance profiles run once at the end of a run, on a quiet host, on the integrated base (`child-coordinators.md`,
  Performance profiles).
- **Before an owner-facing ask about an outside service**, read the evidence behind the worker's diagnosis and
  check it can tell the claimed cause apart from others. Say "cause unknown" when it is, and ask for the
  observation that would settle it, not for a fix.
- **Keep the owner's view small.** Relay two lines, not the report. Do not stream monitor events into your own
  context; a status-line tool or one check per wave is enough.
