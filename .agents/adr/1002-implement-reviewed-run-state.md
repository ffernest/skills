# `implement-reviewed`: run state and resume

Ticket 09 of the enhanced workflows adds `implement-reviewed`, which implements one ticket and then runs the bounded loop of [ADR 1001](./1001-review-gate-ledger-and-verified-findings.md). These decisions record how an interrupted run resumes, since a committed run state is hard to change once tickets carry it.

## Decisions

1. **The run state is a sidecar report, written only by the CLI.** `.scratch/<feature>/reviews/<ticket-id>/implement.json` holds the branch, the HEAD the work began at (`baseSha`), the number of review rounds the ledger already held (`roundsBefore`), the seams the user agreed, the mandatory checks and the bases of earlier finished runs. The gate ledger cannot hold the base: a change review needs it before the first round exists, and an implementation run can be interrupted before any review.

2. **The phase is derived, never stored.** `implement-status` computes it from the run state, the commits since the base, the uncommitted paths, the gate ledger and the ticket's status: `not-begun`, `implement`, `uncommitted`, `review`, `remediate`, `close` or `done`. A stored phase could disagree with git after a crash. A commit that changes only review reports does not count as implementation, and the ticket and spec are not implementation work. Commits without a review round are not taken for a finished ticket: the phase is `review`, and its next step is to inspect each criterion against them first.

3. **The base never moves while a run lives.** A second `implement-begin` resumes: it rewrites nothing and ignores new seams and checks, so what the user agreed stays what the reviewers and the gate use. It refuses another branch (`branch-changed`) and a base the branch no longer holds (`base-not-ancestor`), since the commits of the run could then not be told apart from others.

4. **A ticket the gate resolved and a later reopen took out of `resolved` starts a new run** from the current HEAD, and the old base is kept in `previousRuns`. The ledger still holds the earlier run's rounds and outcome, so the phase counts only the rounds taken since `roundsBefore`: a new run starts at `implement` and inspects the code before any review. A ticket that is `resolved` is never begun: auditing or repairing it is `review-resolve`'s work.

5. **A fresh start needs a clean tree**, apart from the ticket, the spec and review reports, so the base holds none of the user's uncommitted work and no commit of this run sweeps it in. A resume expects uncommitted work and reports it.

6. **The reviewer is checked before any implementation.** The skill confirms the configured reviewer can be dispatched in a fresh context on the configured model (design T01), and ends BLOCKED before writing code when the host cannot. A login failure of an external adapter only shows at the first review, after the work is committed, which is why a resume is cheap.

7. **The user-invoked orchestrator asks for approvals itself.** `implement-reviewed` carries the `gate-approve` commands, as `review-resolve` does, because the model-invoked loop may not. A test fails if either lacks them or a model-invoked skill carries them.

## Consequences

- The round budget of a ticket counts rounds of every run, since the ledger persists. A ticket reopened after a finished run starts its new run with fewer rounds, until the user approves an extension. Resetting the budget per run is a decision for the user and a ledger schema change.
- The spec calls for the pre-flight logic of `implement-reviewed` to be shared with `implement-spec-reviewed` (ticket 13). Seams, checks and reviewer authorisation are recorded in `implement.json` today. Ticket 13 decides whether its run plan replaces or wraps that file.
