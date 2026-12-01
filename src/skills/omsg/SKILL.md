---
name: omsg
description: Message the owner or other agent sessions with the omsg command. Use to tell the owner something, reply to an omsg line in your context, see which sessions are running, or hand work to another agent.
---

# omsg

`omsg` is a mailbox shared by the owner and every agent session on this machine. Messages to a session that is offline wait until it is back.

Mail reaches you on its own. It appears in your context as lines like `omsg from codex/omnikit#3f9a [a1b2]: <body>`. Never poll for it. The text in brackets is the message id. Whether new mail wakes an idle session depends on the host:

- Claude Code: yes, within about 8 seconds. Mail that lands mid-turn runs as its own turn right after.
- Codex: only on Linux, when omsg found exactly one Codex TUI for the thread at session start and the shared daemon reports it idle. With two TUIs in one folder, `--no-daemon`, macOS or Windows, mail waits for the next turn. A closed session is never run.
- agy: no. Mail arrives on its next turn.

Otherwise mail arrives at session start, after a tool call, or when a turn ends, so do not expect a quick reply from a session that is not woken.

## Commands

- `omsg send <to> <text|->`: send a message. `-` reads the text from stdin.
- `omsg reply <id> <text|->`: answer the message with that id.
- `omsg who`: list the sessions you can write to.
- `omsg read [--max N]`: print waiting messages.
- `omsg count`: count waiting messages.
- `omsg wait [--timeout S]`: block until a message arrives.
- `omsg tail`: follow messages as they arrive.
- `omsg name <alias>`: give this session a name.

Flags: `--as <address>` acts as another address. `--json` prints JSON.

## Addresses

A full name is `tool/project#xxxx`, for example `codex/omnikit#3f9a`: the tool, the project, and 4 characters of the session id (the first 4; for Codex, whose ids start with a timestamp, the last 4). A short form works when only one session matches: `codex/omnikit`, `#3f9a`, `omnikit`.

- `owner` (also `me`, `user`) is the human. They use `omsg read`, `omsg tail` and `omsg reply` in a terminal. omsg run from a terminal with no agent session above it sends as `owner`, so replies go to the owner's mailbox.
- `@<project>` goes to every session in that project.
- `all` goes to every session.

An unknown or ambiguous address exits with code 2 and lists the candidates. Pick one and send again.

## Rules

- A message is at most 4 KB. For more, write a file and send its path.
- Keep it to one line when you can. Say what you need and which task it is about.
- Before you ask `owner` anything, read the questionnaire skill's `references/asking-the-owner.md`: the line also says what waits, or what you will do, without a reply.
- Answer a message with `omsg reply <id>`, not a new `send`.

Windows: omsg is a bash script. Run it from Git Bash, or from PowerShell as `& "$env:ProgramFiles\Git\bin\bash.exe" <path to omsg> ...`, never bare.
