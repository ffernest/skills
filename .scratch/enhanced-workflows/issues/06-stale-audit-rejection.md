# 06: Stale audits rejected before any status change

**What to build:** Audit results cannot drive a status change if the code or requirements moved after the audit. Concurrent reviewers in one run all examine the same pinned snapshot, report writes are atomic and locked, and the helper CLI rechecks HEAD and requirement content hashes immediately before any ticket mutation.

**Blocked by:** 05 (`review-resolve --mode reopen`)

**Status:** resolved

- [x] Concurrent audit reviewers in one run examine the same pinned snapshot (design T18)
- [x] If HEAD moves or a ticket or spec changes between audit and mutation, the results are invalidated and no ticket is changed
- [x] Two concurrent report writes never corrupt each other
- [x] Each case is covered by helper CLI tests
