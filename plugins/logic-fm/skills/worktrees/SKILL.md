---
name: worktrees
description: The logic-wt command. Makes, lists, lands and removes git worktrees, each on its own branch.
---

`logic-wt help` lists the commands and settings. It works from anywhere in the repo, including another worktree.

- `land` rebases the branch and fast-forwards the target to it. If the branch's commits are already on a remote or on the base branch, it makes a merge commit instead, so shared history isn't rewritten. The target has to be checked out somewhere. If there is a conflict it undoes the attempt and nothing moves.
- `remove` refuses a worktree with uncommitted changes. It deletes the branch only if the base branch already has it.
- Files a `provision` command makes count as uncommitted changes unless git ignores them.
- On Windows, run it with Git Bash.
