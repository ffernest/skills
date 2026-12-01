# 04: External `claude -p` reviewer with model verification

**What to build:** A developer can configure the external CLI reviewer mode with `claude -p`, and audits run through it non-interactively with no manual handoff. The adapter passes a full model ID, enforces the report schema, denies write tools and subagents, disables session persistence, runs under a timeout in an isolated copy, and checks the served model reported by the host against the configured one.

**Blocked by:** 03 (Reviewer failures fail closed as BLOCKED)

**Status:** ready-for-agent

- [x] An audit run through the `claude -p` adapter produces a schema-valid report with no human handoff (design T02)
- [x] The report records the served model from the host's own usage data (T01)
- [x] A report whose served model differs from the configured model is rejected and the run ends BLOCKED
- [x] Model aliases are refused in config; only full model IDs are accepted
- [ ] The file-editing tools and the subagent tool are denied to the reviewer, which runs commands only in its isolated snapshot
- [x] Private code is only sent once the adapter is authorised in config
- [ ] A report holding a credential of a well-known format is rejected and not kept; other secrets are not detected

## Comments

2026-12-01, `/implement-spec` run, integration branch `enhanced-workflows-02-06` at 2fbc5c2. The code is merged. Ticked criteria were checked against CLI tests (321 pass locally on macOS; the CI workflow has not run on GitHub) and, for T01, T02 and tool denial, live `claude -p` runs on throwaway repos. Served-model mismatch rejection is proven with a fake `claude` only. The live runs predate the final review fixes except one, on `ticket/review-fixes`.

The ticket stays open on one criterion that needs the user's decision:

- **No secrets in reports or logs:** the scan catches known credential formats and the values of secret environment variables. Other secrets pass, and ticket and spec text is not scanned.
