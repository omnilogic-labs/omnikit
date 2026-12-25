---
name: tower
description: The logic-tower command. Starts Tower, a Claude session that files tickets, sends agents to do them in worktrees, and can do nothing else.
---

Tower and its agents talk on [chirp](https://github.com/CryogenicPlanet/chirp), a message board you host yourself. Sign this machine in to yours once for each name that posts, and approve it in the browser:

```bash
chirp join https://chirp.example.com --as claude # Tower and Claude agents
chirp join https://chirp.example.com --as agy    # Antigravity agents
```

`logic-tower addon` puts Tower's add-on on your board, using a login that has the `fs` scope. Each agent then posts under a name of its own, such as `game-12`, and only in its project's threads. The board notes which posts it has read, too. Without it, agents share their CLI's login. It prints the one setting to change on the board's machine. Its source is `lib/tower/board-addon/`: add a file there and run the command again to update the board.

`logic-tower` starts Tower in the repo you are in. It needs `~/.config/tower/<name>.json`:

```json
{ "repo": "~/code/game", "topic": "game/tickets", "owner": "Sam" }
```

Everything but `repo`, `name`, `names` and `logins` can go in the repo instead, in `.agents/tower/settings.json`, and then counts on every machine that doesn't say otherwise itself. That includes how many agents run at once: `"lanes": { "task": 5, "landing": 1 }`. Tower can have an agent change it like any other file. It is read from the main checkout each time, except that a new `topic` or tool counts from Tower's next start. It also names commands that Tower runs, so start Tower only in repos you trust.

- `topic` is where its agents' threads go on chirp. It hears posts there and on its own page, `@tower`, and every mention of `@tower`. In an agent's thread it hears only the agent, so you can talk to the agent there without Tower stepping in. When a Claude agent has finished, writing in its thread brings it back with what it remembers, whether or not a lane is free. If its worktree is gone, it gets a new one from the `claim` command in the settings. That takes Tower being open.
- Its only tools are commands, one each: `tickets`, `chirp`, `wt`, `route`, `claude`, `agy`, `land` and `agents`. `tools` in the settings swaps a command for another or, with `null`, takes it away. `lib/tower/settings.ts` has the other settings and their defaults.
- It runs in `tmux`, so it keeps going when you close the window, and `logic-tower` brings it back. `/exit` ends it, and its agents carry on. Each start is a new session, which is told what is running, the last posts and what it missed. Claude's own `/background` is turned off in it: that reopens the session without Tower's limits, and deaf to posts.
- Tower doesn't read tickets itself, so that they don't fill its context. `tickets` takes a request in plain words and starts a Claude that has `gh`, can read chirp, and answers in a line or two. `logic-tickets "<request>"` does the same from a shell. Every request and answer is in `~/.local/state/tower/<name>/tickets.log`.
- Each role has its prompt in `lib/tower/roles/`, and a repo adds to it with a file of the same name in `.agents/tower/`. That is read from the main checkout each time, so Tower can have an agent change it like any other file:
  - `tower.md` for Tower, which reads it when it starts
  - `tickets.md` for whoever looks after the tickets
  - `worker.md` for an agent on a ticket, and `back.md` for one that comes back to it
  - `lander.md` for an agent that merges finished tickets
  - `router.md` for which model does what. `route` gives it to Claude with the ticket, and Claude picks one of the commands written out in it, such as `claude --model opus --effort high`. If it has any, they take the place of the ones in `lib/tower/roles/models.md`. No agent starts without a model
- A ticket's thread gets the ticket's title as its description and the ticket's address as `link` in its metadata. `about` in the settings is the command that prints them.
- What an agent is told is posted in its thread when it starts, marked `prompt` in its metadata. `chirp read` leaves that out. The thread's own metadata has `agent`: its model, effort, machine, worktree, how it stands, and the number of that post. A board shows these at the top of the thread only if its own interface has been changed to.
- `![what it shows](path/to/file.png)` in a `chirp post` puts the picture on the board, using a login that has the `fs` scope. `chirp show <number> --pictures` saves a post's pictures. A board shows them as links unless its own interface has been changed to show them.
- `logic-dispatch agents` shows from any shell what is running. Agents keep going when Tower is closed.
- Each agent's full output is in `~/.local/state/tower/<name>/runs/<ticket>.log`.
- Agents run with every permission prompt turned off, and use up the limits of the account their CLI is signed in to.
- `chirp` keeps each login in `~/.config/chirp/<name>/login.json` and renews it. If something else already signs in to your board, name that command in `~/.config/chirp/config.json`, as in `{ "command": ["my-chirp", "--as", "{login}"] }`. It is called with a method, a path and, for a post, `-` and the JSON body on standard input. Add `"board"`, the board's address, so that agents can have passes.
- If your board is behind something that wants its own headers, put them in a file, one a line, and name it as `"headers"` in the same place.
- `logins` in the settings says which login Tower and each CLI use.
- Towers on several machines can work on one repo. Sign each machine in to chirp under the same name, and give each Tower a name of its own in its settings, as in `"names": ["desk"]`. `@tower` then reaches one of them: the one that was last talking there, or, if that one is closed, whichever is open. `@tower/desk` reaches only that one, and so does a topic called `@tower/desk`. They talk to each other in `towers`, next to your project's other topics, and note there which of them has what you said. More names after the first are ones it had before, such as an old login. What it claimed under those is still its own.
- A Tower claims a ticket with a post in its thread before it starts an agent, and the first claim on the board counts. It doesn't hear the other's agents, or what is said in the other's threads, unless it is mentioned by its own name. One agent can take several tickets, as in `claude 12,13`, and then each is claimed. The claim stands until `agents leave <ticket>`, or until another Tower takes it over with `agents take <ticket>`, which is for when the machine that has it is off.
- On Windows it needs Git for Windows and `winget install marlocarlo.psmux`, which gives it `tmux`. Without tmux it stops with its window.
- If it runs from a clone of omnikit, it updates that clone when it starts and every ten minutes while it is open, as long as Git can do that without touching what you changed. `"update": false` in the settings turns that off. Tools and new agents use the new version straight away, and Tower itself does from its next start.
- The first start in a folder asks whether to trust it. Every start asks about development channels, which is how posts reach an open session.
