# 07: `review-resolve --mode repair`, single round

**What to build:** Running `review-resolve <ticket> --mode repair` reopens a defective ticket and repairs it in one round: the developer agrees the test seams up front, `resolve-review` validates the findings and fixes accepted ones with TDD (a regression test that fails first), commits the fixes separately, then `independent-review` runs the two-axis change review (Standards and Spec, re-implemented against our report contract with stable IDs, axes never merged or re-ranked) on the repair diff from the HEAD captured before the repair, and the acceptance audit runs again.

**Blocked by:** 04 (External `claude -p` reviewer with model verification), 06 (Stale audits rejected before any status change)

**Status:** ready-for-agent

- [ ] Seams are agreed with the developer before any implementer runs, and implementers receive them
- [ ] A behavioural defect gets a regression test that fails before the fix and passes after (design T05)
- [ ] The change review covers the cumulative repair diff from the pre-repair HEAD, with STD- and SPEC- IDs (T15)
- [ ] An empty repair diff is reported as no change review, and the audit still runs
- [ ] Findings are accepted, disputed with evidence, deferred with a proposed follow-up, or escalated; none are dismissed silently
- [ ] Reviewers never edit code; only the implementer does
