# Enhanced

Downstream skills, shipped only in the `enhanced-engineering-skills` bundle ([ADR 1000](../../.agents/adr/1000-downstream-enhanced-workflows-baseline.md)). The upstream plugin does not carry them.

- **[implement-reviewed](./implement-reviewed/SKILL.md)** (user-invoked): Implement one ticket test-first at seams the user agrees, have an independent reviewer check it, fix what the review finds within the round budget, and resolve the ticket only when the completion gate says it is done. An interrupted run resumes from its reports without repeating commits. Never calls upstream `implement`.
- **[review-resolve](./review-resolve/SKILL.md)** (user-invoked): Audit one ticket against the current code with an independent reviewer, reopen it if the audit shows a defect, and repair it when asked. Modes `reopen` (default), `audit` and `repair` (reopen, then the bounded loop: fix test-first, two-axis change review of the repair diff, re-audit, completion gate). The only skill that records the user's approvals.
- **[review-and-resolve](./review-and-resolve/SKILL.md)**: Run the bounded review and fix loop on one ticket (three rounds by default) and decide by the completion gate whether it is done. Only COMPLETE or COMPLETE_WITH_WARNINGS resolves the ticket; it approves no waiver, deferral, new ticket or extra round.
- **[independent-review](./independent-review/SKILL.md)**: Get a review from a reviewer in a fresh context on the configured model, and record its schema-checked report. Owns the helper CLI, the audit and change review instructions and the report schemas, and runs the two-axis change review.
- **[acceptance-audit](./acceptance-audit/SKILL.md)**: Audit whether the code at a pinned commit meets a ticket's acceptance criteria, with evidence for each.
- **[ticket-lifecycle](./ticket-lifecycle/SKILL.md)**: Read a local ticket's native status and acceptance checkboxes, or reopen it from a recorded acceptance audit, keeping every other byte.
- **[change-review](./change-review/SKILL.md)**: Review one axis (Standards or Spec) of the diff between a pinned base and HEAD, with evidence for each finding.
- **[resolve-review](./resolve-review/SKILL.md)**: Validate review findings against the code, fix the accepted ones test-first at agreed seams, and commit each fix separately.
