# Transparent backgrounds

## Contents

- Native transparency (use this first)
- Checking the result
- Prompting for transparency
- Fallback: chroma key
- Options

## Native transparency (use this first)

Nano Banana 3 renders a real alpha channel itself. `art models` shows which models can (`transparent: yes`).

- `generate <out.png> --transparent "<prompt>"`: a subject on a transparent background. Use it for logos, icons, stickers, sprites and any asset that will sit on another background.
- `edit <in> <out.png> --transparent "<instruction>"`: edit and keep or create transparency. Pass an RGBA PNG and the model keeps its alpha, so a transparent asset stays transparent through edits.
- `extract <in> <out.png>`: cut a subject out of an existing picture. With a model that renders transparency it asks for the subject alone with a transparent background; this keeps soft edges and semi-transparent parts like steam, smoke or glass, which keying loses.

`--transparent` writes PNG only. An output path that does not end in `.png` exits 1 before any API call, because JPEG cannot hold alpha. A model without the capability also exits 1, naming the model; use the fallback below.

## Checking the result

An opaque picture can still be saved as RGBA, so an alpha channel alone proves nothing. After writing, `generate`, `edit` and `extract` read the alpha band: they print the share of transparent pixels (alpha below 16), or warn that the model returned an opaque image. On that warning, re-run once, then use the fallback.

To check by hand, `bin/art info <out.png>` shows whether there is an alpha channel, and `--inspect` asks the text model whether the background is gone. Composite onto a contrasting color (for example with sharp's `flatten`) to see fringes.

## Prompting for transparency

- Never mention a checkerboard: the model can paint one.
- With `--transparent`, do not ask for a white, black or solid background; it leaves fringes or a filled backdrop.
- Describe glass, smoke, steam or shadows as partly transparent when you want them see-through.
- Leave `--transparent` off when you want the model to pick: by default it decides from the prompt.

## Fallback: chroma key

Use this when the model has no native transparency, or when the result keeps coming back opaque.

- `extract --key green` (or `magenta` for green subjects) asks the model to isolate the subject on a solid chroma color, then keys that color out locally with a soft matte and despill. It warns if almost nothing keyed out (the model ignored the backdrop request); re-run or switch key color. With a model that lacks native transparency, `extract` takes this route with green by default.
- `key` is the local half on its own (sharp, no API): chroma-key an image already on a solid green or magenta backdrop, such as a `generate` or `edit` result prompted onto neon green.

Both `extract` routes re-render the subject through the image model, so expect a slight repaint and softer detail. To keep original pixels untouched, `crop` and mask locally.

Pick a key color that does not occur in the subject.

## Options

`generate` and `edit`: `--transparent` asks for a transparent background (PNG output only).

`extract <input> <output>`:

- `--subject <description>`: what to keep (default "the main subject")
- `--key <color>`: use the chroma-key route with `green` or `magenta`, even when the model renders transparency itself
- `--inspect [question]`: auto-describe the result

`key <input> <output>` (local, no API):

- `--color <color>`: `green` (default) or `magenta`
- `--trim`: trim fully transparent borders
