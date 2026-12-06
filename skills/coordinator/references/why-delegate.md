# Why one delegate per task and one review per wave

One agent that builds and runs real checks itself does better than a split build and verify loop. An independent
reviewer with fresh context still catches what self-grading misses, so it runs once at the end of each wave and
milestone and checks against the spec.

- Huang et al., ICLR 2024 (https://arxiv.org/abs/2310.01798): self-correction works only with external feedback,
  such as running tests.
- Anthropic, effective harnesses for long-running agents
  (https://anthropic.com/engineering/effective-harnesses-for-long-running-agents): self-testing "dramatically
  improved performance".
- Cognition, Apr 2026 (https://cognition.com/blog/multi-agents-working): only one agent writes the code.
- Kim et al., Dec 2025 (https://arxiv.org/abs/2512.08296): multi-agent setups hurt on sequential, tool-heavy work.
- Kenton et al. 2024 (https://arxiv.org/abs/2407.04622): a weaker judge of a stronger model is unreliable unless it
  runs objective checks.
- FormalJudge 2026 (https://arxiv.org/abs/2602.11136): the same finding; a judge is reliable when it runs objective
  checks.
- Anthropic, harness design for long-running apps, Mar 2026
  (https://www.anthropic.com/engineering/harness-design-long-running-apps): self-grading "reliably skews positive";
  a skeptical separate reviewer helps, and per-sprint review cost about 20 times more, so review once at the end.
- Claude Code best practices (https://code.claude.com/docs/en/best-practices): a fresh-context reviewer helps;
  a reviewer told to find problems always finds something, so it checks against the spec.
