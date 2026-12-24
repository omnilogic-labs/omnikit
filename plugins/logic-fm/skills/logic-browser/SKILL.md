---
name: logic-browser
description: Drive a headless Chrome from the command line. Open sites, read pages, click, fill forms, log in, take screenshots, and read the console and network.
---

`logic-browser` is Vercel's `agent-browser` with a few additions. `logic-browser --help` lists the commands, and `logic-browser skills get core --full` prints the manual for the installed version.

- **Sessions:** every agent on the machine shares the default session, so two of them will steer the same page. Set `AGENT_BROWSER_SESSION`, or pass `--session <name>`, to get your own.
- **Passwords:** `logic-browser fill-env <ref> <env-file> <KEY>` fills a field with a value from a `.env` file. The value is never printed and never shows in the process list.
- **Saved logins:** files made by `--restore` and `state save` hold working login tokens.
- **Always headless:** `--headed` is refused, so nothing opens on Mike's screen.
- **WebGL** needs software rendering, set before the browser starts: `AGENT_BROWSER_ARGS="--ignore-gpu-blocklist,--use-angle=swiftshader,--enable-unsafe-swiftshader"`.
- **Chrome** comes from `logic-browser install`. On Linux, `--with-deps` adds missing system libraries. `logic-browser doctor` checks the setup.
- On Windows, run it with Git Bash.
