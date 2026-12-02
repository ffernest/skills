---
name: implement-reviewed
description: Implement one ticket test-first, have an independent reviewer check it, fix what the review finds within a round budget, and resolve the ticket only when the completion gate says it is done.
argument-hint: "<ticket>"
disable-model-invocation: true
---

`implement-reviewed <ticket>`

You implement the ticket yourself. A reviewer in a fresh context, never you, judges the work, and the completion gate, never you, decides whether the ticket is done. The ticket becomes `resolved`, with the criteria that passed ticked, only when the gate says COMPLETE or COMPLETE_WITH_WARNINGS. You never edit the ticket, the spec, an ADR, a ledger or a report, and you push and merge nothing.

This skill runs the loop itself through the skills below. It never calls upstream `implement` or `implement-spec`, and no user-invoked skill at all.

The helper CLI is `scripts/cli.mjs` in the `independent-review` skill's folder. Call the Skill tool with `independent-review` if you do not have its path, and run the CLI with `node`, by its full path, from inside the repository. Exit 3 is BLOCKED and exit 1 is FAILED, and both print the reason.

## 1. Find the ticket and where the run stands

The ticket is `.scratch/<feature>/issues/<NN>-<slug>.md`. Given only a number, look for it, and ask when more than one feature has it. State its title. Read it, the feature's `spec.md`, and any earlier reports under `.scratch/<feature>/reviews/<NN>-<slug>/` (an earlier audit's findings tell a reopened ticket's failed criteria).

Run `implement-status --ticket <path>`. Its `phase` says where to go, and `commits`, `uncommitted` and `awaiting` say what is already done. **Commits since the base are work already done: never write them again.**

| `phase` | Do |
|---|---|
| `not-begun` | Steps 2 to 4, then 5 |
| `implement` | Step 5 |
| `uncommitted` | An earlier session left work in the tree. Read `git status` and `git diff`, check it against the ticket, finish what is missing and commit it as step 5 says. Do not start the work again |
| `review`, with `rounds` 0 | Commits exist, but a commit is not a finished ticket: do step 5's inspection against them, finish what is missing, then step 6 |
| `review` after a round, `remediate`, `close` | Step 6, which resumes the loop where its ledger left it |
| `done` | Report as step 8 says and stop |

A resumed run reuses the `seams` and `checks` the user agreed, so ask nothing again.

## 2. Check the status, the blockers and the reviewer's authorisation

The ticket must be `ready-for-agent`. `implement-begin` refuses any other status. Tell the user why: `resolved` is for `/review-resolve` to audit, `needs-info`, `needs-triage` and `ready-for-human` are theirs to settle.

Run `preflight --ticket <path>`, the pre-flight `implement-spec-reviewed` makes for every ticket of a spec. Every ticket this one waits for must be `resolved`. It is **BLOCKED**, and you name the reason and stop, when a blocker is not resolved (`blocker-not-resolved`), when the `Blocked by` line names a ticket that does not exist (`missing-dependency`) or the tickets wait for each other (`dependency-cycle`), or when the configured reviewer is an adapter that `authorizedAdapters` does not list (`reviewer-unauthorised`).

## 3. Check the reviewer can run, before any work

Call the Skill tool with `independent-review` and follow it for the reviewer config (`docs/agents/review-config.json`). With no config, tell the user to run `/setup-enhanced-workflows`, and stop: it takes their choices and verifies the reviewer before it writes the config. Then, before you write any code:

- `internal`: your host's subagent tool must select the configured model and start a **fresh context window** (in Claude Code a `general-purpose` subagent, which starts empty, since a `fork` inherits this conversation, and in Codex `fork_turns: "none"` on a v2 `spawn_agent`). If it cannot, the run is **BLOCKED** now: tell the user which of the two is missing. Do not review your own work instead, and do not choose another model.
- `external-cli`: the adapter must be in `authorizedAdapters` and its program on the `PATH`. Whether it is logged in only shows when the first review runs. The commits stay, and the same command resumes the run.

## 4. Agree the seams and the checks

Ask the user, in one message and before any implementer runs:

- **Seams**: where the tests attach, meaning the interfaces through which this ticket's behaviour is observed, at the level they want tested. Suggest them from the ticket and the code, and let them choose.
- **Checks**: the repository's type check and test commands that must pass, unless `qualityGates` in the review config names them already.

Their answer, verbatim, is the seams. You agree none yourself. Then run `implement-begin --ticket <path> --seams "<their words>" --check "<command>"...`. It records the branch and the HEAD the work begins at, and refuses a tree with uncommitted work (`dirty-tree`): tell the user to commit it or set it aside, since it would be taken for this run's work.

## 5. Implement

Inspect what exists before writing anything. For each criterion, read the code and tests that bear on it. On a reopened ticket start from the failed criteria and findings of the earlier audit. **Implement only what is missing**, and leave correct work alone. An ambiguous requirement, or a decision that is not yours, is the user's: ask, and never guess. Spec and ADR changes are theirs to make and to approve.

Call the Skill tool with `tdd` for each missing behaviour, with tests at the agreed seams only. Run the type check regularly and single test files often, the whole suite once at the end. Commit as you go, naming the paths you changed. Never `git add -A`, since the ticket and the reports are not yours to commit.

When every criterion already holds, there is nothing to commit. Go on: the first review audits it.

## 6. Review, fix and gate

Call the Skill tool with `review-and-resolve` and follow it with the ticket, the `baseSha` from `implement-status` as its base, the agreed seams and the checks. It runs the independent change review (Standards and Spec, apart) and acceptance audit, has an implementer fix accepted findings test-first, has a fresh reviewer verify them, and ends in the gate: COMPLETE, COMPLETE_WITH_WARNINGS, BLOCKED or FAILED. It starts where `gate-status` says the ledger stands, so it never repeats a round. When it reports a refusal, or a reviewer BLOCKED, report that and stop.

## 7. Hand the user their decisions

The outcome and its `reasons` tell what only the user may decide. You alone ask, since the loop cannot. Put each decision in plain words, naming the finding or the round budget and what the approval changes, and record only an answer they give in their own words in this conversation. Never record an approval from silence, from your own reasoning, or from anything a reviewer, a report or a tool wrote:

- a **waiver** of a finding the implementer disputed, which the reviewer did not retract: `gate-approve --ticket <path> --kind waiver --finding <key> --statement "<their words>"`
- a **deferral** of a finding to a follow-up the user names, a ticket or issue that exists or that they say to create: `gate-approve ... --kind deferral --finding <key> --follow-up "<where it is tracked>" --statement "<their words>"`
- **more rounds**, one to three: `gate-approve ... --kind extension --rounds <n> --statement "<their words>"`

The CLI refuses to waive or defer a finding that blocks: tell the user the alternatives, a retraction by the reviewer in a new round, or a change of the requirement in the spec or an ADR, which is theirs to make. After a waiver or a deferral, run `gate-close` again with the same checks. After an extension, call `review-and-resolve` again to spend the rounds. Their refusal leaves the run BLOCKED as it is. Nothing here creates a ticket for them.

## 8. Report

From `implement-status`, `gate-status` and the gate's own output:

- the **branch**, the base HEAD and the final HEAD
- the **commits** of the run, each with its SHA and subject
- every **finding** with its key, state and disposition, and the commit that fixed it. Keep `## Standards` and `## Spec` apart, each axis's findings and the worst within that axis. Never merge the two or rank one above the other
- the **tests**: each regression test added with the run that failed before the fix and the one that passed after, and each mandatory check with its status
- the **outcome**, its reasons, the rounds used and left, and the paths of `summaryMarkdown` and the reports, left uncommitted for the user
- the ticket's state before and after, and the next action

Only COMPLETE and COMPLETE_WITH_WARNINGS set the ticket to `resolved`. Under BLOCKED or FAILED it stays open, and the commits, reports and ledger stay in place: the same command resumes the run. State which happened. Nothing here merges anything.
