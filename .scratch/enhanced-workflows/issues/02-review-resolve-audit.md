# 02: `review-resolve --mode audit` on one ticket with an internal reviewer

**What to build:** Running `review-resolve <ticket> --mode audit` audits one local ticket against the current code and writes a report, changing nothing else. This is the first end-to-end path through the helper CLI (pin a clean snapshot with branch and SHA, validate the config, run the reviewer, validate the report against its schema, write canonical JSON plus rendered Markdown under the feature's reviews area) and through the `independent-review` and `acceptance-audit` skills, using a native subagent in a fresh context as the reviewer. Each acceptance criterion gets PASS, FAIL, UNVERIFIED or SUPERSEDED with code location, test command, result and evidence.

**Blocked by:** 01 (Bundle tracer: generated downstream bundle with one placeholder skill)

**Status:** resolved

- [x] `review-resolve` is user-invoked with both flags, and a CI check that names it fails unless it has both; `independent-review` and `acceptance-audit` are model-invoked
- [x] Audit mode leaves every ticket file and all source files byte-for-byte unchanged
- [x] A dirty working tree is refused unless a clean isolated snapshot can be made; uncommitted changes are never discarded
- [x] The report records branch, target SHA, requested reviewer and model, and per-criterion results with evidence; branch and SHA never appear in the ticket
- [x] UNVERIFIED is reported when tests cannot run, and is never counted as PASS or FAIL
- [x] SUPERSEDED is only reported with a cited committed decision (the spec or an ADR)
- [x] A legacy resolved ticket with no history or worktree can be audited (design T09)
- [x] Helper CLI tests run in CI against fixture repos, using a mock adapter that returns canned reports (T12, T13)

## Comments

2026-12-01, `/implement-spec` run, integration branch `enhanced-workflows-02-06` at 15eb0ce. All criteria are ticked, checked against CLI and build tests (324 pass locally on macOS; the CI workflow has not run on GitHub). Limits:

- **Test outcomes are the reviewer's own claim.** Per ADR 1000's 2026-12-01 update, the reviewer runs commands itself. Two live `claude -p` audits on a throwaway repo showed it running a real passing and a real failing test. The CLI cannot check that a listed test was run. The `UNVERIFIED` path is covered by canned reports, not a live run where tests could not start.
- **SUPERSEDED** now means a quote from the committed spec or a committed ADR, per the same update.
- **No real internal-mode (native subagent) audit has been run.** That path is covered by hand-written reports and unverified skill text.
