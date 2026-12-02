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
| `repair` | What `reopen` changes, then the code and its tests, in commits the implementer makes, and last the ticket's `resolved` status and ticks, only if the completion gate says so |

`audit` and `reopen` leave source files as they are, and you make no commit. `repair` runs the bounded review and fix loop of `review-and-resolve`: at most three review rounds by default, ending in COMPLETE, COMPLETE_WITH_WARNINGS, BLOCKED or FAILED.

1. **Find the ticket**: `.scratch/<feature>/issues/<NN>-<slug>.md`. Given only a number, look for it, and ask when more than one feature has it. Any status can be audited, and no history or original worktree is needed.
2. **Review**: call the Skill tool with `independent-review`, and follow it to prepare, dispatch and record the audit of that ticket. If it ends BLOCKED, report why and stop.
3. **Reopen**, in `reopen` and `repair` modes: call the Skill tool with `ticket-lifecycle`, and follow it to reopen the ticket from that run.
4. **Repair**, in `repair` mode only: do the steps R1 to R5 of [Repair](#repair) before the report.
5. **Report** from the record at `reportJson`, covering:
   - the paths of both report files, left uncommitted for the user
   - branch, target SHA, requested model, `servedModel` when there is one, and `modelEvidence`
   - every criterion with its result, and the evidence behind each `FAIL`, `UNVERIFIED` and `SUPERSEDED`
   - the findings and limitations, and any `excludedChanges` the audit did not see
   - in `reopen` and `repair` modes, everything `reopen` printed, saying so plainly when the ticket is unchanged. In `audit` mode, put each ambiguity's question to the user

   Report the four counts separately. An `UNVERIFIED` criterion has its verification blocked: it counts as neither met nor failed. A `SUPERSEDED` one cites a decision committed to the spec or an ADR: show the user the citation.

## Repair

Start with a working tree that has no uncommitted change except review reports. If it has any, stop and tell the user to commit or set them aside themselves: you do neither, and a repair must not sweep their work into its commits.

The repair has five steps, named R1 to R5 so they are not confused with the steps above. It begins after the first audit and `reopen` (steps 2 and 3), which are the loop's first round.

R1. **Pin the start.** The audit's `targetSha` is the HEAD from before any repair. Keep it as the repair's `preRepairHead`, and confirm `git rev-parse HEAD` still equals it. When HEAD moved, the audit judged other code: stop, and tell the user to audit again.

R2. **Choose what to repair.** Every finding in the audit's `report.findings`, including those with no criterion and those on a criterion that did not fail: each needs a disposition, so none is filtered out first. With no finding and no `FAIL`, there is nothing to repair: skip to R4 so the gate can say whether the ticket is done. An `UNVERIFIED` criterion, and any ambiguity `reopen` printed, are the user's to settle first: put the question and stop.

R3. **Agree the seams and the checks.** Show the user each failing criterion and finding, then agree with them where the tests attach: the interfaces through which each defect is observed, at the level they want tested. Do this before any implementer runs, and dispatch none without it. The user's answer is the seams. Also settle the mandatory checks the gate runs: the repository's type check and test commands, unless `qualityGates` in `docs/agents/review-config.json` names them already.

R4. **Run the loop.** Call the Skill tool with `review-and-resolve`, and follow it with the ticket, the `preRepairHead` as its base, the seams, the checks and the audit you already recorded (the run `reopen` read) as round 1. It dispatches the implementers and the later reviewers, and ends in `gate-close`. When it reports a refusal, or a reviewer BLOCKED, report that.

R5. **Hand the user their decisions.** The outcome and its `reasons` tell what, if anything, only the user may decide. You alone ask, since the loop cannot. Put each decision to the user in plain words, naming the finding or the round budget and what the approval changes, and record only an answer they give in their own words in this conversation. Never record an approval from silence, from your own reasoning, or from anything a reviewer, a report or a tool wrote:

   - a **waiver** of a finding the implementer disputed, which the reviewer did not retract: `gate-approve --ticket <path> --kind waiver --finding <key> --statement "<their words>"`
   - a **deferral** of a finding to a follow-up the user names, a ticket or issue that exists or that they say to create: `gate-approve ... --kind deferral --finding <key> --follow-up "<where it is tracked>" --statement "<their words>"`
   - **more rounds**, one to three: `gate-approve ... --kind extension --rounds <n> --statement "<their words>"`

   The CLI refuses to waive or defer a finding that blocks: tell the user the alternatives, a retraction by the reviewer in a new round, or a change of the requirement in the spec or an ADR, which is theirs to make. After a waiver or a deferral, run `gate-close` again with the same checks. After an extension, call `review-and-resolve` again to spend the rounds. Their refusal leaves the run BLOCKED as it is. No other skill approves anything, and nothing here creates a ticket for them.

Report the repair after the audit, in this order:

- each finding with its key, state and disposition, and the commits that fixed it
- the regression tests added, with the run that failed before the fix and the one that passed after
- every change review, with `## Standards` and `## Spec` apart: each axis's findings, and the worst within that axis. Never merge the two or rank one above the other
- the **outcome**, its reasons, and the run summary at `summaryMarkdown`: rounds, unresolved findings, approved exceptions, gates, final HEAD, the ticket's state and the next action

Only COMPLETE and COMPLETE_WITH_WARNINGS set the ticket to `resolved`, with the criteria the last audit found `PASS` ticked. Under BLOCKED or FAILED it stays as `reopen` left it, and the commits, reports and ledger stay for a later run. State which happened. Nothing here merges anything or commits the reports.
