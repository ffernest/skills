# 14: `implement-spec-reviewed`: scheduling with per-ticket gates

**What to build:** Running `implement-spec-reviewed <spec>` with a valid run plan implements the spec unattended, and no ticket is ever built on unreviewed work. Fresh implementers run in isolated worktrees with their ticket's confirmed seams. After each merge, the orchestrator records the integration HEAD before and after the merge in the run reports and runs that ticket's gate (change review of its merged diff, acceptance audit, bounded remediation) on the merged HEAD. Only a passing gate resolves the ticket and unblocks its dependants. Gates run while independent tickets keep implementing; a BLOCKED gate pauses only its own transitive dependants.

**Blocked by:** 12 (`review-resolve-spec --mode repair`), 13 (`implement-spec-reviewed`: pre-flight and run plan)

**Status:** ready-for-agent

- [ ] A ticket enters the frontier only when every blocker has passed its gate
- [ ] Each gate reviews only that ticket's merged diff, from the integration HEAD recorded before its merge, and audits its criteria against the merged HEAD
- [ ] A gate ending BLOCKED pauses that ticket's transitive dependants while unrelated tickets continue
- [ ] Fresh implementer subagents run in separate worktrees, with a fresh context requested explicitly on every host
- [ ] Merges and tracker writes never run concurrently
- [ ] A decision that surfaces mid-run blocks its ticket instead of being guessed
- [ ] Frontier computation under gate results is covered by helper CLI tests
- [ ] No PR is merged automatically
