# 04: External `claude -p` reviewer with model verification

**What to build:** A developer can configure the external CLI reviewer mode with `claude -p`, and audits run through it non-interactively with no manual handoff. The adapter passes a full model ID, enforces the report schema, denies write tools and subagents, disables session persistence, runs under a timeout in an isolated copy, and checks the served model reported by the host against the configured one.

**Blocked by:** 03 (Reviewer failures fail closed as BLOCKED)

**Status:** resolved

- [x] An audit run through the `claude -p` adapter produces a schema-valid report with no human handoff (design T02)
- [x] The report records the served model from the host's own usage data (T01)
- [x] A report whose served model differs from the configured model is rejected and the run ends BLOCKED
- [x] Model aliases are refused in config; only full model IDs are accepted
- [x] The file-editing tools and the subagent tool are denied to the reviewer, which runs commands only in its isolated snapshot
- [x] Private code is only sent once the adapter is authorised in config
- [x] A report holding a credential of a well-known format is rejected and not kept; other secrets are not detected

## Comments

2026-12-01, `/implement-spec` run, integration branch `enhanced-workflows-02-06` at 15eb0ce. All criteria are ticked, checked against CLI tests (324 pass locally on macOS; the CI workflow has not run on GitHub) and live `claude -p` runs on throwaway repos. Limits:

- **Served-model mismatch rejection** is proven with a fake `claude` only. `host-verified` means the host's usage data lists only the requested ID, not which dated version ran.
- **The reviewer has a shell** (ADR 1000, 2026-12-01 update). The check catches changes to the source repository and the snapshot's tracked files. It cannot see writes elsewhere, network use or reads outside the snapshot. The live runs showed only npm debug logs written outside it. The four denied tools were live-tested in earlier runs; the last round live-tested only the shell.
- **Secret scan** covers well-known key formats only, by the user's decision.
- The reviewer still runs the user's hooks and plugins and the user's permission rules apply.
