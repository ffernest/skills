# 10: External `codex exec` reviewer

**What to build:** A developer can configure `codex exec` as the external reviewer, so that a non-Claude model can review. The adapter runs in a read-only sandbox, ephemeral, with the report schema enforced, under the same contract and failure handling as the other adapters, and records the model as requested but unverified.

**Blocked by:** 03 (Reviewer failures fail closed as BLOCKED)

**Status:** ready-for-agent

- [ ] An audit run through `codex exec` produces a schema-valid report non-interactively (design T02)
- [ ] The read-only sandbox is used and a source-tree change still rejects the report
- [ ] The report states the model as requested, unverified
- [ ] Failures end BLOCKED exactly as with the other adapters
