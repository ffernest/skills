---
name: implement-spec-reviewed
description: Implement a whole spec unattended after one pre-flight with the developer. Fresh implementers work in isolated worktrees, merges go through one lane, each ticket passes its own review and acceptance gate before anything that waits for it starts, and integration checkpoints and a final spec gate judge the tickets together.
argument-hint: "<spec> [--preflight-only]"
disable-model-invocation: true
---

`implement-spec-reviewed <spec> [--preflight-only]`

A run of a whole spec has three phases: pre-flight, gated scheduling and integration checkpoints, which end in the final spec gate. In pre-flight you interview the developer once, so that nobody is needed later, and you record what they settled in a **run plan**. `--preflight-only` writes the plan and stops. Without it, the run goes on only from a plan that is still valid, and schedules the tickets (step 7) with nobody to ask, audits them together at the planned frequency (step 10) and ends in the final spec gate (step 12).

You never edit a ticket, a report, a ledger or the schedule yourself, and you start no implementer during pre-flight. You push nothing, open no pull request, mark none ready and merge none: no pull request is ever merged by this skill. Only the developer approves a change to the spec or to an ADR: you propose the words, and write them only once they have said yes in this conversation. You approve no waiver, no deferral, no new ticket and no extra review round: the helper has a command for each, and none of them is yours.

This skill never calls upstream `implement-spec` or `implement`, and no user-invoked skill at all, `implement-reviewed` included.

The helper CLI is `scripts/cli.mjs` in the `independent-review` skill's folder. Call the Skill tool with `independent-review` if you do not have its path, and run the CLI with `node`, by its full path, from inside the repository. Exit 3 is BLOCKED and exit 1 is FAILED, and both print the reason.

## 1. Find the spec and check the ticket graph

The spec is `.scratch/<feature>/spec.md`, with its tickets beside it in `issues/`. Given only a feature name, look for it, and ask when more than one matches. State its title.

Run `preflight --spec <path>`. It reads every ticket, resolves each `Blocked by` line to tickets, and lists each ticket with its status, its blockers and its criteria. It refuses, before anything is asked or started:

- `dependency-cycle`: the tickets named in `details` wait for each other, so no order can start them
- `missing-dependency`: a ticket waits for a number that is no ticket of the feature
- `duplicate-ticket-number`: two tickets share a number, so a blocker cannot name one

Each is the developer's to fix in the tickets. Name the tickets and stop. Do not edit them.

## 2. Check the reviewer can run

Call the Skill tool with `independent-review` and follow it for the reviewer config (`docs/agents/review-config.json`). With no config, tell the developer to run `/setup-enhanced-workflows`, and stop: it takes their choices and verifies the reviewer before it writes the config. Then, before any question:

- `internal`: your host's subagent tool must select the configured model and start a **fresh context window** (in Claude Code a `general-purpose` subagent, which starts empty, since a `fork` inherits this conversation, and in Codex `fork_turns: "none"` on a v2 `spawn_agent`). If it cannot, the run is **BLOCKED** now: say which of the two is missing. Do not review your own work instead, and do not choose another model.
- `external-cli`: its program must be on the `PATH`, and its adapter must be in `authorizedAdapters`. Whether it is logged in only shows when the first review runs.

## 3. Find the open decisions

Read the spec and every ticket that is not `resolved` or `wontfix`, with the code each touches. An open decision is anything an unattended implementer would have to guess: an ambiguous requirement, a choice between designs, a ticket that contradicts another, a term the spec never defines, a question a ticket leaves open, or a ticket that is `needs-info` or `ready-for-human`. Put them to the developer together, each in plain words, with your recommendation.

For each one:

- **Settled** by the developer, in their own words. If the answer changes a requirement, show them the exact words you would write into the spec or into an ADR (call the Skill tool with `domain-modeling` for an ADR), and write them only once they approve. A decision that exists only in the run plan binds no later audit, so it is never recorded there alone. Leave the edit uncommitted and tell them to commit it before the run, because a run starts on a tree with no uncommitted change.
- **Blocking**: they cannot or will not settle it now. The ticket it concerns is recorded as blocked, and the run pauses it and everything that waits for it.

Never settle a decision yourself, and never record an answer you were not given.

## 4. Agree the rest, once

In the same conversation, ask for each of these. The developer's answers are the plan, and you agree none yourself:

- **Seams, per ticket**: for every `ready-for-agent` ticket not blocked above, where its tests attach, meaning the interfaces through which its behaviour is observed, at the level they want tested. Suggest them from the ticket and the code, each with one line on what it catches and what it misses. Their words, verbatim, are the ticket's seams.
- **Reviewers authorised to receive the code**: the configured reviewer must be one of them. An adapter is authorised only if `authorizedAdapters` in the reviewer config lists it, and adding it there is theirs to do.
- **Reviewer budget**: the most reviewer runs the whole unattended run may start. Say what a ticket costs (an acceptance audit plus two change reviews each round, up to the round budget) so the number means something.
- **Checkpoint frequency**: how often the run audits every resolved ticket and the spec together. One of `end` (only the final spec gate), `merges` with `every` (after every N merges) or `dependants` with `threshold` (after a ticket that this many tickets wait for).
- **Checks**: the repository's type check and test commands that must pass, unless `qualityGates` in the review config names them already.

## 5. Write the run plan

Write the answers as JSON to a file outside the repository, such as in the scratchpad, and never put a secret in it:

```json
{
  "schemaVersion": 1,
  "tickets": [
    { "ticket": "01-one", "seams": "<their words>" },
    { "ticket": "02-two", "blocked": "<the open question>" }
  ],
  "reviewers": ["internal"],
  "reviewerBudget": 30,
  "checkpoints": { "kind": "merges", "every": 3 },
  "checks": ["npm test"],
  "decisions": [
    { "summary": "<the decision>", "outcome": "settled", "writtenTo": ".agents/adr/0001-x.md", "statement": "<their words>" },
    { "summary": "<the decision>", "outcome": "blocking", "ticket": "02-two" }
  ]
}
```

Every `ready-for-agent` ticket has seams or a block, never both and never neither. A ticket in another open status is recorded as blocked by its status, and a `resolved` or `wontfix` ticket is not listed. A `settled` decision names the spec or an ADR it was written to, and a `blocking` one names a ticket you recorded as blocked.

Run `plan-write --spec <path> --answers <file>`. It writes `.scratch/<feature>/reviews/spec/run-plan.json`, beside the other reports, and leaves every ticket as it was. It carries a hash of the spec and of each ticket's requirements (a ticket's status and ticks are left out of its hash, because a run changes them). When it refuses with `answers-invalid`, each line of `details` is a problem: put it to the developer, correct the answers and run it again. Nothing was written.

## 6. Stop, or go on

Run `plan-check --spec <path>`. It must pass.

- With `--preflight-only`, stop. Report the plan's path, left uncommitted for the developer, each ticket with its seams or its block, the authorised reviewers, the budget, the checkpoint frequency and the checks. Say plainly that no implementer ran and no ticket changed.
- Without it, a plan that is `plan-missing` or `plan-stale` sends you back to step 1: tell the developer what changed (`details` names it) and pre-flight again, since the answers no longer fit. Never run from a stale plan. From a valid plan, go on to step 7.

A spec or ticket the developer edits after pre-flight makes the plan stale, and the run asks again.

## 7. Schedule the tickets, with a gate for each

From here nobody is there to ask. **A decision that is not yours to make is never guessed**: the ticket it concerns is blocked (see step 15) and the run goes on with whatever else it can.

The tree must hold no uncommitted change, apart from reports and the run plan. Commit what pre-flight wrote into the spec or an ADR first, or stop and say so.

The helper keeps the schedule in `.scratch/<feature>/reviews/spec/schedule.json`, and only the helper writes it. What each ticket is doing is derived from the plan, the tickets and their gate ledgers, and `schedule-status --spec <path>` prints it: `frontier` (may start now), `implementing`, `merging`, `gating`, `repairing`, `passed`, `pending`, `paused`, `blocked` (each with `why`), the `lane`, whether a `checkpoint` is due, the state of the `final` gate and whether the run is `complete`. A ticket that a checkpoint disproved is `reopened`, and counts as blocked until its repair passes. **Nothing is started, merged or resolved except through the commands below**, and each refuses what the rules forbid:

- A ticket is on the `frontier` only when every ticket it waits for has **passed its gate**: its gate said COMPLETE or COMPLETE_WITH_WARNINGS and the ticket is `resolved`. A ticket resolved before pre-flight has passed. A ticket resolved any other way is `unverified`, and what waits for it waits on.
- There is **one lane** for the integration branch. A merge takes it, the merged ticket's gate holds it, and that gate's close frees it. A repair (step 11) takes it the same way. Merges, a gate's remediation commits and tracker writes therefore never run at the same time. Implementers work in their own worktrees, outside the lane, so they keep working while a gate runs.
- A gate that ends BLOCKED or FAILED blocks its ticket and **pauses only the tickets that wait for it, directly or through others**. Unrelated tickets go on. A ticket a checkpoint disproved does the same, and an implementer whose ticket waits for it keeps its worktree but is not merged.

Repeat steps 8 to 13, beginning each pass with `schedule-status`, until step 14 says to stop.

## 8. Start implementers

For each ticket in `frontier`, do all of this, and start every one before you spend time on a gate, so that they work while you do:

1. Run `schedule-start --spec <path> --ticket <id> --worktree <a new directory outside the repository>`. It records the base and prints `create` and the seams the developer confirmed. The checks are in the output of `plan-check`.
2. Run `create` (a `git worktree add`) from the integration worktree. The helper never writes git.
3. Dispatch one implementer, in the background, with a **fresh context window**: in Claude Code a `general-purpose` subagent, which starts empty (a `fork` inherits this conversation), and in Codex `fork_turns: "none"` on a v2 `spawn_agent`, with `fork_context` left out of a v1 call. Never the same agent for two tickets, and never a reviewer. Its whole prompt is this, with the paths, seams and checks filled in:

   > You implement one ticket. Work only in the worktree `<path>`: run every command there and edit files only under it. Ticket (read it, never edit it): `<ticket path in the worktree>`. Spec: `<spec path in the worktree>`. Test seams, from the developer, verbatim: `<seams>`. Call the Skill tool with `tdd` and implement each missing behaviour test-first, with tests at those seams only. Inspect the code first and write only what is missing. Run the type check and single test files as you go, and these checks before you finish: `<checks>`. Commit as you go on the branch you are on, naming the paths: never `git add -A`, and never edit a ticket, the spec, an ADR or a report. Push and merge nothing. If a requirement is ambiguous, or you must choose something that is the developer's to choose, **stop, commit nothing further, and reply `BLOCKED: <the question>`**: never guess. When every criterion holds and all your work is committed, reply `DONE`.

## 9. Merge one ticket, then gate it

Pick a ticket whose implementer replied `DONE`, one at a time, and with the lane free:

1. `schedule-merge-begin --spec <path> --ticket <id>`. `lane-busy` means another ticket's gate is open: finish that gate first. `dirty-tree` means a tracker write is not yet committed (item 5 of this step). `worktree-dirty` or `worktree-branch` means the implementer left something undone: send it back, with the same prompt, to finish.
2. Merge its branch into the integration branch: `git merge --no-ff -m "Merge <id>" <branch>`. On a **conflict**, never resolve it: `git merge --abort`, then `schedule-merge-end --spec <path> --ticket <id> --abort`, then block the ticket as step 15 says, with the conflicting paths as the question.
3. `schedule-merge-end --spec <path> --ticket <id>`. Its output holds `before` and `after`, the integration HEAD before and after the merge, now recorded in the run's reports. **`before` is the base of this ticket's gate.**
4. **Run the gate yourself, in this conversation, on the merged HEAD.** A gate dispatches reviewers of its own, which an implementer subagent cannot do on most hosts, and the implementers you started keep working meanwhile. Call the Skill tool with `review-and-resolve` and follow it for this ticket, with the base `before`, the seams from the run plan and its `checks`. It runs the independent change review of **this ticket's merged diff alone** (from `before`, so no earlier ticket's work is in it), the acceptance audit against the merged HEAD, and bounded remediation, and ends in COMPLETE, COMPLETE_WITH_WARNINGS, BLOCKED or FAILED. Remediation commits land on the integration branch, which the lane holds for this ticket alone.
5. Commit the tracker write by name, which frees the lane: when the gate resolved the ticket, its ticket file (the only writer of its status and ticks is `gate-close`), with the message `enhanced: resolve <id>`. A ticket whose gate did not review its merged diff from `before` is `unverified`, and its dependants wait. A BLOCKED or FAILED gate leaves the ticket as it was and there is nothing to commit. Reports stay uncommitted, as in every other workflow here, and the helper ignores them when it checks the tree. Run `schedule-status` again: the lane is free, a ticket that passed has unblocked its dependants, and one that did not has paused them. When its `checkpoint.due` is true, step 10 comes before the next merge.

A gate that needs something only the developer may give (a waiver, a deferral, more rounds, a requirement settled) ends BLOCKED, and stays so. You record no approval: leave it for the developer's next session.

## 10. Checkpoint the tickets together

A ticket's gate judges that ticket alone. A checkpoint judges every resolved ticket and the spec as a whole on one HEAD, so that a later ticket that broke an earlier one is found while the run can still repair it. The plan's `checkpoints` set how often: after every N passed gates, after a ticket that many others wait for, or only at the end. When `schedule-status` has `checkpoint.due` and no `lane`, do this before the next merge:

1. Call the Skill tool with `independent-review` and follow it for a spec audit of the HEAD that stands, prepared with `prepare-spec --spec <path> --resolved-only`. Tickets still to be built are `notDue`: nobody audits them, and the spec audit does not call what they will build a gap. A resumed run first looks in `.scratch/<feature>/reviews/spec/` for an audit of this HEAD that is recorded but not yet passed to `schedule-checkpoint`, and uses it instead of preparing another. If the audit ends BLOCKED (the reviewer cannot run), the checkpoint is BLOCKED: say why, go on with the other work, and it stays due.
2. Run `schedule-checkpoint --spec <path> --audit <runDir>`. It records the audit and the tickets it disproved (`reopen`, each with its failed criteria), so that what waits for them pauses at once. `lane-busy` means a gate is open: wait. Recorded twice, the same audit is one checkpoint (`already`).
3. When `reopen` lists tickets, call the Skill tool with `ticket-lifecycle` and follow it to apply that audit with `reopen-spec`. It unticks only the criteria that failed and takes each ticket to `ready-for-agent` with a new round budget. Commit those ticket files by name as `enhanced: reopen <ids>`. A ticket the audit reopened is reopened for its own failed criteria only: a ticket that a later one broke is repaired, and the later ticket is not touched unless its own criteria fail. A ticket that was `resolved` before pre-flight has no confirmed seams for a repair, so the plan goes stale (`plan-stale`): stop, say so, and tell the developer to pre-flight again.
4. The audit's other `reasons` (a requirement no ticket covers, an interaction, an unverified criterion, an ambiguity) are the developer's. A gap reopens nothing and creates no ticket here: report it, and know that the final spec gate stays blocked until the developer settles it.

## 11. Repair a ticket a checkpoint disproved

For each ticket `schedule-status` shows `reopened` with `applied` true and the lane free, one at a time and only once every ticket it waits for has passed:

1. Run `schedule-repair-begin --spec <path> --ticket <id>`. It takes the lane and prints `before` (the HEAD the repair begins from), the `failed` criteria, the `seams` the developer confirmed and the `checks`. `not-reopened` means the reopen is not applied, `blocker-not-passed` that a ticket it waits for must be repaired first, and `dirty-tree` that the reopened tickets are not committed.
2. Run the gate yourself, in this conversation, on the integration branch: call the Skill tool with `review-and-resolve` and follow it for this ticket, with `before` as its base (a cumulative change review, as a repair), the seams and the checks. Its first round audits the ticket afresh, it dispatches fresh implementers for what fails, and it ends in COMPLETE, COMPLETE_WITH_WARNINGS, BLOCKED or FAILED. The repair commits land on the integration branch, which the lane holds for this ticket alone.
3. When the gate resolved the ticket, commit its ticket file by name as `enhanced: resolve <id>`. A gate that did not review the repair from `before` leaves the ticket `unverified`, and what waits for it keeps waiting. BLOCKED or FAILED leaves it open, frees the lane, and keeps its dependants paused.

A gate that needs something only the developer may give ends BLOCKED and stays so, as in step 9.

## 12. The final spec gate

Once every ticket has passed its own gate, `schedule-status` has `final.state` `due`. Nothing may be reported complete before this gate passes on the HEAD that stands:

1. Call the Skill tool with `independent-review` and follow it for a spec audit of every ticket and the spec as a whole, prepared with `prepare-spec --spec <path>`, with no `--resolved-only`.
2. Run `schedule-final --spec <path> --audit <runDir>`, with `--check <command>` for each check the developer named that the config and the plan do not carry. It refuses until every ticket passed its gate (`tickets-not-passed`) and an audit that leaves a ticket out (`audit-not-full`). It then judges the audit's freshness, a clean tree, the audit's own findings and the mandatory checks, which it runs itself and only once nothing else blocks. It ends in COMPLETE, COMPLETE_WITH_WARNINGS (an advisory gap, or a ticket that closed with warnings), BLOCKED or FAILED, with `reasons` and its reports (`FINAL.json`, `FINAL.md`) beside the audit.
3. When the audit disproves a ticket, the gate is BLOCKED. Record that audit with `schedule-checkpoint`, and go on from step 10 (3) and step 11: repair it, then audit the whole spec again. When it is a gap, an unverified criterion or a failing check, it is the developer's to settle or repair: report it.
4. Only `complete` in `schedule-status` says the spec is complete, and it stops being true as soon as HEAD moves. Mark no pull request ready: tell the developer that their draft may be marked ready only when `complete` is true, and that merging it is theirs.

## 13. Clean up

After a ticket passes, and at the end, run `schedule-cleanup --spec <path>`. It reads only, and lists under `remove` the worktrees and branches this run made whose ticket passed its own gate, whose work the run merged, and that are clean with every commit in HEAD, each with its `commands`. Run those commands, from the integration worktree, and nothing else: never `--force`, never `git branch -D`, never a worktree it does not list. `keep` lists what stays with the reason, blocked work above all, and `gone` what is removed already.

## 14. Stop

Stop when no implementer is running, the lane is free, `frontier` is empty, no checkpoint is due, no `reopened` ticket can be repaired and the final gate is `passed`, `blocked` or `not-due`. Read `schedule-status` once more and report its `report`:

- the tickets **gated** (`passed`), each with the outcome of its gate, or "resolved before pre-flight"
- the tickets **blocked** (`blocked`, `unverified` and `reopened`), each with `why` and `next`: the developer settles a question and pre-flights again, runs `implement-reviewed` on the ticket to spend more rounds, or repairs it
- the tickets **pending** (`ready`, `implementing`, `pending`, `paused`), each with `next`, and for a paused one the ticket that pauses it
- the last checkpoint, the state of the final gate with its `reasons`, and whether the spec is `complete`. Say plainly that it is complete only when `complete` is true
- the worktrees and branches of blocked tickets: they are kept. Nothing was pushed, no pull request was marked ready, and none was merged

A run that stops with tickets left is a partial run, and this report is its summary: it is the same whether the run finished or was cut short.

The **reviewer budget** is the developer's limit on reviewer runs. Count each review you dispatch, whether an audit, one axis of a change review, a verification or a checkpoint's audit. When the budget is spent, start no ticket, no review round and no checkpoint, and report the run as stopped by it.

If the run is interrupted, `schedule-status` says where each ticket stands and the same command resumes it, from the files and not from this conversation. An `implementing` ticket whose worktree holds committed work and nothing else goes to step 9, one still unfinished gets a fresh implementer in the same worktree (told to inspect its commits first), a `merging` ticket whose work is already in HEAD goes on to `schedule-merge-end`, a `gating` or `repairing` ticket resumes its gate from its ledger, a `reopened` ticket goes on from step 10 (3) or 11, and a checkpoint that was recorded is never recorded again. Start nothing again that the schedule records, make no commit twice, and create no ticket.

## 15. Block a ticket on a decision

When an implementer replies `BLOCKED`, a merge conflicts, or anything else surfaces that only the developer may settle, run `schedule-block --spec <path> --ticket <id> --question "<the question, in plain words>"`. It pauses the ticket's dependants and leaves unrelated tickets going. The worktree and branch stay. The developer's answer is a new pre-flight, which lifts the block. A ticket in its merge or its gate cannot be blocked this way: its gate decides.
