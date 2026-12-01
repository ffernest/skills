---
name: review-resolve
description: Audit one ticket against the current code with an independent reviewer, and reopen it if the audit shows a defect.
argument-hint: "<ticket> [--mode audit|reopen]"
disable-model-invocation: true
---

`review-resolve <ticket> [--mode audit|reopen|repair]`

| Mode | What it may change |
|---|---|
| `reopen` (default) | Reports, then the ticket's status and checkboxes |
| `audit` | Reports only |
| `repair` | Not built yet. Say so and offer reopen or audit, and run one only on the user's yes. The code stays as it is: repair has no manual stand-in |

Both modes leave source files as they are, and you make no commit.

An audit **writes reports only**. In `audit` mode every ticket file stays byte for byte as it is.

1. **Find the ticket**: `.scratch/<feature>/issues/<NN>-<slug>.md`. Given only a number, look for it, and ask when more than one feature has it. Any status can be audited, and no history or original worktree is needed.
2. **Review**: call the Skill tool with `independent-review`, and follow it to prepare, dispatch and record the audit of that ticket. If it ends BLOCKED, report why and stop.
3. **Reopen**, in `reopen` mode only: call the Skill tool with `ticket-lifecycle`, and follow it to reopen the ticket from that run.
4. **Report** from the record at `reportJson`, covering:
   - the paths of both report files, left uncommitted for the user
   - branch, target SHA, requested model, `servedModel` when there is one, and `modelEvidence`
   - every criterion with its result, and the evidence behind each `FAIL`, `UNVERIFIED` and `SUPERSEDED`
   - the findings and limitations, and any `excludedChanges` the audit did not see
   - in `reopen` mode, everything `reopen` printed, saying so plainly when the ticket is unchanged. In `audit` mode, put each ambiguity's question to the user

   Report the four counts separately. An `UNVERIFIED` criterion has its verification blocked: it counts as neither met nor failed. A `SUPERSEDED` one rests on the reviewer's reading that the cited decision was approved, so show the user the citation to confirm.
