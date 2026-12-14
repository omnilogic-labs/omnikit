# Cross-platform agent messaging (`omsg` retirement and redesign notes)

`omsg`, along with its Claude hooks (`hooks/register.tsx`), Codex/Antigravity hook installers, and daemon polling machinery, was retired from OmniKit on 2026-12-14.

## Why the v1 design was retired

1. **Per-tool-call hook overhead and fragility:** `omsg hook post-tool` / `pre-invocation` fired on every tool call across hosts, needing fragile Windows Git Bash / MSYS PID workarounds and `omsg.cmd` shims, plus approval prompts in Codex `/hooks`.
2. **Asymmetric wakeups:** Claude Code woke idle sessions inside ~8s via a plugin daemon, Codex wakeups only worked reliably on Linux TUIs, and Antigravity had no live wakeup path, creating inconsistent orchestration semantics.
3. **Single-machine local mailbox only:** Agents running over SSH or across separate workstations could not exchange `omsg` messages directly, while cross-host delegation (`logic-delegate --ssh` and git branches) proved simpler and more reliable.

## Goals for a future redesign

- **Opt-in, zero per-tool hooks:** Avoid injecting scripts into every tool invocation; rely on explicit CLI send/poll commands, native host messaging tools, or an explicit lightweight transport (such as SSH/localhost MCP or HTTP) when cross-platform sessions actually run together.
- **Multi-machine native:** Support cross-host addressing cleanly rather than assuming shared `$LOCALAPPDATA` / `$XDG_STATE_HOME` filesystems.
- **Explicit wake contract:** Document cleanly which runtimes support live message injection versus turn-boundary delivery before shipping.
