# Bounded review rounds: the gate ledger and verified findings

Ticket 08 of the enhanced workflows bounds the review and fix loop and gates completion on it ([ADR 1000](./1000-downstream-enhanced-workflows-baseline.md), decision 5). These decisions record how the helper CLI enforces the finding lifecycle, since each one is hard to change once reports and ledgers are committed.

## Decisions

1. **One ledger per ticket, written only by the CLI.** `.scratch/<feature>/reviews/<ticket-id>/gate.json` holds the rounds spent, every finding with its lifecycle state and history, the approvals and the last outcome. It is committed with the reports. A receipt of the last write sits in the git directory, so a hand edit is refused as `ledger-untrusted`. A ledger that is missing while its receipt exists is refused too, so deleting it cannot reset the rounds. A clone that never wrote the ledger has no receipt and trusts the file it was given.

2. **A finding is keyed `<round>.<ID>`.** Reviewers number findings per report (`AUD-001`), so IDs restart each round. The key (`2.AUD-001`) is what dispositions, approvals and verdicts name.

3. **Only a reviewer verifies or retracts.** Each request carries the findings an earlier round left standing as `previousFindings`, and each report answers every one with a `verifications` verdict: `VERIFIED`, `NOT_FIXED` or `RETRACTED`. The CLI rejects a report that skips, invents or contradicts one: `VERIFIED` only for a finding recorded as fixed and, for an audit finding on a criterion, only when that criterion passes. The audit rules on audit findings, and each change review axis on its own. Matching findings by location or text was rejected as guesswork.

4. **A round is one audit, plus the two-axis change review when the diff is not empty,** taken in by `gate-round` at the current HEAD. Attempts within a run are not rounds. The budget is `roundBudget` in the review config (default 3) plus approved extensions, and a round beyond it is refused. Every round after the first must carry a change review once HEAD has moved on, so a remediation diff is never merged unreviewed. The last allowed round is judged and never repaired: a fix made after it stays pending and the gate counts it unresolved.

5. **The gate is a pure function of the ledger, the latest audit, the repository and the mandatory checks.** COMPLETE needs every criterion `PASS` or `SUPERSEDED`, no standing finding, a clean tree at the reviewed HEAD, unchanged criteria and spec, and every mandatory check passing. COMPLETE_WITH_WARNINGS is the same with at least one finding WAIVED or TRACKED. A standing finding that does not block, and that no one fixed, waived or deferred, still stops completion (`unapproved-exceptions`). The CLI runs the checks itself and only when nothing else blocks. A check that cannot run to a verdict is FAILED, a failing one BLOCKED.

6. **A blocking finding is never waived or deferred.** The user can have the reviewer retract it in a new round, or change the requirement in the spec or an ADR and audit again. Waiving a blocking finding would let COMPLETE_WITH_WARNINGS hide a missing requirement.

7. **Approvals are recorded in the user's words, and the CLI cannot tell who typed them.** `gate-approve` needs a non-empty `--statement` that is scanned for credentials, and it is the only command that waives, defers or extends. Only a user-invoked skill, `review-resolve`, carries it, and a test fails if a model-invoked skill does. The same holds for the mandatory checks (`--check` is the caller's choice unless the config names them) and for a discarded run, which the CLI cannot see and so does not count as a round. This is a policy and an audit trail, not authentication: a model that ignored its skill could still call the command.

8. **A reopen starts a new round budget.** When `reopen` or `reopen-spec` takes a ticket from `resolved` to `ready-for-agent`, the ledger records `budgetFrom`, the number of rounds already taken, before the ticket is written. Rounds since then are the ones that count against `roundBudget`, and extra rounds the user approved for the earlier run are dropped. Earlier rounds, findings and approvals stay on record, and finding keys keep counting up (`4.AUD-001`), so they stay unique. A ticket that was open already, or that goes to `needs-info`, is no reopen and keeps its rounds, so an interrupted repair cannot be restarted for free. The user chose this on 2026-12-02: without it a ticket repaired once could not be repaired again without an extension. `budgetFrom` is an optional field of the version 1 ledger, so existing ledgers stay valid.

## Consequences

- Only a gate close resolves a ticket. `reopen` still only moves a ticket away from done.
- A new `review-and-resolve` model-invoked skill owns the loop, and `implement-reviewed` (ticket 09) reuses it.
- Changing a finding state, a verdict rule or the outcome table changes committed ledgers and reports, and needs a new schema version.
