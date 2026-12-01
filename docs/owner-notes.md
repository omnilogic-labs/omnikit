# Owner notes

The owner's exact words behind the rules in this repo that rest on them. A rule made from something the owner said
ends with a pointer to its entry here. Entries are quoted whole and never edited. Later words on the same subject are
added under the same heading, and the old words stay. Only words the owner means to hold beyond one task belong
here; what the owner says about a task stays on that task's ticket. How to tell the two apart, and how to record
each: `src/skills/coordinator/references/owner-notes.md`.

## 2026-12-01 scope-what-the-owner-says

Said in chat on 2026-12-01, in two messages. No ledger entry: the session had no run.

> can we talk about "rulings"? is this discussed somewhere in omnikit? i am getting annoyed at how you take what i say and generalize it to rules that are applied forever, and wonder if we are encouraging that behavior somewhere

> whenever i weigh in on something it's important to distinguish whether that is relevant to a partcular task, in which case it should go as a comment on a ticket, imo, or whether it is something that is universally true and should be generalized, it's ok to then document a generalized rule, but somewhere we shouold retain the exact quote of what i said, can you have fable integrate and review these concepts for this repo and omnikit generally?

Rules that rest on it:

- `src/skills/coordinator/references/owner-notes.md`, and the coordinator skill's core rule 10 that points to it.
- The owner-note lines in `src/skills/questionnaire/SKILL.md`, `src/agents/planner.md` and `src/agents/builder.md`.
- `scripts/ledger owner` (once `ruling`), which records a note on its task unless it is marked `--standing`.
- The owner-words line under Conventions in `AGENTS.md`.

## 2026-12-01 asking-the-owner

Said in chat on 2026-12-01, in two messages, in a session in another repo, after an agent handed the owner a
questionnaire of decisions. No ledger entry: the session had no run. The first message offers the idea; the second
makes it standing for the toolkit.

> none of those questions really matter, i don't see what will happen if i fail to answer them, maybe that's a better way to frame things that you ask me for, what happens if i don't respond to you?

> yeah i think that advice is generic enough to go into omnikit, not this repo, the thing about questions, have all three models think about that

Rules that rest on it:

- `src/skills/questionnaire/references/asking-the-owner.md`, the canonical rule, and the questionnaire skill's
  `no_reply` field, its "When to use it" and "When the answers come back" lines.
- The lines that point to it: the coordinator skill's core rule 8 and Stopping, and its `references/owner-notes.md`
  and `references/hosts.md`; the omsg skill's Rules; `src/skills/primer/references/interview.md`;
  `src/agents/planner.md` and `src/agents/builder.md`; the request sentence in `src/skills/plain-writing/SKILL.md`.

Added by the agents who wrote the rule, not said by the owner, so the owner can strike any of them:

- An ask whose no-reply outcome costs nothing is not sent; the agent takes the default and notes it.
- Silence never approves a step that deletes, spends, publishes, pushes, deploys or sends: its no-reply outcome is
  always "not done", with no "unless you object" and no timer.
- When unsure between "do not ask", "go ahead and tell" and "wait", take the later one.
- The stated cost must be true: no inflated stakes and no invented deadlines.
- A default taken on silence is the agent's choice, never an owner note, an approval or a precedent.
- A late answer is a change, applied if cheap; otherwise the agent says what it now costs.
- A question prompt that holds the turn is only for an ask that waits when nothing else can run.
- A judged look the owner has not yet seen is reported as not yet judged by the owner, never as approved.
- A blocking questionnaire question must name what waits (`no_reply`); an unanswered one that does not block takes
  its `idk` default.
