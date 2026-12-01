---
name: review-resolve
description: Audit one ticket against the current code, with an independent reviewer. Only --mode audit works so far.
argument-hint: "<ticket> --mode audit"
disable-model-invocation: true
---

`review-resolve <ticket> [--mode audit|reopen|repair]`

**Only `audit` is available.** `reopen`, the default, and `repair` are not built yet. When the mode is either of those, including when none is given, say so and offer an audit. Run it only on the user's yes. The ticket and the code stay as they are: those modes have no manual stand-in.

## Audit

An audit **writes reports only**. Every ticket file and source file stays byte for byte as it is, and you make no commit.

1. **Find the ticket**: `.scratch/<feature>/issues/<NN>-<slug>.md`. Given only a number, look for it, and ask when more than one feature has it. Any status can be audited, and no history or original worktree is needed.
2. **Review**: call the Skill tool with `independent-review`, and follow it to prepare, dispatch and record the audit of that ticket. If it ends BLOCKED, report why and stop.
3. **Report** from the record at `reportJson`, covering:
   - the paths of both report files, left uncommitted for the user
   - branch, target SHA, requested model and `modelEvidence`
   - every criterion with its result, and the evidence behind each `FAIL`, `UNVERIFIED` and `SUPERSEDED`
   - the findings and limitations, and any `excludedChanges` the audit did not see

   Report the four counts separately. An `UNVERIFIED` criterion has its verification blocked: it counts as neither met nor failed. A `SUPERSEDED` one rests on the reviewer's reading that the cited decision was approved, so show the user the citation to confirm.
