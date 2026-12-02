---
name: review-and-resolve
description: "Run the bounded review and fix loop on one ticket and decide, by the completion gate, whether it is done. Use as a step of an orchestrator when a ticket's work needs independent review rounds, fixes verified by a fresh reviewer, and a gate before the ticket may be resolved."
---

You run the loop that takes one ticket from reviewed to **COMPLETE**, **COMPLETE_WITH_WARNINGS**, **BLOCKED** or **FAILED**, and you stop there. The loop spends at most **three substantive review rounds** by default, counting the first review, and stops early once everything passes. Round 2 verifies the first remediation and round 3 the second. A retry of a reviewer that failed is an attempt, never a round.

You decide none of it. The helper CLI keeps the rounds, every finding's place in its lifecycle, and the outcome. The ticket becomes `resolved`, with the criteria that passed ticked, only when `gate-close` says COMPLETE or COMPLETE_WITH_WARNINGS. You never edit the ticket, the ledger or a report yourself.

**You approve nothing.** A waiver of a finding, a deferral, a new ticket and a longer round budget are the user's alone, and this skill has no command for any of them. When the gate needs one, hand it back to your caller in your report, say which, and stop.

## Helper CLI

The commands of `independent-review`'s `scripts/cli.mjs`, run with `node` by its full path from inside the repository. Call the Skill tool with `independent-review` if you do not have the path. Exit 3 is BLOCKED and exit 1 is FAILED, and both print the reason. Findings are named by **key**: `<round>.<ID>`, such as `1.AUD-001` or `2.STD-001`.

- `gate-status --ticket <path>` prints `rounds`, `roundsLeft`, each finding with its `state` and what it is `awaiting` (`disposition`: the implementer has not answered it, `fix`: accepted and not yet fixed), the approvals and `closed`.
- `gate-round --ticket <path> --audit <runDir> [--change <runDir>]` takes in the recorded reviews of one round at the current HEAD.
- `gate-close --ticket <path> [--check <command>]...` runs the mandatory checks and decides.

The finding lifecycle is OPEN, ACCEPTED, FIXED_PENDING_VERIFICATION, VERIFIED. A disputed finding is WAIVED only by the user, a deferred one TRACKED only by the user with a follow-up, and a reviewer may RETRACT a finding with evidence. A finding reaches VERIFIED or RETRACTED only through the verdict of a reviewer in a recorded report.

## Inputs

Your caller gives you the ticket path, the **base** the change review compares against (the HEAD from before the work began), the **agreed seams** where the implementer's tests attach, and the mandatory checks to run (the repository's type check and test commands, which `config.qualityGates` may already hold). Without agreed seams, stop and ask your caller: they are the user's to agree. Your caller may also hand you a first audit that is already recorded. It has seen to it that the working tree holds no uncommitted change except the ticket and the reports, since the rounds review the committed HEAD alone.

## Resuming

Start where `gate-status` says the ledger stands, so a run that was interrupted repeats no round:

- With a finding awaiting a disposition or a fix, and HEAD equal to `lastTargetSha`, the round was taken in and only the implementer is owed: go to step 6.
- With `rounds` 0, or HEAD different from `lastTargetSha` and `roundsLeft` above 0, a round is owed: step 1.
- With HEAD equal to `lastTargetSha` and nothing awaiting, or `roundsLeft` 0, go to [Close](#close).

## One round

1. **Room.** `gate-status`. With `roundsLeft` 0, no round can start: go to [Close](#close).
2. **Audit.** Call the Skill tool with `independent-review` and follow it to prepare, dispatch and record the acceptance audit of the ticket, unless your caller handed you a recorded one for this HEAD. After the first commit by an implementer the working tree holds the ticket and the reports as its only uncommitted paths, so run `prepare --isolate`, which leaves them where they are.
3. **Change review.** The same skill's change review: `prepare-change --ticket <path> --base <base> --cumulative --isolate`. With an empty diff, no change review took place, and you pass no `--change`. Say so: never call it a pass. `gate-round` refuses an audit alone (`change-review-missing`) when a change review finding still stands, and when HEAD moved on since the last round, since new commits are a remediation diff that only a change review judges.
4. **Take the round in.** `gate-round` with both run directories. It applies the reviewers' verdicts to the findings they were asked about and adds their new ones. A refusal (`ledger-moved`, `head-moved`, `round-budget-exhausted`) means the round did not count: report it. A BLOCKED reviewer ends the loop BLOCKED, as `independent-review` says.
5. **Stop or go on.** Go to [Close](#close) when no finding stands, when `roundsLeft` is 0 (the findings that stand are then the user's to settle, and nothing is fixed after the last review, since a fix no one verified cannot count), or when nothing changed since the last round for a reviewer to rule on, a recorded fix or a new dispute. Otherwise go on.
6. **Resolve.** Dispatch one implementer with a **fresh context window**: in Claude Code a `general-purpose` subagent, which starts empty (a `fork` inherits this conversation), and in Codex `fork_turns: "none"` on a v2 `spawn_agent`, with `fork_context` left out of a v1 call. A reviewer is never the implementer. Its whole prompt is this, with the paths and seams filled in:

   > You are the implementer. Call the Skill tool with `resolve-review` and follow it. Ticket: `<ticket path>`. Findings: those `gate-status` lists as awaiting a disposition or a fix, by key. The CLI is at `<cli path>`. Repair began at `<base>`. Agreed test seams, from the user: `<the seams, verbatim>`.

   When it replies, `gate-status` must show no finding awaiting anything, and every one it answered with `disputed`, `deferred` or `escalated` carries its evidence, follow-up or question. Send back, with the same prompt, a finding that still awaits: an unanswered finding is a finding dismissed silently. Confirm that the working tree holds only the ticket and the reports as uncommitted. Any other uncommitted path is work outside a commit: stop and tell your caller.
7. Back to step 1.

## Close

Run `gate-close` with each mandatory check as `--check <command>`. The CLI runs them itself, only once nothing else blocks, and reads the real exit codes. It never runs a command a reviewer wrote.

Report from its output:

- the **outcome**, and the `reasons` with their `details`, and the `nextAction`
- rounds used and left, and every unresolved finding by key, state and location
- approved exceptions and the approvals behind them, quoted
- each gate with its status, the final HEAD, and the ticket's state before and after
- the paths of `summaryJson` and `summaryMarkdown`, and of the reports, left uncommitted for the user

For **BLOCKED** or **FAILED**, the ticket stays as it was, and every commit, report and ledger stays in place for the next run. Say what the user decides: more rounds when the budget is spent, a waiver or a deferral for a non-blocking finding, a requirement to settle when a criterion is ambiguous or a blocking finding is wrong. Nothing here merges anything.
