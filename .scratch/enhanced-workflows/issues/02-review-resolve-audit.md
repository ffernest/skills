# 02: `review-resolve --mode audit` on one ticket with an internal reviewer

**What to build:** Running `review-resolve <ticket> --mode audit` audits one local ticket against the current code and writes a report, changing nothing else. This is the first end-to-end path through the helper CLI (pin a clean snapshot with branch and SHA, validate the config, run the reviewer, validate the report against its schema, write canonical JSON plus rendered Markdown under the feature's reviews area) and through the `independent-review` and `acceptance-audit` skills, using a native subagent in a fresh context as the reviewer. Each acceptance criterion gets PASS, FAIL, UNVERIFIED or SUPERSEDED with code location, test command, result and evidence.

**Blocked by:** 01 (Bundle tracer: generated downstream bundle with one placeholder skill)

**Status:** ready-for-agent

- [ ] `review-resolve` is user-invoked with both flags, and a CI check that names it fails unless it has both; `independent-review` and `acceptance-audit` are model-invoked
- [ ] Audit mode leaves every ticket file and all source files byte-for-byte unchanged
- [ ] A dirty working tree is refused unless a clean isolated snapshot can be made; uncommitted changes are never discarded
- [ ] The report records branch, target SHA, requested reviewer and model, and per-criterion results with evidence; branch and SHA never appear in the ticket
- [ ] UNVERIFIED is reported when tests cannot run, and is never counted as PASS or FAIL
- [ ] SUPERSEDED is only reported with a cited approved decision
- [ ] A legacy resolved ticket with no history or worktree can be audited (design T09)
- [ ] Helper CLI tests run in CI against fixture repos, using a mock adapter that returns canned reports (T12, T13)
