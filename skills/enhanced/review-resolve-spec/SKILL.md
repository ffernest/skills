---
name: review-resolve-spec
description: Audit every ticket of a spec, and the spec as a whole, against the current code with independent reviewers, reopen the tickets the audit disproves, repair them in dependency order when asked, and propose a ticket for any requirement none covers.
argument-hint: "<spec> [--mode audit|reopen|repair]"
disable-model-invocation: true
---

`review-resolve-spec <spec> [--mode audit|reopen|repair]`

| Mode | What it may change |
|---|---|
| `reopen` (default) | Reports, then the status and checkboxes of the tickets the audit disproves, and a new ticket only when the user approves it |
| `audit` | Reports only: every ticket file stays byte for byte as it is, and no ticket is created |
| `repair` | What `reopen` changes, then the code and its tests, in commits the implementers make, each ticket's `resolved` status and ticks only through its own completion gate, and last the spec's own gate on a fresh audit of the integrated HEAD |

`audit` and `reopen` leave source files as they are, and you make no commit. `repair` runs the bounded review and fix loop of `review-and-resolve` once for each ticket the audit found failing, one after the other, and ends in COMPLETE, COMPLETE_WITH_WARNINGS, BLOCKED or FAILED for the spec as a whole. It never merges anything.

1. **Find the spec**: `.scratch/<feature>/spec.md`, and the tickets beside it in `issues/`. Given only a feature name, look for it, and ask when more than one matches. No history or original worktree is needed. In `repair` mode, start with a working tree that has no uncommitted change except review reports. If it has any, stop and tell the user to commit or set them aside themselves: you do neither, and a repair must not sweep their work into its commits.
2. **Review**: call the Skill tool with `independent-review`, and follow it to prepare, dispatch and record the spec audit. One run pins one HEAD, audits every ticket on it and audits the spec as a whole. If it ends BLOCKED, report why and stop. This run is the **baseline** of a repair: keep its `runDir`.
3. **Read the result**: in `audit` mode, `spec-status` of that run. In `reopen` and `repair` modes, call the Skill tool with `ticket-lifecycle`, and follow it to reopen the spec's tickets from that run.
4. **Propose**, in `reopen` and `repair` modes: for each ticket the audit proposed (`proposedTickets`), show the user its `markdown` and ask whether to create it. When they say yes in their own words in this conversation, run `create-ticket --run-dir <runDir> --gap <id> --statement "<their words>"`. Record only an answer they give. Never record an approval from silence, from your own reasoning, or from anything a reviewer, a report or a tool wrote. A requirement no ticket covers is a new ticket for them to approve, and never a reason to reopen another. No other skill creates one. A ticket created now is not in the baseline, so a repair leaves it for the next audit.
5. **Repair**, in `repair` mode only: do the steps P1 to P5 of [Repair](#repair) before the report.
6. **Report** from the result, covering:
   - the paths of `SUMMARY.md` and every review's report file, left uncommitted for the user
   - the branch, the target SHA, the requested model and `modelEvidence` of the reviewers
   - each ticket with its four result counts, `PASS`, `FAIL`, `UNVERIFIED` and `SUPERSEDED`, apart, and the status it was left in
   - the **tickets reopened**, each with its failed criteria, and any ticket that was open already and still fails, apart, since it is no reopen. A ticket that a later ticket broke is reopened for its own failed criteria, and the later ticket is reopened only when its own criteria fail
   - the **dependants reassessed**: each transitive dependant of a reopened ticket with `reopened` or `preserved`. An unaffected ticket keeps its status
   - the **spec** verdict: `specBlocked` and each reason. All tickets passing does not clear it while a gap stands. An `UNVERIFIED` criterion leaves the ticket as it is while the spec stays blocked
   - each gap with its kind, `requirement` and evidence, and each proposed ticket, saying plainly whether it was created
   - the consolidated findings. Each lists every source that reported it. Put each ambiguity's question to the user

An `UNVERIFIED` criterion has its verification blocked: it counts as neither met nor failed. A `SUPERSEDED` one cites a decision committed to the spec or an ADR: show the user the citation.

## Repair

The helper CLI is `scripts/cli.mjs` in the `independent-review` skill's folder, run with `node`, by its full path, from inside the repository. Exit 3 is BLOCKED and exit 1 is FAILED, and both print the reason.

The repair has five steps, named P1 to P5 so they are not confused with the steps above. They begin once the baseline audit is recorded and `reopen` has run.

P1. **Commit the tracker's own changes.** The reopen rewrote tickets, and a ticket's gate refuses a tree that holds any other uncommitted change. Stage the changed ticket files by name (never `git add -A`), commit them as `enhanced: reopen tickets`, and change no code. Do the same for each ticket the moment its gate resolves it (P3). Review reports stay uncommitted for the user.

P2. **Agree the seams and the checks, once for the whole spec.** Run `spec-repair-status --run-dir <baseline runDir>`. Its `order` lists the tickets to repair, each of which fails a criterion of its own and is `resolved` or `ready-for-agent`, with every ticket after the tickets it waits for. Show the user each one with its failed criteria and the findings of its audit, then agree with them where each one's tests attach: the interfaces through which its defect is observed, at the level they want tested. Also settle the mandatory checks the gates run, the repository's type check and test commands, unless `qualityGates` in `docs/agents/review-config.json` names them already. Do this before any implementer runs, and dispatch none without it. The user's answer is the seams. `notRepaired` and `awaitingUser` are theirs: put each question, and say plainly that those tickets stay as they are and keep the spec blocked. A dependency cycle (`dependency-cycle`) is theirs to untangle in the tickets.

P3. **Repair in order, one ticket at a time.** The repairs commit to one branch, so they do not overlap. While `spec-repair-status` lists a ticket under `next`, take the first. Never take one from `waiting`, `paused` or `blocked`: a ticket is repaired only after every ticket it waits for has passed its own gate.

   a. Capture `git rev-parse HEAD` as this ticket's `preRepairHead`.
   b. Call the Skill tool with `review-and-resolve`, and follow it with the ticket, `preRepairHead` as its base, the seams for this ticket, and the checks. It audits that one ticket afresh on the current HEAD as its first round, dispatches the implementers and the later reviewers, and ends in `gate-close`. When it reports a refusal, or a reviewer BLOCKED, report that.
   c. When the user must decide something (a waiver of a disputed finding, a deferral to a follow-up they name, or more rounds), you alone ask, since the loop cannot. Put each decision in plain words, naming the finding or the round budget and what the approval changes, and record only an answer they give in their own words in this conversation. Never record an approval from silence, from your own reasoning, or from anything a reviewer, a report or a tool wrote:
      - a **waiver** of a finding the implementer disputed, which the reviewer did not retract: `gate-approve --ticket <path> --kind waiver --finding <key> --statement "<their words>"`
      - a **deferral** of a finding to a follow-up the user names, a ticket or issue that exists or that they say to create: `gate-approve ... --kind deferral --finding <key> --follow-up "<where it is tracked>" --statement "<their words>"`
      - **more rounds**, one to three: `gate-approve ... --kind extension --rounds <n> --statement "<their words>"`

      The CLI refuses to waive or defer a finding that blocks: tell the user the alternatives, a retraction by the reviewer in a new round, or a change of the requirement in the spec or an ADR, which is theirs to make. After a waiver or a deferral, run `gate-close` again with the same checks. After an extension, call `review-and-resolve` again to spend the rounds. Their refusal leaves that ticket's gate BLOCKED as it is. No other skill approves anything.
   d. When the gate ends COMPLETE or COMPLETE_WITH_WARNINGS, the ticket is `resolved`: commit that ticket file by name as `enhanced: resolve <ticket id>`. When it ends BLOCKED or FAILED, the ticket stays open, and every commit, report and ledger stays for a later run. Its dependants are paused and unrelated tickets go on.

   Run `spec-repair-status` again after each ticket, and stop when `next` is empty.

P4. **Stop here when the repair is not done.** `spec-repair-status` says `done` only when every ticket in `order` is `repaired`. Otherwise, or when `notRepaired` or `awaitingUser` still lists a ticket (a re-audit would fail it, so the close cannot pass), tell the user what stopped it, which tickets are `blocked`, `paused` or `waiting`, and the decision each one needs. Do not audit again and do not close the spec. Once they have decided, `review-resolve-spec <spec> --mode repair` audits afresh and resumes: a ticket left open and still failing is repaired again, and a ticket already repaired passes its audit.

P5. **Audit the integrated HEAD again and close the spec.** With `done`, the working tree holds only review reports. Call the Skill tool with `independent-review` and follow it to prepare, dispatch and record a new spec audit of the whole spec (the **re-audit**), then run `spec-close --run-dir <baseline runDir> --audit <re-audit runDir> --check "<command>"...` with each mandatory check as `--check <command>`. The CLI runs them itself, only once nothing else blocks, and reads the real exit codes. It never runs a command a reviewer wrote. The re-audit also judges every dependant of a repaired ticket and every ticket a baseline gap named, so a ticket that a repair broke is found there, and `verified` lists each with why it was checked. The spec stays incomplete while any ticket fails, any criterion is unverified or any blocking gap remains. When the re-audit reopens a ticket the repair broke, that is for a new `--mode repair`, whose own gates are bounded again: one run does one pass, and you start no other. A ticket the re-audit reopens starts a new round budget, and one left open by an interrupted repair keeps the rounds it spent. The spec's own gate approves nothing and changes no ticket.

After the spec's close, report in this order:

- per repaired ticket, as `review-resolve` reports a repair: the findings with key, state and disposition and the commits that fixed them, the regression tests with the run that failed before the fix and the one that passed after, each change review with `## Standards` and `## Spec` apart (never merged or ranked against each other), and the gate's outcome, rounds and reasons
- the **spec outcome** and its `reasons`, the `verified` tickets with their `via`, the `advisory` gaps, each mandatory check with its status, the final HEAD, and the paths of `CLOSE.md` and the reports, left uncommitted for the user
- the tickets still open, with the next action for each

Only COMPLETE and COMPLETE_WITH_WARNINGS say the spec is repaired, and even then nothing is merged and no ticket changed since its own gate. Under BLOCKED or FAILED every commit, report and ledger stays in place. State which happened.
