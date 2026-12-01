---
name: questionnaire
description: Build a decision questionnaire page from JSON: per-question background, what happened, images, options with consequences, an "I don't know" default and the outcome with no reply, plus a paste-back answer block. Use before asking the owner to decide anything; it also says when not to ask.
---

# questionnaire

Turns a JSON spec into one self-contained page the owner answers in a browser. Each question carries its full
context. The page builds a plain-text answer block as the owner answers, and the owner pastes that block back into
the chat. Copying always works: a copy button, a fallback that selects the text, a Select all button, and a
plain-text view for phones.

## When to use it

Before any ask of the owner, on a page or not, read `references/asking-the-owner.md`: if the owner never replies,
what will you do, and what does that cost? Ask only what is left after that test.

- Two or more decisions at once, or one decision that needs pictures, history, or trade-offs to judge.
- Not for a yes/no the owner can answer from one sentence of context. Ask that in chat.

Never ask a decision as a terse chat line ("A or B?"). Give each question its whole context: why it comes up, what
happened, what each option costs, and what happens if the owner does not know or does not answer.

## Steps

1. Write the spec as JSON in a scratch directory (the shape is below). Put image files next to it, or give paths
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

Say what you need back and what happens if nothing comes back: "Only style holds work; the rest go ahead on the
defaults shown. Answer what you can, then press Copy answers and paste the block here."

## When the answers come back

When a coordinator ledger tracks the work, first paste the Answers block verbatim onto the task it decides, or
the run when it covers several (`scripts/ledger owner <task|run> - --by "questionnaire"`). Then act on each answer.
An answer settles the question that was asked, for that task. It is not a rule for later work unless the owner
says so (the coordinator skill's `references/owner-notes.md`). For `I don't know`, apply
the default the question stated. Read every `Note:` line: a note can change how you carry out an answer. An
unanswered question shows its no-reply course in the block: follow it. Ask again only about one that blocks, and
say again what waits on it. If no block ever comes back, every question takes its no-reply course.

## Spec shape

```json
{
  "title": "Rover art pass decisions",
  "intro": "Markdown shown above the questions.",
  "questions": [
    {
      "id": "style",
      "title": "Which look should the rover models use?",
      "tag": "Art direction",
      "blocking": true,
      "background": "Why this question exists. Markdown.",
      "what_happened": "What you tried or saw. Markdown.",
      "images": [{ "path": "ref.png", "caption": "Reference" }, "render.png"],
      "options": [
        {
          "label": "Low poly",
          "value": "lowpoly",
          "description": "What it costs and what follows.",
          "images": [{ "path": "lowpoly.png", "caption": "Low poly test" }, "ref.png"]
        },
        { "label": "Smooth PBR", "value": "pbr", "description": "...", "images": ["pbr.png"] }
      ],
      "multi": false,
      "idk": "What you will do if the owner picks I don't know.",
      "no_reply": "What waits, and what goes on, until the owner answers."
    }
  ]
}
```

Required: `title`, and per question `id` (unique), `title`, `options` (each with `label`), and `idk`; `no_reply`
when `blocking` is true. Everything else is optional. `before` and `after` are plain text placed above and below the answer block, so the
copied block can be a ready-to-paste brief for another agent. `value` defaults to `label`. An image is a path, or `{ "path", "caption", "alt" }`. `multi: true` makes the options checkboxes. Every question gets an
optional note box and an "I don't know" choice. Markdown means paragraphs, `-` and `1.` lists, `**bold**`,
`*italic*`, `` `code` ``, and `[links](https://...)`; HTML in the spec shows as text.

## Writing good questions

- One decision per question. Split "which engine and which platforms" into two.
- `background`: why this is a decision now, and what it affects. Assume the owner has not read the session.
- `what_happened`: the facts you have, including what failed. Show pictures of anything visual. You must have
  looked at each image yourself.
- Each option's `description` states its consequence: time, cost, risk, and what it rules out.
- `idk` is a real plan you will carry out, never "we'll ask again". It is also the default for an unanswered
  question that does not block, unless `no_reply` says otherwise.
- Mark `blocking: true` only when work stops until it is answered, and say in `no_reply` what waits and what goes on.
- Use short, stable `id`s (`style`, `targets`); the answer block names questions by id.

## Answer block

```text
Answers: Rover art pass decisions
(2 of 3 answered; unanswered: names)

style. Which look should the rover models use? [blocking]
  Answer: Smooth PBR [pbr]
  Note: Match the concept art.

targets. Which platforms must the first build run on?
  Answer: I don't know. Default applies: We ship Windows only and add the others when asked.

names. Should the parts keep their placeholder names?
  Answer: (none). With no reply: We keep the placeholders; renaming after the demo needs a save migration.
```

A multi-select answer lists its choices in spec order, separated by `; `. The `[value]` follows the label when the
two differ.

## Notes

- Images: local png, jpg, gif, webp, svg or avif files, or `data:` URIs. Download remote images first: artifact
  pages cannot load other sites. Questions and options take any number. Images sit side by side and wrap; options
  with images become cards. Clicking any image opens a viewer: arrows step through that question's or option's
  images (so a capture and its reference flip in place), and clicking the picture shows actual size.
- Answers persist in the viewer's browser storage, so a reload keeps them. Nothing reaches you until the owner
  pastes the block.
- The example spec in `examples/sample.json` builds a working page; copy it as a starting point.
