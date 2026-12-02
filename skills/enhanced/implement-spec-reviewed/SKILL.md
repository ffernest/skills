---
name: implement-spec-reviewed
description: Pre-flight a spec once with the developer, settling its open decisions and its test seams, and write a run plan with content hashes so that a later run can proceed unattended. Checks the ticket graph for cycles and missing blockers first.
argument-hint: "<spec> [--preflight-only]"
disable-model-invocation: true
---

`implement-spec-reviewed <spec> [--preflight-only]`

A run of a whole spec has three phases: pre-flight, gated scheduling and integration checkpoints. This skill carries the first. In pre-flight you interview the developer once, so that nobody is needed later, and you record what they settled in a **run plan**. `--preflight-only` writes the plan and stops. Without it, the run goes on only from a plan that is still valid.

You never edit a ticket, a report or a ledger, and you start no implementer during pre-flight. You push and merge nothing. Only the developer approves a change to the spec or to an ADR: you propose the words, and write them only once they have said yes in this conversation.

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

Call the Skill tool with `independent-review` and follow it for the reviewer config (`docs/agents/review-config.json`). With no config, show the developer both shapes and let them choose. Then, before any question:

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
- Without it, a plan that is `plan-missing` or `plan-stale` sends you back to step 1: tell the developer what changed (`details` names it) and pre-flight again, since the answers no longer fit. Never run from a stale plan. From a valid plan, the next phase is scheduling, which this skill does not carry yet: say so, report the plan as above and stop.

A spec or ticket the developer edits after pre-flight makes the plan stale, and the run asks again.
