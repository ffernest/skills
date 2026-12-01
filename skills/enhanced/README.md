# Enhanced

Downstream skills, shipped only in the `enhanced-engineering-skills` bundle ([ADR 1000](../../.agents/adr/1000-downstream-enhanced-workflows-baseline.md)). The upstream plugin does not carry them.

- **[review-resolve](./review-resolve/SKILL.md)** (user-invoked): Audit one ticket against the current code with an independent reviewer, and reopen it if the audit shows a defect. Modes `reopen` (default) and `audit`; `repair` is not built yet.
- **[independent-review](./independent-review/SKILL.md)**: Get a review from a reviewer in a fresh context on the configured model, and record its schema-checked report. Owns the helper CLI, the audit instructions and the report schemas.
- **[acceptance-audit](./acceptance-audit/SKILL.md)**: Audit whether the code at a pinned commit meets a ticket's acceptance criteria, with evidence for each.
- **[ticket-lifecycle](./ticket-lifecycle/SKILL.md)**: Read a local ticket's native status and acceptance checkboxes, or reopen it from a recorded acceptance audit, keeping every other byte.
