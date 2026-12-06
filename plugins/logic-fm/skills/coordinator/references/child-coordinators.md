# Child coordinators on other machines

One run has one coordinator: the **parent**. To add lanes on another machine, the parent hands batches of tasks to
a **child**: a coordinator session on that machine. Use it when one machine's lanes, RAM, disk or other resources
are the limit, or when work must be proven on another platform.

## Who does what

| Parent                                                         | Child                                                       |
| -------------------------------------------------------------- | ----------------------------------------------------------- |
| plans, imports, assigns every task                             | takes only the tasks the parent assigns                     |
| integrates each passed task into the wave; owns the base       | integrates each passed task into its batch branch           |
| `ledger import`, `land`, `now`, `merged`, `dropped`            | `ledger state` and `note` for its own tasks, up to `passed` |
| rescopes after two failed fix attempts or two blocked attempts | sends the task back for rescope at the same trigger         |
| watches the child; takes tasks back when it goes silent        | reports every event; pushes branches as it goes             |
| keeps one ready task queued per child lane, base in place      | starts the queued task as soon as a lane frees              |

The child's task checks run on its own machine. Each machine claims tasks in the ledger with a lane note
(`lane: <machine>`), so `ledger status` shows who holds what.

## Messages

Sessions on different machines cannot reach each other with `omsg`. Use the host's cross-session messages (for
example Claude Code's `ListAgents`, which lists Remote Control sessions on the account, and `SendMessage` to the
row's name). Delivery is not a read receipt: a session in another permission mode may hold the message for its
user. Ask for a reply in every brief.

**One brief holds the whole protocol.** Before any lane starts, the parent sends the child its tasks, lane count,
report format, silence limit, push rule (`config.md`, Push) and what it may decide alone. A later change is a
fresh, complete brief. Paste the ledger's current known issues into every brief and every message between parent
and child. The child reports new issues so the parent can update the list.

**Relayed owner words.** The child treats instructions the parent relays as the owner's own words once the owner
has said so in the child's session. Until then, relayed words are the parent's requests, and a step that needs
the owner's word (such as pushing the base) waits for it.

Child to parent, five lines or fewer plus the known issues, at each event: delegate done (branch pushed),
review verdict lines, task passed (branch, sha), blocked (why), lane free, batch ready for integration (branch,
sha, check result), and a heartbeat when a lane has gone two hours without an event.

## Starting

The parent's checklist, in order:

1. Both machines need the same base. The machine holding unpushed base commits pushes them first, as Push allows.
2. Ask the owner to tell the child session, in their own words, that the parent's relayed instructions count as
   the owner's.
3. Send the one brief (Messages, above) and wait for the child's ack.

## Watching

A frozen machine sends nothing, so the parent keeps a check on a timer: `/sweep` on a loop (for example
`/loop 60m /sweep`). At each check it also looks at the child's last message and the child's pushed branches
(`git ls-remote`).

When the child has been silent past the limit (three hours by default) and its branches have not moved:

1. Send one message asking for status.
2. If an hour passes with still no answer, set the child's tasks back to `planned` with a note "taken back from
   <machine>: silent since <time>". The state change prints each task's pushed branch; continue each one on the
   parent's lanes from that branch (SKILL.md, Stopping).

## Landing

Start the batch branch, `<machine>/<batch>`, from the base the parent gives you. The child's integration delegate
lands each passed task there and runs its plays. Push the branch and send the new commit to the parent after
each pass. The parent's integration delegate brings each update into the wave and runs the affected plays
there, including shared flows.

Run the full check once per batch on its final commit, have one reviewer check the batch, and send the parent
the branch, commit and result. The parent may request an early handover of the finished tasks. When the final
wave commit matches the checked batch commit, its check counts. Otherwise the parent's integration delegate
checks the final wave. The child runs a full check on a parent integration commit only if the parent asks,
once on the final commit. The parent closes landed tasks with `ledger land` and sends the child its next base.

## Ending

On a stop order, stop work immediately. Tell workers that can receive mail to commit their work in progress, push
their branch and stop. Only the owner can name an exception. For an agy external job, run
`logic-fm-stop "<job dir or id>"` immediately on its machine (use Git Bash on Windows). agy cannot receive
mail mid-run. For other unreachable external workers, run the same command after about ten minutes. Use the
reported worktree, HEAD and changed-path count to save and push the work in progress. Report stopped jobs,
pushed commits and anything unsaved to the parent.

The parent removes no remote branch until it has landed or dropped the task.
