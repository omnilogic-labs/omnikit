# Owner notes

The owner's exact words behind the rules in this repo that rest on them. A rule made from something the owner said
ends with a pointer to its entry here. Entries are quoted whole and never edited. Later words on the same subject are
added under the same heading, and the old words stay. Only words the owner means to hold beyond one task belong
here; what the owner says about a task stays on that task's ticket.

## 2026-12-01 scope-what-the-owner-says

Said in chat on 2026-12-01, in two messages. No ledger entry: the session had no run.

> can we talk about "rulings"? is this discussed somewhere in omnikit? i am getting annoyed at how you take what i say and generalize it to rules that are applied forever, and wonder if we are encouraging that behavior somewhere

> whenever i weigh in on something it's important to distinguish whether that is relevant to a partcular task, in which case it should go as a comment on a ticket, imo, or whether it is something that is universally true and should be generalized, it's ok to then document a generalized rule, but somewhere we shouold retain the exact quote of what i said, can you have fable integrate and review these concepts for this repo and omnikit generally?

Rules that rest on it:

- The Boundaries and defaults rule ("Proposals vs decisions") in `src/skills/coordinator/SKILL.md`.
- Task-scoping lines in `src/agents/planner.md`, `src/agents/implementer.md`, and `src/skills/questionnaire/SKILL.md`.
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
- The lines that point to it: `src/skills/coordinator/SKILL.md`, `src/skills/primer/references/interview.md`, and the
  request sentence in `src/skills/plain-writing/SKILL.md`.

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

- Per-repo model overrides (`Claude planner`, `Claude executor`, etc.) in `src/skills/coordinator/references/config.md`
  and `plugins/logic-fm/lib/delegate.ts` (overriding `hosts.ts` defaults; `fable` stays opt-in per repo).
- The tier, effort and CLI table in `scripts/build/hosts.ts`.

## 2026-12-11 briefs-point-at-the-docs

Said in chat on 2026-12-11, relayed by a coordinator session, after coordinators kept adding their own technique and
tool lines to delegate briefs, which overrode the repository's docs.

> Why aren't you just directing the agents at the repository documentation?

Rules that rest on it:

- Short 4-field briefs in `src/skills/coordinator/SKILL.md` (`Source:` points workers at the 1 or 2 relevant repo docs
  instead of pasting boilerplate or overriding repo docs) and `src/skills/coordinator/references/delegation.md`.

## 2026-12-12 codex-deep-model

Said in chat on 2026-12-12.

> fyi the codex model is now gpt 6.3 astra

Rules that rest on it:

- The Codex deep tier, CLI and review model in `scripts/build/hosts.ts` is `gpt-6.3-astra` (it replaces
  `gpt-6.2-astra` from the 2026-12-08 model-lineup note; `gpt-6.2-sol` stays the fast model).

## 2026-12-14 slim-omnikit-and-drop-omsg

Said in chat on 2026-12-14.

> ok given what we did here, would you be able to restructure omnikit to be more slimmed down and suit the patterns we have here, make them more portable to other projects without being overly prescriptive or steering etc? can we take our learnings here and update omnikit, basically, strip out the things we don't need?

> let's just drop omsg for now, or disable it and slate it for a redesign, i do like the idea of agents from different platforms being able to message one another, but it's not ready for primetime

Rules that rest on it:

- Removal of `omsg`, `scripts/ledger`, and Claude hooks (`hooks/`, `external_worker`, `external-runner`, watch/sweep/guard layers), documented in `docs/redesign-messaging.md`.
- Portable `logic-delegate` CLI (`plugins/logic-fm/bin/logic-delegate`, `plugins/logic-fm/lib/delegate.ts`), slimmed `coordinator` skill (`src/skills/coordinator/`), `implementer` agent (`src/agents/implementer.md`), and high-effort defaults in `scripts/build/hosts.ts`.

## 2026-12-20 github-issue-tracking

Said in chat on 2026-12-20.

> i would like to move issue tracking to github, i believe that the /coordinator skill already explains how to do this? this repository, for whatever reason, tracks them in the repostory, remove any documentatiion to that effect and let the underlying skill be referenced if possible

Rules that rest on it:

- Approved adding lightweight `gh` issue and Project v2 board tracking to OmniKit's `/coordinator` skill.
- Affected files: `src/skills/coordinator/SKILL.md`, `src/skills/coordinator/references/github-tracking.md`, `src/skills/coordinator/references/config.md`, and `src/skills/coordinator/references/migration.md`.
