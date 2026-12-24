---
name: onepassword
description: Read a password, API key, token or SSH key from 1Password, into a file or a variable.
---

```bash
bin/op-secret "op://Vault/Item/field" --out ~/.config/thing/key
bin/op-secret --item "Deploy key" --field "private key" --cache ~/.ssh/deploy_ed25519
```

`bin/op-secret` is in this folder and wraps 1Password's `op`. `--help` lists the options.

- Without `--out` or `--cache` it prints the secret, which puts it in your transcript unless a variable or a pipe takes it. With them it writes a file only you can read. `--cache` skips 1Password if the file is already there.
- It removes the quotes and carriage returns that `op` can leave around a value. An SSH key with those still in it is rejected.
- On WSL the `op` that works is usually Windows' `op.exe`. The Linux one says "No accounts configured". `op-secret` tries each, and `OP_BIN` picks one.
- "Not signed in" means the 1Password app is locked, or Settings > Developer > Integrate with 1Password CLI is off. The first read shows a prompt on that computer's screen, which a person has to accept.
- With no screen, `op` needs `OP_SERVICE_ACCOUNT_TOKEN`, and sees only the vaults that token was given.
- On Windows, run it with Git Bash.
