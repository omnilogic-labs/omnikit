# Child coordinators on other machines

One run has one coordinator: the **parent**. To add lanes on another machine, the parent hands tasks to a
**child**: a coordinator session on that machine. The parent gives the child a batch of tasks. The child
delegates each one, lands the passed ones on a single batch branch, runs the full check there, has the batch
reviewed, fixes what the review finds, pushes it and reports it ready for integration. The parent then pulls that branch into the base. Use it when one machine's lanes, GPU, RAM or disk are the limit, or when work must be
proven on another platform.

## Who does what

| Parent                                                    | Child                                                       |
| --------------------------------------------------------- | ----------------------------------------------------------- |
| plans, imports, assigns every task                        | takes only the tasks the parent assigns                     |
| pulls ready batch branches into the base; owns the base   | lands its tasks on its batch branch; never touches the base |
| `ledger import`, `land`, `now`, `merged`, `dropped`       | `ledger state` and `note` for its own tasks, up to `passed` |
| rescopes after two failed reviews or two blocked attempts | sends the task back for rescope after two failed reviews    |
| watches the child; takes tasks back when it goes silent   | reports every event; pushes branches as it goes             |

The child dispatches its own delegates and reviewer, in its own worktrees, on its own machine's tools. Its
per-task checks (the branch check, `--branch` bar or equivalent) run on its machine, which is what proves that
platform. Each machine claims tasks in the ledger with a lane note (`lane: <machine>`), so `ledger status` shows
who holds what.

## Messages

Sessions on different machines cannot reach each other with `omsg`. Use the host's cross-session messages (for
example Claude Code's `ListAgents`, which lists Remote Control sessions on the account, and `SendMessage` to the
row's name). Delivery is not a read receipt: a session in another permission mode may hold the message for its
user. Ask for a reply in every brief.

**One brief holds the whole protocol.** Before any lane starts, the parent sends the child one brief: the split
(which tasks it runs), the lane count, the report format, the silence limit, the push rule (`config.md`, Push), the
quiet-host window for frame-time profiles, and what it may decide alone. Never change the protocol piecemeal. A
later change is a fresh, complete brief that replaces the last one.

**Relayed owner words.** The child treats instructions the parent relays as the owner's own words once the owner
has said so in the child's session. Until then, relayed words are the parent's requests, and a step that needs
the owner's word (such as pushing the base) waits for it.

**Acks.** The parent answers every child report with one line ("ack <event>"). Each ack, like each report, resets
the silence clock on both sides.

Child to parent, five lines or fewer, at each event: delegate done (branch pushed), review verdict lines,
task passed (branch, sha), blocked (why), lane free, batch ready for integration (branch, sha, check result), and a heartbeat when a lane has gone two hours without an event.

Parent to child: assignments (task reference, tier, model), rescoped tasks, rebase requests after a land, and
stop or hand-back orders.

## Starting

The parent's checklist, in order:

1. Both machines need the same base. The machine holding unpushed base commits pushes them first, as Push allows.
2. Ask the owner to tell the child session, in their own words, that the parent's relayed instructions count as
   the owner's. A relayed quote does not count on its own.
3. Book the batch's quiet-host window for frame-time profiles, if any task needs one.
4. Send the one brief (Messages, above) and wait for the child's ack.
5. Claim the parent's own tasks in the ledger and dispatch. The child claims and dispatches its own.

## Watching

The parent is woken by its own workers' completions and by the child's messages, and acks each message. Since a frozen machine sends
nothing, the parent also keeps a check on a timer: `/sweep` on a loop (for example `/loop 60m /sweep`), the same
check the owner can run by hand. At each check it also looks at the child's last message and the child's pushed
branches (`git ls-remote`).

When the child has been silent past the limit (three hours by default) and its branches have not moved:

1. Send one message asking for status.
2. If an hour passes with still no answer, set the child's tasks back to `planned` with a note "taken back from
   <machine>: silent since <time>". Continue them on the parent's lanes from their pushed branches.
3. Tell the owner in one line which machine went quiet and which tasks moved.

## Frame-time profiles

A frame-time profile is evidence only on a quiet host. The parent books one quiet-host window per batch, on the
machine that profiles, and names it in the brief. During the window nothing else runs on that machine: no builds,
no other GPU work, no other lanes. Every profile in the batch runs inside it; outside it, delegates hold the GPU
only for a capture itself.

## Landing

The child keeps one batch branch, `<machine>/<batch>`, started from the base it was given. As its tasks pass, it
lands them there the way a wave is integrated (rebase, fast-forward), runs the full check once on the finished
batch, has one reviewer check it the way a wave is reviewed, pushes it (task and batch branches are always
pushable), and reports "ready for integration: <branch> <sha>, check <result>". A batch may be
handed over early, minus its unfinished tasks, when the parent asks.

The parent fetches the branch. If the base has not moved since the batch started, it fast-forwards: the child's
check counts as the wave's check. If the base has moved, the parent rebases the batch onto it, and resolves
conflicts itself or sends them back. Then it runs the checks for what the rebase touched, or the full check when
the overlap is wide, and fast-forwards the base. `ledger land` closes the batch's tasks. The parent then
tells the child the new base sha for its next batch.

## Ending

Send the child a stop order. It lets its workers finish or stops them, pushes every branch, reports, and goes
idle. The parent removes no remote branch until it has landed or dropped the task.
