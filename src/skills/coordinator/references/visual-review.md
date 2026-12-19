# Visual review protocol

Use this workflow for visual, rendering, and subjective tasks so frames are judged honestly against references rather than through made-up numeric thresholds.

## Step 1: Unsteered comparison (first look)

Hand a fresh sighted model (`{{claude.cli.deep}}`, `{{codex.review.model}}`, `{{agy.review.model}}`, or `{{copilot.review.model}}`) **only** the concept reference and the current output side by side. Include no `before` image, defect checklist, or coordinator hypotheses.

Ask these three open questions verbatim:

1. Do these two frames look similar?
2. Is one the same level of quality as the other?
3. What is the highest-impact change we could make to the rendered result vs. the reference?

If the task edits one specific asset or material, scope the prompt to that subject rather than the surrounding scene.

## Step 2: Regression attribution (second check)

Reveal the `before` frame only after Step 1's unedited response is recorded. Compare `before` vs `current` to separate newly introduced regressions from pre-existing baseline gaps.

## Step 3: Multi-lighting / multi-state check

Verify visual changes across distinct conditions so issues cannot hide behind one favorable angle:

- High/noon directional light
- Low raking angle light
- Interior or enclosed lighting (when interiors or practical lamps are in scope)

## Step 4: Acceptance, 3-round cap, and honest reporting

- **Passing bar:** Objective checks pass and the changed subject is judged `CLOSE` or `MEETS` against its reference.
- **3-round park rule:** If 3 rounds fail to reach `CLOSE`, archive the unedited reviews and captures for owner review and move on. Do not delete features to force a pass.
- **Honest status badges:** Mark every reported item truthfully: `concept` (study only), `simulation` (logic/tests only), `visible in play` (rendered and captured in-game), or `verified end-to-end` (interactive check passes).
