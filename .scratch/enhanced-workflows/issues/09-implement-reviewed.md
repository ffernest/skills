# 09: `implement-reviewed`

**What to build:** Running `implement-reviewed <ticket>` implements one ticket end to end: it loads the ticket, spec and any prior reports, checks status and blockers, agrees test seams with the developer, implements missing behaviour with TDD, commits, runs the independent change review plus acceptance audit, remediates within the round budget, and updates the native status only after the gate. On a reopened ticket it inspects existing code and does not redo correct work.

**Blocked by:** 08 (Bounded review rounds and the completion gate)

**Status:** ready-for-agent

- [ ] `implement-reviewed` is user-invoked with both flags, and a CI check that names it fails unless it has both
- [ ] Reviewers run in fresh contexts with the configured model, or the run ends BLOCKED if the host cannot provide that (design T01)
- [ ] An interrupted run resumes from its reports without duplicating commits (T19)
- [ ] The final report lists branch, commits, findings, tests and outcome
- [ ] The skill never calls upstream `implement` or any other user-invoked skill
