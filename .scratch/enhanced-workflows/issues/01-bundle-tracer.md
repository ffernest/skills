# 01: Bundle tracer: generated downstream bundle with one placeholder skill

**What to build:** A build step turns this repo into a self-contained downstream bundle under the `enhanced-engineering-skills` identity: real copied files (no symlinks) of the upstream promoted skills plus a new `enhanced` bucket, with downstream-owned Claude Code and Codex marketplace metadata. The bucket holds one trivial user-invoked placeholder skill. Installing the bundle into an isolated home in Claude Code and Codex shows the placeholder and the upstream skills, each once. Decides which ref carries the bundle (a `dist` branch or release tags) so that generated root manifests never sit on a branch that merges `upstream-sync`, and records the decision as an update to ADR 1000.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] The bundle ref decision is recorded in ADR 1000 with its reason
- [x] The build produces a bundle of real files whose skill set is exactly the upstream promoted skills plus the `enhanced` bucket
- [x] The placeholder skill carries both `disable-model-invocation: true` and `policy.allow_implicit_invocation: false`, and a check fails the build when any user-invoked skill lacks either flag
- [x] `claude plugin validate --strict` passes on the generated bundle
- [x] An install into an isolated home and config directory loads the bundle in Claude Code and in Codex, with no skill listed twice and the user-invoked placeholder hidden from the model
- [x] No upstream-owned file differs from `upstream-sync`
- [x] CI runs the build, the validation and the existing frontmatter check
