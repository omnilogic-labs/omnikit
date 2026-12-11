# What the owner says

Most of what the owner says is about the task in front of you: it belongs on that task, in the owner's exact
words, and nowhere else. A recorded remark is an **owner note**.

## Decide the reach first

Go by what the owner said, not by what could be made of it. Do the words themselves reach past this task?

- **This task** (the usual case). It answers a question about the task, reacts to its result, or names one thing:
  this page, this branch. "lgtm, push it." "Use B." "Darken it a little." Record it on that task. Act on it there
  and nowhere else.
- **This run.** It is about how this stretch of work goes: "fix what you find, I'm going to sleep." Record it on the
  run. It ends when its own words say (that night), and at the latest when the run closes.
- **Standing.** The owner states it as true beyond this work: "always", "never", "from now on" or "in every repo",
  with nothing tying it to the task. Or the owner tells you to make it a rule. Record it as standing. It binds from
  the moment it is said, and it gets written up as a rule, as below.

Then check the reading:

- **When you cannot tell, it is about the task.** Ask ("for this task, or always?") only when the narrow reading
  would make the owner repeat the correction, as with one that names a whole class of things ("stop writing tests
  that check copy wording"). Keep the open question in the run's Now section.
- **Go by the words, not the force.** An angry correction of one mistake is about that mistake, unless the owner
  says it holds from now on.
- **One approval is one approval.** "Push it" approves pushing that one result: once it has passed and landed, you
  push the base branch that one time. It waives no check, and it does not change the Push setting or any other
  setting. A setting changes only when the owner says to change it.
- **Thinking aloud is not a decision.** "Maybe", "something like that", "any ideas?", an idea offered to see what
  you make of it: record it on its task like any other note, since the words show how settled it is. Ask the owner
  before dispatching work that depends on it. It never becomes a rule.
- **A request for work is work, not a rule.** "The importer needs to accept CSV too" is finished when the code
  does it. A fact the owner gives ("the client signs off on Friday") goes on the task or run it informs, or, dated,
  where later work will look.

## Record it

Only the coordinator writes the ledger. `-` reads the words from stdin; pass them through a quoted heredoc so
nothing in them changes. Record them whole, never as a summary:

```bash
ledger owner <task> - --by "in chat" << 'EOF'
lgtm push it
EOF
ledger owner run - --by "in chat"                     # about this run
ledger owner <task|run> - --by "in chat" --standing   # standing; on `run` when it is about no one task
```

- `--by` says how the words arrived: `"in chat"`, `"relayed by <session>"`, `"questionnaire"`.
- Record on the task the words are about, not on the run because it is nearer to hand. Put the whole message on
  each task it is about; each worker takes the part that concerns it. Messages sent together about one thing are
  one note.
- Keep your reading of the words out of the quote. If you need to record how you read them, post a separate
  `ledger note` and say it is yours.
- Small direction ("darker") goes to the task's next delegate in the dispatch, in the owner's exact words. A note
  that adds or changes what the task must deliver needs a check behind it: have a planner rescope the task, or
  plan a new one, quoting the note.
- A task note is finished when its task is. Do not carry it into another task, the next run, a handoff, AGENTS.md
  or memory. The one exception is a rescope: post the note again on the task that replaces the dropped one.
- When a newer owner note overrides an earlier one, remove the earlier note completely: delete its comment, or
  edit out the overridden part when the rest still holds. Briefs carry every recorded note, so a superseded one
  left in place reaches delegates as if it were current.
- Silence has no words to quote. A default you took because the owner did not answer, or did not need asking, is
  a `ledger note` that says it is your choice, never `ledger owner` (the questionnaire skill's
  `references/asking-the-owner.md`).
- If the owner later says an earlier note stands, record that answer with `--standing` on the same ticket. The
  first note stays beside it, and the quote entry takes both.

In a plain session with no ledger, act on a task remark; a standing one still gets its quote and rule, as below.

## Standing notes and rules

Write up each standing note before the run closes. The coordinator does not edit the repo itself: a delegate commits
the files, with the next wave or as its own small task. Four conditions hold:

1. **Keep the exact quote.** Add an entry to `docs/owner-notes.md` in the repo that holds the rule (or the file its
   AGENTS.md names): a `## <date> <short-name>` heading, how the words arrived, the ledger link when there is one,
   then the words as a quote block, whole and unedited. A rule file or memory outside any repo carries the quote
   itself.
2. **Point the rule at the quote.** End the rule with `(owner note: docs/owner-notes.md#<date>-<short-name>)`. If a
   rule already says it, add the pointer to that rule; do not write a second one.
3. **Say no more than the words say.** Put the rule in the narrowest place that covers it: the feature's guide
   before AGENTS.md, AGENTS.md before a skill or a rule for every repo. Add no reach, reason or exception the owner
   did not give. A rule for every repo goes to the owner: write the quote entry here, a rule here only if the words
   bear on this repo, and tell the owner where the wider rule should go.
4. **Tell the owner.** In your next message after recording it, say that you took the words as standing, which rule
   they become and where, so a wrong promotion is caught before it spreads.

A rule with no quote behind it holds as written: follow it, do not widen it, and ask before building on it. An
exception to a rule is the owner's to grant, so ask. If an old rule looks like one remark
stretched into a rule, do not drop it quietly: tell the owner which rule and why, and let them keep, narrow or
remove it. When the owner changes a standing note, add the new words under the same entry and update the rule; keep
the old words.

## At the end of a run

Before you close the run, check that each standing note `ledger status` lists has its quote entry and a rule that
points at it and says no more than it.
