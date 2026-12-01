# Asking the owner

This holds for every ask of the owner: a questionnaire, a question in chat, an omsg, a host's question prompt, an
owner item in a worker's reply. Before you ask, answer it yourself:

**If the owner never replies, what will I do, and what does that cost them?**

The answer decides whether you ask and how the ask opens:

- **Nothing they would notice.** Do not ask. Take the default, note it in one line where the work is tracked (a
  `ledger note`, your report, the commit body), and go on.
- **You go ahead, and they may want it changed.** Only when changing it later is cheap. Take the default now. Tell
  them what you chose and what changing it later costs. Do not wait for a reply.
- **It waits.** Only the owner knows or can judge it; or the step deletes, spends, publishes, pushes, deploys or
  sends; or a wrong guess locks in heavy rework or is hard to reverse later (a data format, a public name). Ask,
  and open with what stays undone until they answer and what goes on meanwhile.

When you cannot tell which of two it is, treat it as the later one. If you cannot name what waits, nothing waits:
it is a default.

## Limits

- **Silence is never consent.** For a step that deletes, spends, publishes, pushes, deploys or sends, the no-reply
  outcome is always "not done": no "unless you object", no timer. Asking never widens what you may do; the push
  policy and earlier approvals stand as given.
- **A default is your choice.** It is not an owner note, an approval, or the rule for next time.

## Writing the ask

- Put the no-reply outcome in the sentence that asks, written for that ask, not as a stock label:
  "json-auth #19 needs the staging key; it and two tasks after it wait, five others keep running."
- In a batch, run the test on each question. The ones that cost nothing leave the batch and become a short
  "Decided without you" list. What is left goes in order, what waits first. If nothing is left, send nothing.
  An outcome shared by the whole batch is said once, at the top.
- On a questionnaire, every question's no-reply outcome is on the page: its `no_reply`, or its `idk` default when
  it does not block (`SKILL.md`, Spec shape).
- A question prompt that holds the turn makes everything wait on one answer. Use one only for an ask that waits
  when nothing else can run. In a plain session, do not end a turn on a question whose default you could have
  taken: do the work on the default and report the choice.

(owner note: docs/owner-notes.md#2026-12-01-asking-the-owner)
