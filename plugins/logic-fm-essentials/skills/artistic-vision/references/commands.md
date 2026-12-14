# Command reference

## Contents

- Gemini options
- generate and edit options
- Editing sessions and masks
- Per-command options
- Local command options
- Examples

## Gemini options

- `--model <model>`: override the model on the commands that only read images (`describe`, `compare`, `ocr`, `detect`, `analyze`, `diff`, `sheet analyze`).
- `--model <id or nickname>` on `generate`, `edit` and `extract`: pick an image model from the table `art models` prints (default Nano Banana 3). An unknown name exits 1 and lists the known ones; `edit` and `extract` need a model that accepts an input image.
- `--json`: structured JSON output (log messages go to stderr)

## generate and edit options

- `--inspect [question]`: auto-describe the result
- `--attempts <n>`: generate n times and keep the best (requires `--judge`)
- `--judge <criteria>`: judging criteria for multi-attempt mode
- `--ref <path>`: reference image, repeatable
- `--aspect <ratio>`: an aspect ratio the chosen model supports; `art models` lists them (Nano Banana 3: `1:1` `1:4` `1:8` `4:1` `8:1` `2:3` `3:2` `3:4` `4:3` `4:5` `5:4` `9:16` `16:9` `21:9`)
- `--transparent`: ask the model for a transparent background. The output path must end in `.png`, and the chosen model must support it (`art models`, `transparent: yes`); either problem exits 1 before any API call. After writing, the command warns if no pixel came back transparent. See [transparency.md](transparency.md).
- `--size <size>`: a size the chosen model supports (default `1K`, uppercase `K`); `art models` lists them. Nano Banana 3 takes `1K` `2K` `4K` `8K`; 2.1 stops at `4K`. Neither accepts `512`.
- `edit --thinking <level>`: `minimal`, `medium` or `high` on Nano Banana 3. The model defaults to `medium`.

`art models [--json]` prints the table. It needs no key.

For unmasked edits, control output dimensions with `--aspect` and `--size`. Both validate values before calling Gemini. Use `2K` or `4K` when the image has small type.

## Editing sessions and masks

Start with an unused session filename. Use that regular file on later turns and give each turn a new output path. Gemini stores the interaction and receives its ID with the next prompt. The local file holds the model, turn number, interaction ID and latest output path. `--status [--json]` works locally. Keep the latest output file if you want to mask the next turn. Session history is subject to [Gemini's retention limits](https://aistudio.google.com/docs/interactions-overview#data-storage-retention).

```bash
bin/art edit photo.png turn-1.png 'Make the mug blue' --session edit.json
bin/art edit --session edit.json --out turn-2.png --prompt 'Add a white stripe to it'
bin/art edit --session edit.json --status --json
```

With Nano Banana 3, `--mask <png>` edits the white region and preserves black regions, with possible blending around the boundary. The mask must be a binary grayscale or RGB PNG without alpha, with at least one white pixel. Match the upright, opaque base image's pixel dimensions after EXIF orientation. The base supports roughly 0.26 to 4.2 megapixels (`512×512` to `2048×2048` at `1:1`) and a long-to-short-side ratio up to `8:1`. Masked output always uses the base dimensions and requires a `.png` path. For a masked session turn, draw or generate the mask against the previous output and add `--mask` to the continuation command. See [Google's hard mask documentation](https://aistudio.google.com/docs/image-generation#hard-mask-editing).

```bash
bin/art mask photo.png mug-mask.png 'the ceramic mug including the handle'
bin/art edit photo.png edited.png 'Make the ceramic blue' --mask mug-mask.png --thinking high
```

`art mask` asks Nano Banana 3 for a canvas-aligned transparent cutout and thresholds its alpha to black and white. Check the selection against the source before using it for a tight edit. See [Google's object segmentation documentation](https://aistudio.google.com/docs/image-generation#object-segmentation).

To review the model's selection, open its mask in the local editor. Adjust the selection, enter the edit instruction and submit. Then run the saved request.

```bash
bin/art mask-ui photo.png --mask mug-mask.png
bin/art edit --request photo.edit-request.json
```

`edit --request <request.json> [--out <output.png>]` reads paths relative to the JSON file and defaults to `<image-name>.edited.png` alongside the base image. `--out` is relative to the current directory unless absolute. The top-level `image`, `mask` and `prompt` are required.

```json
{ "image": "photo.png", "mask": "mug-mask.png", "prompt": "Make the ceramic blue" }
```

An optional nonempty `regions` array supplies the complete ordered list of `{ "mask": "<path>", "prompt": "<instructions>" }` items. Each item makes one API image edit on the preceding result. If `regions` is absent or empty, the command uses the top-level mask and prompt. To use a request in an existing session, set its `image` to that session's latest output. `--attempts` and `--judge` apply to single-turn, single-region edits outside sessions.

## Per-command options

- `extract`: `--subject`, `--key`, `--inspect` (see [transparency.md](transparency.md))
- `key`: `--color`, `--trim` (see [transparency.md](transparency.md))
- `detect`: `--what <description>` (default all prominent objects), `--draw <output>` renders bounding boxes
- `ocr`: `--plain` outputs plain text only
- `analyze`: `--local-only` skips AI analysis and shows sharp metadata
- `batch`: supports `describe`, `palette` and `info`

## Local command options

- `resize`: `--kernel nearest` for pixel art; output is EXIF-upright
- `optimize`: `--format <fmt>` force format; `--quality <n>` 1-100 (default auto); `--max-width <n>`; `--target-size <kb>`
- `palette`: `--limit <n>` max colors (default 16); `--json`
- `sheet split <img> --frame WxH --out dir/`; `sheet assemble <dir> --out sheet.png --cols N`; `sheet analyze <img> --frame WxH --json`
- `mask-ui <image>`: local-only browser mask editor (brush, erase, box, lasso, undo/redo, brush size, edge expand, multiple regions); writes a lossless binary PNG mask (white = edit, black = keep, same pixel size as `<image>`) and a JSON request file next to the image, prints their paths, and exits. Options: `--mask <png>` (pre-load an existing mask overlay to adjust), `--prompt <text>` (prefill instructions), `--out-mask <path>`, `--out-request <path>`, `--port <n>`, `--no-open`, `--json`, `--timeout <sec>`.

## Examples

```bash
bin/art describe screenshot.png "What UI components are visible?"
bin/art generate /tmp/logo.png a minimalist logo for a coffee shop --inspect
bin/art generate /tmp/icon.png a flat design app icon --attempts 3 --judge "clean, professional, consistent style"
bin/art generate /tmp/sticker.png --transparent a red apple sticker with a thin white outline
bin/art edit photo.jpg /tmp/edited.jpg make it look like a watercolor painting
bin/art extract photo.jpg /tmp/subject.png --subject "the person"
bin/art ocr screenshot.png --plain
bin/art detect photo.jpg --what "all text labels" --draw /tmp/annotated.jpg
bin/art analyze product-photo.jpg --json
bin/art diff v1.png v2.png --json
bin/art palette design.png --json
bin/art optimize hero.jpg /tmp/hero.webp --max-width 1920 --target-size 200
bin/art upscale icon-16.png icon-64.png 4
bin/art batch describe "sprites/*.png"
bin/art batch info "assets/**/*.{png,jpg}" --json
bin/art sheet split spritesheet.png --frame 32x32 --out frames/
bin/art sheet assemble frames/ --out sheet.png --cols 8
bin/art sheet analyze spritesheet.png --frame 32x32 --json
bin/art mask-ui photo.png
```
