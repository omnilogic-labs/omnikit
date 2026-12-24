---
name: questionnaire
description: Build a web page of questions from a JSON file, with options, pictures and side-by-side comparisons. The person answers in the browser and pastes the answers back into the chat.
---

```bash
bin/questionnaire [--embed] <spec.json> <out dir>
```

`bin/questionnaire` is in this folder and needs `bun` or `node`. It writes `<out dir>/index.html`, copies the images into `<out dir>/images/`, and prints both as JSON. To publish the page as an artifact, include every file it prints, or the pictures will be missing. `--embed` puts the pictures inside the page instead, up to 16 MB in all.

Nothing reaches you until the person presses Copy answers and pastes the block back.

`examples/sample.json` is a working spec. Each question needs an `id`, a `title` and `options` (each with a `label`). Everything else is optional:

- On the spec: `title` is needed; `intro`; `before` and `after`, plain text put around the copied answers.
- On a question: `background` and `what_happened`; `images`; `tag`; `multi` to allow several choices; `blocking` to mark it; `idk`, shown as what happens on "I don't know"; `no_reply`, shown as what happens with no answer.
- On an option: `value`, `description`, `images`.
- `compare` on a question shows pictures side by side: a list of `{ "subject", "caption", "candidates": [{ "label", "path", "caption" }] }`. Each picture gets a rating from 1 to 5 and a note. If two or more options have images, they are compared without being asked; `"compare": false` stops that.

An image is a path relative to the spec, or `{ "path", "caption", "alt" }`. Longer text fields take simple Markdown.

On Windows, run it with Git Bash.
