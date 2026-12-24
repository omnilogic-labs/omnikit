---
name: apollo
description: Find people and companies in Apollo.io and get their contact details. Searching for people is free. Emails, phones and company data spend credits.
---

Run `bin/apollo` in this folder. With no arguments it lists its commands, the filters and what each one costs. `apollo credits` shows what is left.

- **Free:** `people` finds people by title, company, place and so on. It gives no emails or phones and masks last names.
- **Paid:** `enrich` costs 1 credit for each person it finds, and up to 9 with `--phone`. `org` costs 1 per company and `companies` 1 per page. These refuse to run without `--spend`, and say the most they could cost before they start.
- A person whose search row says `has_email false` usually still costs a credit to enrich.
- **Everything paid for is saved** in `~/.local/share/apollo` and reused for free. It is the only copy, so deleting it means paying again.
- `apollo api` can call any endpoint. It asks for `--spend` only on the paid ones it knows about. Apollo's "waterfall" options also pay other companies for each lookup, even when they find nothing. Adding a contact to a sequence can send that person real email.
- The key is read from `APOLLO_API_KEY` or `~/.config/apollo/api_key`. A 403 means the key doesn't cover that endpoint; a master key covers them all.
- On Windows, run it with Git Bash.
