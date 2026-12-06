# Questionnaire spec

The JSON the builder reads. `examples/sample.json` is a complete spec that builds a working page.

```json
{
  "title": "Website refresh decisions",
  "intro": "Markdown shown above the questions.",
  "before": "Plain text placed above the copied answer block.",
  "after": "Plain text placed below it.",
  "questions": [
    {
      "id": "logo",
      "title": "Which logo variant goes on the new site?",
      "tag": "Brand",
      "background": "The header, sign-in page and emails share one logo, so this shows everywhere. Three variants were drawn and each must work on light and dark headers.",
      "what_happened": "All three were placed on both headers at real size. Variant C loses contrast on dark.",
      "images": [{ "path": "current-logo.png", "caption": "The logo today" }],
      "compare": [
        {
          "subject": "On the light header",
          "caption": "The default theme. Markdown.",
          "candidates": [
            { "label": "A", "path": "logo-a.png", "caption": "Round mark" },
            { "label": "B", "path": "logo-b.png", "caption": "Outlined square" },
            { "label": "C", "path": "logo-c.png", "alt": "Triangle mark" }
          ]
        },
        {
          "subject": "On the dark header",
          "candidates": [
            { "label": "A", "path": "logo-a-dark.png" },
            { "label": "B", "path": "logo-b-dark.png" },
            { "label": "C", "path": "logo-c-dark.png" }
          ]
        }
      ],
      "options": [
        { "label": "Variant A", "value": "a", "description": "Ready now." },
        { "label": "Variant B", "value": "b", "description": "About 1 day of rework.", "images": ["logo-b.png"] }
      ],
      "multi": false,
      "blocking": false,
      "idk": "What you will do if the owner picks I don't know.",
      "no_reply": "What happens if the owner does not answer. Defaults to idk."
    }
  ]
}
```

## Fields

| Field              | Required      | Meaning                                                                                                                            |
| ------------------ | ------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `title`            | yes           | Page title and the first line of the answer block.                                                                                 |
| `intro`            | no            | Markdown above the questions.                                                                                                      |
| `before`, `after`  | no            | Plain text around the copied block, so it can be a ready-to-paste brief for another agent.                                         |
| `id`               | yes           | Short, unique, stable; the answer block names questions by it.                                                                     |
| `title` (question) | yes           | The decision, as a question.                                                                                                       |
| `background`       | yes           | 1 to 3 plain sentences: what this is, why it matters now, what happened so far. Refused when empty; more than 3 sentences warns.   |
| `what_happened`    | no            | Markdown: the facts, what was tried, what failed.                                                                                  |
| `tag`              | no            | A short chip such as "Scope".                                                                                                      |
| `images`           | no            | Pictures for the whole question.                                                                                                   |
| `compare`          | no            | Subjects to compare (below), or `false`.                                                                                           |
| `options`          | yes           | At least one; each `label` (required), `value` (defaults to `label`, unique), `description` (Markdown: the consequence), `images`. |
| `multi`            | no            | `true` makes the options checkboxes.                                                                                               |
| `idk`              | yes           | The plan for "I don't know"; also the no-reply default.                                                                            |
| `blocking`         | no            | `true` only when a missing credential or account stops work.                                                                       |
| `no_reply`         | when blocking | What happens, or what waits, with no answer.                                                                                       |

An image is a path relative to the spec file, a `data:` URI, or `{ "path", "caption", "alt" }`.

## Comparisons

`compare` is a list of subjects. A subject is one thing seen several ways: a screen, a header, a chart, a before
and after pair. Each subject has `subject` (its name), an optional Markdown `caption`, and at least two
`candidates`. A candidate is an image with a `label` that is unique within its subject; keep the same labels
across subjects ("A", "B", "Before", "After") so the owner compares like with like. `caption` and `alt` are
optional.

The page shows one subject at a time in a grid sized to the space, pages through subjects with buttons and arrow
keys, and opens a full-window view with a grid and a one-at-a-time mode. Each candidate takes a 1 to 5 rating and
a "like / don't like" note; both go into the answer block under `Ratings:`. Ratings do not count as an answer:
the owner still picks an option.

With no `compare`, a question whose options carry images in two or more options gets one subject, "The options
side by side", holding each option's first image labeled with the option's label. `compare: false` turns that
off.
