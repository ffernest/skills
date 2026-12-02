---
name: review-resolve
description: Audit one ticket against the current code with an independent reviewer, reopen it if the audit shows a defect, and repair it when asked.
argument-hint: "<ticket> [--mode audit|reopen|repair]"
disable-model-invocation: true
---

`review-resolve <ticket> [--mode audit|reopen|repair]`

| Mode | What it may change |
|---|---|
| `reopen` (default) | Reports, then the ticket's status and checkboxes |
| `audit` | Reports only: every ticket file stays byte for byte as it is |
| `repair` | What `reopen` changes, then the code and its tests, in commits the implementer makes |

`audit` and `reopen` leave source files as they are, and you make no commit. `repair` is one round: the bounded rounds and the completion gate are not built yet.

1. **Find the ticket**: `.scratch/<feature>/issues/<NN>-<slug>.md`. Given only a number, look for it, and ask when more than one feature has it. Any status can be audited, and no history or original worktree is needed.
2. **Review**: call the Skill tool with `independent-review`, and follow it to prepare, dispatch and record the audit of that ticket. If it ends BLOCKED, report why and stop.
3. **Reopen**, in `reopen` and `repair` modes: call the Skill tool with `ticket-lifecycle`, and follow it to reopen the ticket from that run.
4. **Repair**, in `repair` mode only: do the steps R1 to R8 of [Repair](#repair) before the report.
5. **Report** from the record at `reportJson`, covering:
   - the paths of both report files, left uncommitted for the user
   - branch, target SHA, requested model, `servedModel` when there is one, and `modelEvidence`
   - every criterion with its result, and the evidence behind each `FAIL`, `UNVERIFIED` and `SUPERSEDED`
   - the findings and limitations, and any `excludedChanges` the audit did not see
   - in `reopen` and `repair` modes, everything `reopen` printed, saying so plainly when the ticket is unchanged. In `audit` mode, put each ambiguity's question to the user

   Report the four counts separately. An `UNVERIFIED` criterion has its verification blocked: it counts as neither met nor failed. A `SUPERSEDED` one cites a decision committed to the spec or an ADR: show the user the citation.

## Repair

Start with a working tree that has no uncommitted change except review reports. If it has any, stop and tell the user to commit or set them aside themselves: you do neither, and a repair must not sweep their work into its commits.

The repair has eight steps, named R1 to R8 so they are not confused with the steps above. It begins after the first audit and `reopen` (steps 2 and 3).

R1. **Pin the start.** The audit's `targetSha` is the HEAD from before any repair. Keep it as the repair's `preRepairHead`, and confirm `git rev-parse HEAD` still equals it. When HEAD moved, the audit judged other code: stop, and tell the user to audit again.

R2. **Choose what to repair.** Every finding in the audit's `report.findings`, including those with no criterion and those on a criterion that did not fail: each needs a disposition, so none is filtered out first. With no finding and no `FAIL`, there is nothing to repair: report as for `reopen`, and stop. An `UNVERIFIED` criterion, and any ambiguity `reopen` printed, are the user's to settle first: put the question and stop.

R3. **Agree the seams.** Show the user each failing criterion and finding, then agree with them where the tests attach: the interfaces through which each defect is observed, at the level they want tested. Do this before any implementer runs, and dispatch none without it. The user's answer is the seams.

R4. **Implement.** Dispatch one implementer with a **fresh context window**: in Claude Code a `general-purpose` subagent, which starts empty (a `fork` inherits this conversation), and in Codex `fork_turns: "none"` on a v2 `spawn_agent`, with `fork_context` left out of a v1 call. Its whole prompt is this, with the paths and seams filled in. The reviewers, who edit nothing, are never the implementer:

   > You are the implementer. Call the Skill tool with `resolve-review` and follow it. Ticket: `<ticket path>`. Findings: the `report.findings` in `<reportJson>`. Repair began at `<preRepairHead>`. Agreed test seams, from the user: `<the seams, verbatim>`.

   Only the implementer edits code, tests and commits. You do not, and no reviewer does.

R5. **Check the result.** Take the dispositions from its reply, and check that every finding ID of R2 has exactly one. Send back, with the same prompt, any that has none: a finding with no disposition is dismissed silently. Confirm `git rev-parse HEAD`, and that the tree holds only the ticket and reports as uncommitted. Any other uncommitted path is repair work outside a commit: stop and tell the user, and do not isolate it away. A finding it disputed, deferred or escalated is not dismissed: show the user each with its evidence or question. You waive nothing and create no ticket, since only the user approves either.

R6. **Review the change.** Call the Skill tool with `independent-review`, and follow its change review: `prepare-change --ticket <path> --base <preRepairHead> --cumulative`. The ticket `reopen` changed is uncommitted, so `dirty-tree` lists it: pass `--isolate`, without asking, since R5 has shown it is the only path. The review covers the cumulative repair diff, however many commits it holds. With an empty diff (every finding disputed or deferred, say), report that no change review took place. Never call it a pass.

R7. **Audit again**, with `independent-review` as in step 2 on the repaired HEAD (with `--isolate` for the same reason), then `ticket-lifecycle` to reopen from it. This audit runs even when the diff was empty.

R8. **Report** the repair after the audit, in this order:
   - each audited finding with its disposition, and the commits that fixed it
   - the regression tests added, with the run that failed before the fix and the one that passed after
   - the change review, with `## Standards` and `## Spec` apart: each axis's findings, and the worst within that axis. Never merge the two or rank one above the other. These findings stay `OPEN`: this round neither fixes nor dispositions them, so a blocking one means the repair is not clean
   - the second audit, as in step 5, and what is still `FAIL`, `UNVERIFIED` or open

This is one round. The ticket stays as `reopen` left it: no command here ticks a box or sets `resolved`, and a repaired ticket is not certified. Say so, and say what remains. A further round is another `review-resolve <ticket> --mode repair`, and it is the user's call.
