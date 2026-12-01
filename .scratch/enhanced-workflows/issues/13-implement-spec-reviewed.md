# 13: `implement-spec-reviewed`

**What to build:** Running `implement-spec-reviewed <spec>` implements a whole spec: it loads the ticket graph, detects cycles and missing dependencies, resumes or creates the integration branch, keeps resolved and verified tickets, schedules the frontier in isolated worktrees with fresh implementers, serialises merges and tracker writes, then audits the integrated HEAD and runs change review with bounded remediation before marking the draft PR ready or resolving tickets.

**Blocked by:** 09 (`implement-reviewed`), 12 (`review-resolve-spec --mode repair`)

**Status:** ready-for-agent

- [ ] Cycles and missing dependencies are reported before any work starts
- [ ] Fresh implementer subagents run in separate worktrees, with a fresh context requested explicitly on every host
- [ ] Merges and tracker writes never run concurrently
- [ ] Only worktrees owned by the run and safely integrated are cleaned up; blocked work is preserved
- [ ] A resumed run duplicates no commits or tickets (design T19)
- [ ] No PR is merged automatically
