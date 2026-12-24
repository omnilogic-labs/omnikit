# Omnikit

Command-line tools for coding agents. Claude Code, Codex, Antigravity (`agy`) and GitHub Copilot CLI all read the same folder for each tool, `plugins/logic-fm/skills/<name>`: a short note in `SKILL.md`, with any scripts beside it. The commands that go on `PATH` are in `plugins/logic-fm/bin`.

- `apollo`: find people and companies in Apollo.io. Spends credits.
- `artistic-vision`: the `art` command, for making, editing and processing images. Some commands call Gemini and cost money.
- `logic-browser`: drive a headless Chrome. It can fill in a password without printing it.
- `logic-delegate`: run Claude, Codex, Antigravity or Copilot on a written brief, here or over SSH.
- `onepassword`: read secrets from 1Password into a file or a variable.
- `questionnaire`: turn a list of decisions into a page Mike can answer.
- `render`: the Render.com API, and SSH into services there.
- `tower`: the `logic-tower` command, for an agent that files tickets and sends other agents to do them, and the `chirp` command, for reading and posting on your own [chirp](https://github.com/CryogenicPlanet/chirp) board.
- `worktrees`: the `logic-wt` command, for making, landing and removing git worktrees.

## Install

You need [bun](https://bun.sh), and `jq` for some of the scripts.

```bash
git clone https://github.com/omnilogic-labs/omnikit.git
cd omnikit
bash install.sh
logic-browser install # downloads Chrome
```

`install.sh` installs the Claude Code plugin and links the skills and commands into the other tools it finds. It is safe to run again, and it removes links to things this repo no longer has.

Everything it installs points at the clone. An edit there, or a `git pull`, reaches every agent on the machine: the commands at once, the notes when a session starts. Run `install.sh` again after adding, renaming or removing a skill or command.

On Windows, run it from Git Bash with Developer Mode on, which lets it make real links. The scripts themselves also need Git Bash: started straight from PowerShell, one without a `.cmd` opens an "Open with" dialog and hangs.

## Tests

```bash
bun install
bun test tests
```

They use no credits and need no keys.
