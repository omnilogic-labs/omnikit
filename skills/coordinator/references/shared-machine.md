# Workers on one shared machine

- **Hold long waits on the outside world yourself** (a deploy settling, an instance sleeping, anything over about
  15 minutes): a short worker starts it and records the time, you wait with a background timer, and a fresh short
  worker measures the result. When an external wait passes 20 minutes, check and report the current step, its
  elapsed time and its latest output. For required hosted CI, inspect the run itself. Continue checking while
  the wave waits. A local test or check runs in the foreground.
- **Watch for stalls with `/sweep`,** on a timer (for example `/loop 60m /sweep`) or by hand. It lists worker jobs
  that finished since the last sweep, those still running, and stale ones (output unchanged for 20 minutes or
  more), the ledger's head and disk line, and lanes left clean and idle over a day, and hands that to you as a
  prompt (`/sweep quiet` only shows it).
- **Check the disk at setup and at each wave** (`sessions.md`, At setup).
