# `review-resolve-spec`: spec-wide audit and reopen

Ticket 11 of the enhanced workflows adds `review-resolve-spec` in `audit` and `reopen` modes. These decisions record how a whole spec is audited and reopened, since reports and tickets carry them once committed.

## Decisions

1. **One run, one HEAD, one review per ticket plus one for the spec.** `prepare-spec` pins HEAD, the spec and every ticket once. Each ticket gets the ordinary acceptance audit (`AUDIT-001` and on, reusing the audit request and report schemas unchanged), and `SPEC-AUDIT` is a new operation, `spec-audit`, with its own schemas and instructions. Its reviewer judges only what a ticket's reviewer cannot: requirements no ticket covers, interactions between tickets, and end-to-end behaviour. A `wontfix` ticket is left out.

2. **Each ticket is judged by its own audit alone.** A ticket that a later ticket broke fails its own criteria and is reopened. The later ticket is reopened only when its own criteria fail (design T10). "Reopened" means taken from `resolved` to `ready-for-agent`: a ticket that was open already and fails keeps its status and is no reopen, so it reassesses no dependant, but its failure still blocks the spec as a reason. A gap from the spec audit never reopens a ticket: it blocks the spec, and a requirement no ticket covers proposes a ticket instead (T16).

3. **Reassessing dependants reads the audits already taken.** The transitive dependants of every ticket with a failed criterion are listed, each `reopened` when its own criteria failed and `preserved` otherwise (T17). Every ticket was audited at the same HEAD, so a dependant's own audit is already the demonstration the spec asks for. The dependency graph is read from each ticket's `Blocked by` line or section at prepare time and kept in the spec audit's request.

4. **One lock, every pin checked before any write.** `reopen-spec` takes the tracker lock once and checks that HEAD, the spec and every ticket are as the audit pinned them, so a ticket edited after the audit voids the run instead of being half applied. `create-ticket` checks HEAD and the spec only, since the run's own reopen may have changed tickets.

5. **A requirement no ticket covers proposes a ticket, and only the user's words create it.** The report must hold a proposed ticket for each uncovered requirement and that gap always blocks. `create-ticket` needs `--statement`, scanned for credentials like `gate-approve`, writes the ticket in the `to-tickets` format as `ready-for-agent`, never over an existing file, and records the words in `approvals.json` beside the reviews. A proposal's number is the feature's highest ticket number at prepare (kept in the spec audit's request) plus its place among the proposals, so the path the user was shown does not move as others are approved, in any order. A ticket that has taken the number since refuses the creation (`number-taken`). Only a user-invoked skill carries it, and a test fails if a model-invoked skill does. `audit` mode creates nothing.

6. **Findings are consolidated by exact location, and nothing is dropped.** Findings from every review that share a location are one entry with the strongest severity, `blocking` if any source blocks, and every source, citation, evidence and remedy kept. Matching on wording would hide two different defects behind one; matching on location can only group, never lose. `SUMMARY.json` and `SUMMARY.md` hold the result beside the reviews.

7. **The spec verdict is `specBlocked`, not the completion gate.** A failed criterion, an `UNVERIFIED` one, an ambiguity or a blocking gap blocks the spec, and each is listed as a reason. An `UNVERIFIED` criterion leaves a `resolved` ticket resolved (spec story 47). Applying the completion gate to a spec belongs to repair mode (ticket 12).

## Consequences

- A spec reviewer's `coverage` quotes must appear in the spec, which shows it read the spec but not that it listed every requirement. Completeness of coverage is the reviewer's judgement.
- Many reviewers run at once on a big spec: one per ticket plus one. The CLI neither limits nor queues them, so a host with a small concurrency limit dispatches in batches. Pinning keeps the batches comparable.
- A ticket created by `create-ticket` is not in the run's audit. The next audit includes it.
