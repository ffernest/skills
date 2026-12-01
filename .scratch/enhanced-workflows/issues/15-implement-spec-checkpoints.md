# 15: `implement-spec-reviewed`: integration checkpoints and partial results

**What to build:** Integration problems between tickets are caught during the run, not only at the end. At the configured frequency (after tickets above a dependant-count threshold, every N merges, or end only) and always as the final spec gate, the orchestrator audits every resolved ticket plus spec-wide requirements on one snapshot. A checkpoint that reopens an earlier ticket pauses its dependants and repairs it through the same gate. Every run, complete or not, ends with a summary of gated, blocked and pending tickets and the next action for each, and a resumed run continues from it without repeating work.

**Blocked by:** 14 (`implement-spec-reviewed`: scheduling with per-ticket gates)

**Status:** ready-for-agent

- [ ] Checkpoints run at the configured frequency, and the final spec gate always runs before the draft PR is marked ready or the spec is reported complete
- [ ] A cross-ticket regression found at a checkpoint reopens the affected ticket, pauses its dependants, and is repaired through the per-ticket gate (design T10, T17)
- [ ] Only worktrees owned by the run and safely integrated are cleaned up; blocked work is preserved
- [ ] An interrupted run resumes from its reports, duplicating no commits or tickets (T19)
- [ ] The partial-run summary lists gated, blocked and pending tickets with next actions
