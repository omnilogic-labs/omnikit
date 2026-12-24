# Who does what

For repos whose `.agents/tower.md` has no list of its own. `route` gives it to Claude with a ticket, and Claude picks one of the commands below.

- `claude --model opus --effort xhigh` for complex work: the cause isn't known yet, several parts have to fit together, or it takes judgement, such as how something should look, feel or be built. Also for landing finished branches. When in doubt, this one.
- `claude --model sonnet --effort medium` for grunt work: what to do is already clear and it's easy to see whether it worked, such as going through a list, renaming, moving, tidying or updating docs.

Not used for now:

- Neon (`gemini-4-neon-xhigh`, in `agy`) seems good at code hygiene and refactoring.
