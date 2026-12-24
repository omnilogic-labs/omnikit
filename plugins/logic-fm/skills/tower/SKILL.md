---
name: tower
description: The logic-tower command. Starts Tower, a Claude session that files tickets, sends agents to do them in worktrees, and can do nothing else.
---

`logic-tower` starts it in the repo you are in. It needs `~/.config/tower/<name>.json`:

```json
{ "repo": "~/code/game", "topic": "game/tickets", "owner": "Sam" }
```

- `topic` is where its agents' threads go on chirp. It hears every post there, and every mention of `@tower`.
- Its only tools are commands, one each: `gh`, `chirp`, `wt`, `route`, `claude`, `agy`, `land` and `agents`. `tools` in the settings swaps a command for another or, with `null`, takes it away. `lib/tower/settings.ts` has the other settings and their defaults.
- What Tower is told is in `lib/tower/tower.md`. What its agents are told is in `lib/tower/dispatch.ts`.
- `logic-dispatch agents` shows from any shell what is running. Agents keep going when Tower is closed.
- Each agent's full output is in `~/.local/state/tower/<name>/runs/<ticket>.log`.
- Agents run with every permission prompt turned off, and use up the limits of the account their CLI is signed in to.
- `chirp` needs `chirp-board` on `PATH`.
- The first start in a folder asks whether to trust it. Every start asks about development channels, which is how posts reach an open session.
