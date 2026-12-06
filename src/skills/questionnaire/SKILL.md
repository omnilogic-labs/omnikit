---
name: questionnaire
description: Build a decision questionnaire page from JSON: 1 to 3 sentences of background per question, what happened, options with consequences, an "I don't know" default, the outcome with no reply, image viewer and rated comparison grids, and a paste-back block. Use only for what a default cannot settle.
---

# questionnaire

Turns a JSON spec into one self-contained page the owner answers in a browser. Each question carries its full
context. The page builds a plain-text answer block as the owner answers, and the owner pastes that block back into
the chat. Copying always works: a copy button, a fallback that selects the text, a Select all button, and a
plain-text view for phones.

## When to use it

Most choices are not questions: take a default instead (`references/asking-the-owner.md`).

- Two or more decisions at once, or one decision that needs pictures, history, or trade-offs to judge.
- Not for a yes/no the owner can answer from one sentence of context. Ask that in chat.

Never ask a decision as a terse chat line ("A or B?"). Give each question its whole context: 1 to 3 sentences of
background, what happened, what each option costs, and what happens if the owner does not know or does not answer.

## Steps

1. Write the spec as JSON in a scratch directory (shape below, full in `references/spec.md`). Put image files next to it, or give paths
   relative to the spec file. Look at every image yourself before you use it.
2. Build the page. `bin/questionnaire` is at the root of this skill directory:

   ```bash
   bin/questionnaire [--embed] <spec.json> <out dir>
   ```

   It needs `bun` or `node`. It checks the spec, copies each image once into `<out dir>/images/`, writes
   `<out dir>/index.html`, and prints `{ "page": ..., "files": { "images/01-x.png": "<path>" } }`. `--embed`
   puts the images in the page as data URIs instead (one file, `files` empty; refused past 16 MB). On a bad spec
   it exits 1 and lists every problem; fix them and run it again. Images over 15 MB are refused.
   Windows: it is a bash script. Run it from Git Bash, or from PowerShell as
   `& "$env:ProgramFiles\Git\bin\bash.exe" <skill dir>/bin/questionnaire ...`, never bare.

Then show the page to the owner:

<!-- @if claude -->

- Publish it with the Artifact tool: `file_path` is the printed `page`, and `files` is the printed `files` map,
  passed as is. Without `files` the images are missing from the published page. Pass `icon: "checklist"` and a one-sentence `description`. The out dir must be under the working
  directory or the scratchpad. The page already meets the artifact page contract, so do not edit it.
- Give the owner the link. To revise the questions, edit the spec, rebuild into the same out dir, and publish the
  same path again. Publishing a questionnaire sends the owner a one-line omsg message with the form link (the Claude mod does it; agents do nothing).

<!-- @endif -->
<!-- @if codex,agy -->

- Give the owner the printed `page` path to open in a browser. The images sit beside it in `images/`, so keep the
  out dir together.

<!-- @endif -->

Say what you need back and what happens if nothing comes back: "Nothing here holds work; a skipped question takes
the default on its card. Answer what you can, then press Copy answers and paste the block here."

## When the answers come back

When a coordinator ledger tracks the work, first paste the Answers block verbatim onto the task it decides, or
the run when it covers several (`scripts/ledger owner <task|run> - --by "questionnaire"`). Then act on each answer.
An answer settles the question that was asked, for that task. It is not a rule for later work unless the owner
says so (the coordinator skill's `references/owner-notes.md`). For `I don't know`, apply
the default the question stated. Read every `Note:` line: a note can change how you carry out an answer. An
unanswered question shows its no-reply course in the block: follow it. Ask again only about one that blocks, and
say again what waits on it. If no block ever comes back, every question takes its no-reply course.

## Spec shape

The full shape, with a comparison example, is in `references/spec.md`; `examples/sample.json` builds a working
page with every feature. In short:

- Spec: `title` (required), `intro`, `before`, `after` (plain text above and below the copied answer block).
- Question: `id` (unique), `title`, `background`, `options` (each with `label`, and optional `value`,
  `description`, `images`) and `idk` are required; `no_reply` too when `blocking` is true. Optional: `tag`,
  `what_happened`, `images`, `multi`, `compare`.
- `compare`: a list of subjects, each `{ "subject", "caption", "candidates": [{ "label", "path", "caption" }] }`,
  for before/after pairs, variants or candidates. Without it, two or more options with images get a comparison of
  their first images; `compare: false` turns that off.
- An image is a path, or `{ "path", "caption", "alt" }`. Markdown fields take paragraphs, `-` and `1.` lists,
  `**bold**`, `*italic*`, `` `code` `` and `[links](https://...)`; HTML shows as text.

## Writing good questions

- **Every question explains itself.** `background` is required: 1 to 3 plain sentences on what this is, why it
  matters now, and what happened so far. Assume the owner has not read the session. The builder refuses a
  question without it and warns past 3 sentences; put detail in `what_happened`
  (owner note: docs/owner-notes.md#2026-12-06-questionnaire-context-and-visuals).
- One decision per question. Split "which framework and which platforms" into two.
- `what_happened`: the facts you have, including what failed. Show pictures of anything visual. You must have
  looked at each image yourself.
- Each option's `description` states its consequence: time, cost, risk, and what it rules out.
- `idk` is a real plan you will carry out, never "we'll ask again". It is also the default for an unanswered
  question that does not block, unless `no_reply` says otherwise.
- Mark `blocking: true` only when a missing credential or account stops the work; say in `no_reply` what waits.
- Use short, stable `id`s (`logo`, `targets`); the answer block names questions by id.
- Visual questions: show the pictures, not a description of them. Use `compare` whenever the owner judges
  candidates against each other, one subject per page, with every candidate on each page.

## Visual formats

Built into every page; nothing to turn on. Images ship at native resolution and are never downscaled.

- Any image opens full window on a click: Fit and Actual size toggles, arrow keys step through that question's or
  option's images, Escape closes.
- A comparison shows one subject per page in a grid (2 by 2, 2 by 3, ...) chosen so every image is as large as the
  space allows. Prev and Next or the arrow keys page subjects. Full window repeats it at window size, with a
  one-at-a-time view that steps through the candidates. Each candidate takes a 1 to 5 rating and a "like / don't
  like" note.
- Answers, ratings and notes persist in the viewer's browser storage and go into the answer block.

## Answer block

```text
Answers: Website refresh decisions
(2 of 3 answered; unanswered: names)

logo. Which logo variant goes on the new site?
  Answer: Variant B [b]
  Note: Thicker outline, please.
  Ratings:
    On the light header / A: 4 of 5
    On the dark header / B: not rated. Like / don't like: too thin

targets. Which browsers must the first release support?
  Answer: I don't know. Default applies: We test Chrome and Safari and add Firefox when asked.

names. Should the page files keep their placeholder names?
  Answer: (none). With no reply: We keep the placeholders; renaming later is one find-and-replace.
```

A multi-select answer lists its choices in spec order, separated by `; `. The `[value]` follows the label when the
two differ. Ratings name the subject only when the comparison has more than one.

## Notes

- Images: local png, jpg, gif, webp, svg or avif files, or `data:` URIs. Download remote images first: artifact
  pages cannot load other sites. Options with images become cards; clicking an image never picks the option.
- Nothing reaches you until the owner pastes the block.
