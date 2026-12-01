# 06: Stale audits rejected before any status change

**What to build:** Audit results cannot drive a status change if the code or requirements moved after the audit. Concurrent reviewers in one run all examine the same pinned snapshot, report writes are atomic and locked, and the helper CLI rechecks HEAD and requirement content hashes immediately before any ticket mutation.

**Blocked by:** 05 (`review-resolve --mode reopen`)

**Status:** ready-for-agent

- [ ] Concurrent audit reviewers in one run examine the same pinned snapshot (design T18)
- [ ] If HEAD moves or a ticket or spec changes between audit and mutation, the results are invalidated and no ticket is changed
- [ ] Two concurrent report writes never corrupt each other
- [ ] Each case is covered by helper CLI tests
