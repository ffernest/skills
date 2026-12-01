# 11: `review-resolve-spec` in audit and reopen modes

**What to build:** Running `review-resolve-spec <spec>` audits every ticket of a spec concurrently on one pinned revision, plus a spec-wide audit of requirements no ticket covers, cross-ticket interactions and end-to-end behaviour. Findings are consolidated and deduplicated. In reopen mode, a ticket broken by a later one is reopened, its transitive dependants are reassessed, and only those that demonstrably fail are reopened. A requirement no ticket covers produces a proposed remediation ticket for the developer to approve.

**Blocked by:** 06 (Stale audits rejected before any status change)

**Status:** ready-for-agent

- [ ] `review-resolve-spec` is user-invoked with both flags, and a CI check that names it fails unless it has both
- [ ] Ticket A broken by later ticket B reopens A; B is reopened only if its own criteria fail (design T10)
- [ ] All tickets passing while integration fails leaves the spec blocked and proposes a remediation ticket that is only created with approval (T16)
- [ ] A reopened dependency triggers reassessment of transitive dependants and preserves unaffected tickets (T17)
- [ ] Audit mode changes no ticket or code
