# 18: Upstream merge rehearsal and release gates

**What to build:** A maintainer can pull upstream safely and cut a release: a rehearsed merge of `upstream-sync` into `develop` passes all checks, a CI check fails when an upstream skill the bundle depends on changes its contract, and a release is published and tagged only from a commit that passed every mandatory gate for each supported harness. Publishing follows ADR 1000's bundle ref update: one commit per release on the orphan `dist` branch, built from that tested commit and recording its SHA, plus an `enhanced-vX.Y.Z` tag.

**Blocked by:** 15 (`implement-spec-reviewed`: integration checkpoints and partial results), 17 (Antigravity and Cursor packaging, plus compatibility matrix)

**Status:** ready-for-agent

- [ ] A merge rehearsal from a newer upstream preserves ancestry and a clean `upstream-sync` (design T29)
- [ ] Original upstream skills still install and run after the merge, and downstream tests pass (T20)
- [ ] A contract change in a depended-on upstream skill fails CI
- [ ] Publishing adds one build-output commit to `dist` and its `enhanced-vX.Y.Z` tag in one atomic push, and never moves a tag or force-pushes `dist`
- [ ] Each `dist` commit records the SHA of the tested source commit it was built from
- [ ] The release tag points at the `dist` commit built from the tested commit, and its notes record the upstream baseline and host capabilities (T30)
- [ ] After publishing, Claude Code and Codex install from the real `dist` branch and from the release tag
- [ ] After publishing, Cursor installs from the published ref in a disposable workspace (design T23, fresh install)
