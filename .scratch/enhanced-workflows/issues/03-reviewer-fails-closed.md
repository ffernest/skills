# 03: Reviewer failures fail closed as BLOCKED

**What to build:** When the configured reviewer cannot produce a valid report, the run stops as BLOCKED with a clear reason instead of continuing or reviewing its own work. The helper CLI runs adapters as processes with an argument array, a timeout and bounded retry for transient failures, and rejects reports that are malformed, have the wrong SHA or axis, miss mandatory fields, or come from a run that changed the source tree.

**Blocked by:** 02 (`review-resolve --mode audit` on one ticket with an internal reviewer)

**Status:** ready-for-agent

- [ ] A timeout, invalid JSON, wrong SHA, wrong axis or missing mandatory field each ends in BLOCKED after bounded retry (design T03)
- [ ] A retry is not counted as a substantive review round
- [ ] A reviewer that modifies source files has its report rejected and the original code preserved (T04)
- [ ] A missing reviewer executable or model ends in BLOCKED even though the skills installed fine (T27)
- [ ] No code path falls back to self-review when the configured reviewer fails
- [ ] Each failure case is covered by a mock-adapter test in CI
