---
name: artistic-vision
description: The art command. Makes, edits, describes, compares and reads text from images with Gemini, and resizes, crops, converts, keys and slices them locally.
---

Run `bin/art` in this folder. `art --help` lists the commands and `art <command> --help` their options.

- These call Gemini and cost money: `generate`, `edit`, `extract`, `mask`, `describe`, `compare`, `diff`, `ocr`, `detect`, `sheet analyze`, `batch describe`, and `--inspect` on any of them. They need `GEMINI_API_KEY`. Everything else runs locally for free.
- `art models` lists the image models it knows, with their sizes and shapes. `--model` also takes any other model name the API accepts.
- The image models answer a question with a picture, so the commands that answer in words use a text model, `gemini-3.8-flash`.
- With `--transparent`, a prompt that mentions a checkerboard or a background color can get one painted in.
- `edit --session` keeps the images and prompts in Google's storage so the next edit can continue from them.
- `optimize` cuts a PNG to 256 colors. `convert` doesn't.
- `mask-ui` opens a page in the default browser, for a person to paint a mask by hand. `--no-open` only prints its address.
- On Windows, run it with Git Bash.
