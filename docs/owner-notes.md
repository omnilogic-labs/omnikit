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

- `src/skills/coordinator/references/owner-notes.md`, and the coordinator skill's core rule 8 that points to it.
- The owner-note lines in `src/skills/questionnaire/SKILL.md`, `src/agents/planner.md` and `src/agents/delegate.md`.
- `scripts/ledger owner`, which records a note on its task unless it is marked `--standing`.
- The owner-words line under Conventions in `AGENTS.md`.

## 2026-12-01 asking-the-owner

Said in chat on 2026-12-01, in two messages, in a session in another repo, after an agent handed the owner a
questionnaire of decisions. No ledger entry: the session had no run. The first message offers the idea; the second
makes it standing for the toolkit.

> none of those questions really matter, i don't see what will happen if i fail to answer them, maybe that's a better way to frame things that you ask me for, what happens if i don't respond to you?

> yeah i think that advice is generic enough to go into omnikit, not this repo, the thing about questions, have all three models think about that

Rules that rest on it:

- `src/skills/questionnaire/references/asking-the-owner.md`, the canonical rule, and the questionnaire skill's
  `no_reply` field and its "When to use it" line.
- The lines that point to it: the coordinator skill's core rule 7 and Stopping, and its `references/owner-notes.md`
  and `references/hosts.md`; the omsg skill's Rules; `src/skills/primer/references/interview.md`;
  `src/agents/planner.md` and `src/agents/delegate.md`; the request sentence in `src/skills/plain-writing/SKILL.md`.

Added by the agents who wrote the rule, not said by the owner, so the owner can strike any of them:

1. The default is not to ask: take the most reversible default, keep going, and report it, with the cost of
   changing it later when that cost is real.
2. Only a missing credential or account makes work wait for an answer; nothing else holds the turn or the run.
3. A step nobody authorized (in the task, the push policy or the config) is skipped and reported, not asked about.
4. A questionnaire question is `blocking` only in that missing-credential case; an unanswered question takes its
   `no_reply`, else its `idk` default.

## 2026-12-06 questionnaire-context-and-visuals

Said in chat on 2026-12-06, in a session in another repo, after an agent handed the owner a questionnaire, and
relayed by that session's coordinator. No ledger entry: the request was a toolkit change. The owner asked that
the toolkit always do this.

> please make sure the questionaire explains things, like, gives context to what question you are asking me, at least 1-3 sentences of background and context for each question, also update omnikit so that it always does this with questionaires, and for visual questionaires, it should have some of the nice formats and stuff you have been using, i like those, let's keep doing more stuff like that when you are asking me, remember that omnikit is repo agnostic

Rules that rest on it:

- The questionnaire skill's required `background` (refused when empty, warned past 3 sentences in
  `lib/build.mjs`), its "Every question explains itself" line in `SKILL.md`, and `references/spec.md`.
- The questionnaire page's visual formats: the full-window image viewer with Fit and Actual size, and the
  `compare` view with its grid, paging, one-at-a-time view, ratings and notes (`lib/app.js`, `lib/page.html`).

## 2026-12-08 model-lineup

Said in chat on 2026-12-08.

> can you look up in omnikit, or really anywhere, that it might be encouraging builders to use fable? really that should be project per project, not in the kit, by default we should be using neon on medium for light work and neon on xhigh for heavy work (fast vs deep) and gpt 6.2 sol for fast, 6.2 astra for heavy, opus 5.5 medium for heavy work, sonnet 5.5 medium for light work, and fable should actually not be in the lineup unless mentioned in the repo docs specific to their coordinator implementation

Rules that rest on it:

- The kit-defaults rule in `src/skills/coordinator/references/models.md`: a repo names other models in its own
  `.agents/coordinator.md`, and the coordinator follows that file over the table.
- The `Models` setting in `src/skills/coordinator/references/config.md`.
- The tier, effort and CLI table in `scripts/build/hosts.ts`.

## 2026-12-11 briefs-point-at-the-docs

Said in chat on 2026-12-11, relayed by a coordinator session, after coordinators kept adding their own technique and
tool lines to delegate briefs, which overrode the repository's docs.

> Why aren't you just directing the agents at the repository documentation?

Rules that rest on it:

- `scripts/ledger brief`, which builds a delegate's whole prompt from fixed text, the ledger and the repo's config.
- The Delegate, Integrate and Fix steps of the coordinator skill's loop, and the opening of
  `src/skills/coordinator/references/hosts.md`: dispatch with the brief and add only the owner's words.

## 2026-12-12 codex-deep-model

Said in chat on 2026-12-12.

> fyi the codex model is now gpt 6.3 astra

Rules that rest on it:

- The Codex deep tier, CLI and review model in `scripts/build/hosts.ts` is `gpt-6.3-astra` (it replaces
  `gpt-6.2-astra` from the 2026-12-08 model-lineup note; `gpt-6.2-sol` stays the fast model).
