# 04: External `claude -p` reviewer with model verification

**What to build:** A developer can configure the external CLI reviewer mode with `claude -p`, and audits run through it non-interactively with no manual handoff. The adapter passes a full model ID, enforces the report schema, denies write tools and subagents, disables session persistence, runs under a timeout in an isolated copy, and checks the served model reported by the host against the configured one.

**Blocked by:** 03 (Reviewer failures fail closed as BLOCKED)

**Status:** ready-for-agent

- [ ] An audit run through the `claude -p` adapter produces a schema-valid report with no human handoff (design T02)
- [ ] The report records the served model from the host's own usage data (T01)
- [ ] A report whose served model differs from the configured model is rejected and the run ends BLOCKED
- [ ] Model aliases are refused in config; only full model IDs are accepted
- [ ] Write tools and the subagent tool are denied to the reviewer
- [ ] Private code is only sent once the adapter is authorised in config
- [ ] No secrets appear in reports or logs
