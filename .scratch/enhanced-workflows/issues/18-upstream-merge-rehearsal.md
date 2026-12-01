# 18: Upstream merge rehearsal and release gates

**What to build:** A maintainer can pull upstream safely and cut a release: a rehearsed merge of `upstream-sync` into `develop` passes all checks, a CI check fails when an upstream skill the bundle depends on changes its contract, and a release is tagged only on a commit that passed every mandatory gate for each supported harness.

**Blocked by:** 15 (`implement-spec-reviewed`: integration checkpoints and partial results), 17 (Antigravity and Cursor packaging, plus compatibility matrix)

**Status:** ready-for-agent

- [ ] A merge rehearsal from a newer upstream preserves ancestry and a clean `upstream-sync` (design T29)
- [ ] Original upstream skills still install and run after the merge, and downstream tests pass (T20)
- [ ] A contract change in a depended-on upstream skill fails CI
- [ ] The release tag points at the tested commit and its notes record the upstream baseline and host capabilities (T30)
