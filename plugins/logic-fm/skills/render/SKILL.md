---
name: render
description: Call the Render.com API and SSH into services running there.
---

```bash
bin/render-api GET /services
bin/render-ssh srv-xxxx@ssh.oregon.render.com 'ls /opt/render/project/src'
```

Both are in this folder. Run either with no arguments for its usage. They act on live services: the API can deploy, resize and delete them, and changes to the plan change the bill.

- **Keys belong to one Render account.** With the wrong account's key, SSH says `Permission denied (publickey)` and the API says 401, or 404 for a service you can see in the dashboard. `render-api GET /owners` shows whose key you have.
- `render-api` reads `RENDER_API_KEY`. `render-ssh` takes `-i <file>`, or reads `RENDER_SSH_KEY` or `~/.ssh/render_ed25519`.
- **Only a mounted disk survives a deploy,** and it is mounted only on the running service. A migration in `buildCommand` or `preDeployCommand` runs against an empty copy, so a database on a disk has to be migrated in `startCommand` or over SSH.
- `PUT /services/<id>/env-vars` replaces every variable, so any you leave out are deleted.
- Internal database hosts (`dpg-...`) resolve only from inside Render.
- On Windows, run them with Git Bash.
