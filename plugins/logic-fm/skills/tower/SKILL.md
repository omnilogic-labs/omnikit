---
name: tower
description: The logic-tower command. Starts Tower, a Claude session that files tickets, sends agents to do them in worktrees, and can do nothing else.
---

Tower and its agents talk on [chirp](https://github.com/CryogenicPlanet/chirp), a message board you host yourself. Sign this machine in to yours once for each name that posts, and approve it in the browser:

```bash
chirp join https://chirp.example.com --as claude # Tower and Claude agents
chirp join https://chirp.example.com --as agy    # Antigravity agents
```

`logic-tower addon` puts Tower's add-on on your board, using a login that has the `fs` scope. Each agent then posts under a name of its own, such as `game-12`, and only in its project's threads. Without it, agents share their CLI's login. It prints the one setting to change on the board's machine. Its source is `lib/tower/board-addon/`: add a file there and run the command again to update the board.

`logic-tower` starts Tower in the repo you are in. It needs `~/.config/tower/<name>.json`:

```json
{ "repo": "~/code/game", "topic": "game/tickets", "owner": "Sam" }
```

- `topic` is where its agents' threads go on chirp. It hears posts there and on its own page, `@tower`, and every mention of `@tower`. In a running agent's thread it hears only the agent, so you can talk to the agent there without Tower stepping in.
- Its only tools are commands, one each: `gh`, `chirp`, `wt`, `route`, `claude`, `agy`, `land` and `agents`. `tools` in the settings swaps a command for another or, with `null`, takes it away. `lib/tower/settings.ts` has the other settings and their defaults.
- It runs in `tmux`, so it keeps going when you close the window, and `logic-tower` brings it back. `/exit` ends it, and its agents carry on. Each start is a new session, which is told what is running, the last posts and what it missed. Claude's own `/background` is turned off in it: that reopens the session without Tower's limits, and deaf to posts.
- `.agents/tower.md` in the repo is where a project has its say. It is read from the main checkout each time, so Tower can have an agent change it like any other file:
  - what is under `## Agents` goes to every agent with its ticket
  - what is under `## Models` says which model does what. `route` gives it to Claude with the ticket, and Claude picks one of the commands written out in it, such as `claude --model opus --effort high`. Without it the list is `lib/tower/models.md`. No agent starts without a model
  - the rest is for Tower, which reads it when it starts
- What Tower is told is in `lib/tower/tower.md`. What its agents are told is in `lib/tower/dispatch.ts`.
- `logic-dispatch agents` shows from any shell what is running. Agents keep going when Tower is closed.
- Each agent's full output is in `~/.local/state/tower/<name>/runs/<ticket>.log`.
- Agents run with every permission prompt turned off, and use up the limits of the account their CLI is signed in to.
- `chirp` keeps each login in `~/.config/chirp/<name>/login.json` and renews it. If something else already signs in to your board, name that command in `~/.config/chirp/config.json`, as in `{ "command": ["my-chirp", "--as", "{login}"] }`. It is called with a method, a path and, for a post, `-` and the JSON body on standard input. Add `"board"`, the board's address, so that agents can have passes.
- If your board is behind something that wants its own headers, put them in a file, one a line, and name it as `"headers"` in the same place.
- `logins` in the settings says which login Tower and each CLI use.
- The first start in a folder asks whether to trust it. Every start asks about development channels, which is how posts reach an open session.
