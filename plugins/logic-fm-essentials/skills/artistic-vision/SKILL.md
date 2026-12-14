---
name: artistic-vision
description: Understand, generate, edit and process images with Gemini (describe, generate, edit, ocr, detect, extract, diff) and local sharp tools (resize, crop, palette, convert, optimize, sprite sheets). Use for any image task, including text extraction, background removal and web optimization.
metadata:
  author: mike
  version: "3.0"
---

# Artistic Vision

Understands, generates, edits and processes images using Gemini and local sharp tools.

## Running

```bash
bin/art <subcommand> [args] [options]
```

`bin/art` is at the root of this skill directory; call it by that path. Run the command you need without preflight checks: the binary verifies its own prerequisites and exits with a clear message when something is missing.

- `bun` must be on PATH. On the first run the binary installs its own dependencies (`sharp`, `commander`, `@google/genai`) once, with progress on stderr. Never run `bun install` by hand.
- Gemini subcommands need `GEMINI_API_KEY` (`GOOGLE_API_KEY` is a legacy fallback), checked only when a call needs it.
- Sharp subcommands run locally and need no key. Never gate them behind a key check.
- `--json` gives structured output; log messages go to stderr.
- Windows: `bin/art` is a bash script. Run it from Git Bash, or from PowerShell as `& "$env:ProgramFiles\Git\bin\bash.exe" <skill dir>/bin/art ...`. Never run it bare from PowerShell or cmd: Windows opens an "Open with" dialog and the call hangs. Plain `bash` in PowerShell is often WSL. Without Git Bash, see `references/windows-powershell.md`.

## Subcommands

Gemini-powered (API calls):

| Subcommand                               | What it does                                     |
| ---------------------------------------- | ------------------------------------------------ |
| `describe <image> [question]`            | Describe or answer questions about an image      |
| `generate <output> <prompt...>`          | Generate an image from a text prompt             |
| `edit <input> <output> <instruction...>` | Edit an image with natural language              |
| `mask <image> <output.png> <region...>`  | Select a region described in words as a PNG mask |
| `compare <img1> <img2> [question]`       | Free-text comparison of two images               |
| `analyze <image>`                        | Local metadata plus AI analysis as JSON          |
| `ocr <image>`                            | Extract text from screenshots, docs, handwriting |
| `detect <image>`                         | Object detection with bounding boxes             |
| `extract <input> <output>`               | Cut a subject out of an image to true alpha      |
| `diff <img1> <img2>`                     | Semantic diff with categorized changes           |
| `batch <subcommand> <glob>`              | Run `describe`, `palette` or `info` over files   |

Sharp-powered (local, no API, instant):

| Subcommand                   | What it does                                |
| ---------------------------- | ------------------------------------------- |
| `info <image>`               | Dimensions, format, channels, file size     |
| `resize <in> <out> <dims>`   | WxH, W, xH or N%; lone W/H keeps aspect     |
| `upscale <in> <out> <scale>` | Nearest-neighbor 2x, 3x, 4x, 8x             |
| `crop <in> <out> <x,y,w,h>`  | Crop to coordinates                         |
| `palette <image>`            | Hex colors with frequency                   |
| `optimize <in> <out>`        | Smart format, quality and size              |
| `convert <in> <out>`         | PNG, JPEG, WebP, AVIF (from extension)      |
| `key <in> <out>`             | Chroma-key green or magenta to real alpha   |
| `sheet split\|assemble`      | Split or build sprite sheets                |
| `sheet analyze <img>`        | Frame detection and animation type (Gemini) |
| `mask-ui <image>`            | Local browser UI to paint or adjust a mask  |

Every option, flag and example is in [references/commands.md](references/commands.md).

## Choosing a model

- The image models live in one table, `scripts/models.ts`, with their sizes, aspect ratios and capabilities. `art models` lists them (`--json` for scripts). `generate`, `edit` and `extract` use the default, Nano Banana 3 (`gemini-nano-banana-3`); `--model <id or nickname>` picks another. `--aspect` and `--size` are checked against the chosen model. Changing the default is the one constant `DEFAULT_IMAGE_MODEL` in `models.ts`.
- Commands that read images and answer in words or JSON (`describe`, `compare`, `--inspect`, `--judge`, `ocr`, `detect`, `analyze`, `diff`, `sheet`) run on the text model `gemini-3.8-flash`. Nano Banana 3 often answers a question with a picture, so it is not used for them.

## Generating and editing

- Output size is set only by `--aspect` and `--size`; `resize` and `upscale` resample without adding detail.
- Write prompts as narrative scene descriptions, not keyword lists.
- Pass references with repeatable `--ref <path>`. `generate --ref` makes a sibling of the references; `edit` keeps its primary input's layout.
- Add `--inspect` to `generate`, `edit` or `extract` to verify the result.
- For step-by-step editing, start with `edit <input> <output> <instruction> --session <file>`. Continue with `edit --session <file> --out <output> --prompt <instruction>`. Inspect the saved turn with `edit --session <file> --status`.
- Limit a change to a region with `edit <input> <output.png> <instruction> --mask <mask.png>`. White pixels mark what to edit and black pixels mark what to preserve. Use `mask` to make a selection from a text description, or apply a prepared request with `edit --request <request.json>`.
- Use `edit --thinking minimal`, `medium` or `high` to set Nano Banana 3's thinking level. The model defaults to `medium`.
- `--attempts <n> --judge <criteria>` renders n candidates and keeps the best by the text model's score. Treat the score as a hint. If judging fails, the best attempt is still written and a warning is printed.
- Text inside images is the most common failure. Use `--size 2K` or `4K`, quote the exact string, and always verify with `bin/art ocr <out> --plain`.
- For logos, icons, stickers, sprites and cutouts, add `--transparent` to `generate` or `edit`: the model renders a real alpha channel into a PNG (the output must end in `.png`). `art models` shows which models support it; Nano Banana 3 does. `edit` keeps the alpha of a transparent input. Do not mention a checkerboard or a solid, white or black background in the prompt.
- Fall back to `extract` (which also uses native transparency when the model has it) or to a solid green render plus `key` when the model lacks `--transparent` or the command warns that the result came back opaque.
- When the owner wants to mark a region to edit (or review a model-made mask), run `bin/art mask-ui <image>` (with `--mask <png>` to pre-load an existing mask). It opens a loopback-only browser page where the owner paints or adjusts the mask and types instructions, then writes a binary PNG mask and JSON request file next to the image, prints their paths, and exits for `edit --request <json>`.

Details: [references/prompting.md](references/prompting.md) for prompts, text, consistency, framing, references and `--judge`; [references/transparency.md](references/transparency.md) for alpha.

## Tips

- `info` and `palette` are free; use them liberally to check results.
- For pixel art use `upscale` (nearest-neighbor), not `resize`; if resizing, pass `--kernel nearest`.
- Use `optimize --target-size <kb>` for bandwidth budgets; the format is auto-detected.
