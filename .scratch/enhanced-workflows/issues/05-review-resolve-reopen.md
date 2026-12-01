# 05: `review-resolve --mode reopen`

**What to build:** Running `review-resolve <ticket>` (reopen is the default mode) audits the ticket and, only for demonstrated defects, reopens it: the native status goes back to `ready-for-agent` and only the criteria shown to fail are unticked. `ticket-lifecycle` reads and writes the status line in both plain and bold forms and leaves every other byte of the ticket untouched.

**Blocked by:** 02 (`review-resolve --mode audit` on one ticket with an internal reviewer)

**Status:** resolved

- [x] A resolved ticket with a FAIL criterion is set to `ready-for-agent` with only that criterion unticked; the rest of the file is unchanged (design T14)
- [x] A ticket with no defects keeps its resolved status
- [x] An open ticket is never closed by reopen mode
- [x] Ambiguous requirements set `needs-info`
- [x] A resolved ticket whose only problems are UNVERIFIED criteria keeps its status and the report says verification is blocked (T12)
- [x] A requirement replaced by an approved, cited decision does not trigger a reopen (T11)
- [x] Both status line forms are covered by helper CLI tests
