# What the owner says

The owner talks to you all through the work: answers, corrections, a reaction to a result, a thought said aloud.
Before you record any of it, decide how far it reaches. Most of it is about the task in front of you. It belongs on
that task, in the owner's exact words, and nowhere else.

This file exists because agents were turning single remarks into permanent rules. The owner's words, in chat on
2026-12-01, in two messages:

> can we talk about "rulings"? is this discussed somewhere in omnikit? i am getting annoyed at how you take what i say and generalize it to rules that are applied forever, and wonder if we are encouraging that behavior somewhere

> whenever i weigh in on something it's important to distinguish whether that is relevant to a partcular task, in which case it should go as a comment on a ticket, imo, or whether it is something that is universally true and should be generalized, it's ok to then document a generalized rule, but somewhere we shouold retain the exact quote of what i said, can you have fable integrate and review these concepts for this repo and omnikit generally?

A recorded remark is an **owner note**. It used to be called a ruling. That word was dropped because a ruling
sounds binding and permanent, and most of what the owner says is neither.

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

- **When you cannot tell, it is about the task.** Ask only when the narrow reading would cost the owner something,
  such as making the same correction again on every later task. One line in chat is enough: "Is that for this task,
  or always? Until you say, I am keeping it to this task." A correction that names a whole class of things without saying always ("stop writing tests that check
  copy wording") is the usual case to ask about. While the question is open, keep it in the run's Now section, so
  a new coordinator does not lose it.
- **Go by the words, not the force.** An angry correction of one mistake is about that mistake, unless the owner
  says it holds from now on.
- **One approval is one approval.** "Push it" approves pushing that one result: once it has passed and landed, you
  push the base branch that one time. It waives no check, and it does not change the Push setting or any other
  setting. A setting changes only when the owner says to change it.
- **Thinking aloud is not a decision.** "Maybe", "something like that", "any ideas?", an idea offered to see what
  you make of it: record it on its task like any other note, since the words show how settled it is. Ask the owner
  before dispatching work that depends on it. It never becomes a rule.
- **A request for work is work, not a rule.** "The importer needs to accept CSV too" is finished when the code
  does it. A fact the owner gives ("the client signs off on Friday") goes on the task it informs, or on the run
  when it informs several. If later work will still need the fact, it may be written down as a fact, with its
  date, where that work will look. Neither is a rule for agents.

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
- A worker reads only its task's body, and a reviewer checks only its criteria. Small direction ("darker") goes to
  the task's next delegate in the dispatch, in the owner's exact words. A note that adds or changes what the task
  must deliver needs a check behind it: have a planner rescope the task, or plan a new one, quoting the note.
- A task note is finished when its task is. Do not carry it into another task, the next run, a handoff, AGENTS.md
  or memory. The one exception is a rescope: post the note again on the task that replaces the dropped one.
- Silence has no words to quote. A default you took because the owner did not answer, or did not need asking, is
  a `ledger note` that says it is your choice, never `ledger owner` (the questionnaire skill's
  `references/asking-the-owner.md`).
- If the owner later says an earlier note stands, record that answer with `--standing` on the same ticket. The
  first note stays beside it, and the quote entry takes both.

`ledger status` prints an `OWNER` line, with its reach, for each note on the run and on each open task, so a new
coordinator sees them. `ledger comments <task|run> --heads` lists the older ones.

With no ledger and no ticket (a plain session), a remark about the task needs no record: act on it. A standing one
still gets its quote and its rule, as below.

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
   did not give. A rule for every repo belongs in the owner's global rules or in the toolkit, which this run cannot
   edit: write the quote entry here, write a rule here only if the words bear on work in this repo, and tell the
   owner where the wider rule should go.
4. **Tell the owner.** In your next message after recording it, say that you took the words as standing, which rule
   they become and where, so a wrong promotion is caught before it spreads.

Do not write a new rule as the owner's without its quote. Rules written before this file may say "the owner forbids
it" with no quote behind them. They hold as written: follow them, do not widen them, and ask before building new
rules on them. An exception to a rule is the owner's to grant, so ask. If an old rule looks like one remark
stretched into a rule, do not drop it quietly: tell the owner which rule and why, and let them keep, narrow or
remove it. When the owner changes a standing note, add the new words under the same entry and update the rule; keep
the old words.

## At the end of a run

`ledger status` lists the run's standing notes, and the run body links each one. Before you close the run, check
that each has its quote entry and a rule that points at it and says no more than it. Task and run notes need
nothing. On GitHub they stay on their issues as history; a file ledger is deleted with the run, and they go with
it.

A run opened before notes had a reach lists every note under "Rulings", with no reach. Treat each as about the task
it was said for, and ask the owner before making a rule from one.
