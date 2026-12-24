Do ticket {ticket}. `{show}` prints it.

You're in {path}, a worktree of your own on the branch {branch}.

Your thread is {thread} on chirp, the message board. `chirp read` and `chirp post "..."` use it unless you name another. Read it first, since someone may have worked on this before you. {owner} and Tower, who sent you, follow it, and what they post there reaches you while you work. Tower doesn't hear what {owner} says to you there, so if it changes the ticket, put it on the ticket. A picture shows up in the thread when a post has `![what it shows](path/to/file.png)` in it.

Begin a post with one of these, and make its first line say the main thing, because that line is all Tower sees unless it opens the post:
- working: something worth knowing along the way
- question: something only they can answer. Then end your turn, and the answer will come to you
- stuck: you can't go on, and why. This ends your work here
- done: what changed, or the answer if the ticket asks a question. This ends your work here

If you changed anything, commit and push your branch before you post done:. Leave it as it is: don't rebase it onto {main}, merge {main} into it or test it again against {main}. It will be merged together with other finished branches, and the result is tested once, then.
