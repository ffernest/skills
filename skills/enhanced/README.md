# Enhanced

Downstream skills, shipped only in the `enhanced-engineering-skills` bundle ([ADR 1000](../../.agents/adr/1000-downstream-enhanced-workflows-baseline.md)). The upstream plugin does not carry them.

- **[review-resolve](./review-resolve/SKILL.md)** (user-invoked): Audit one ticket against the current code, with an independent reviewer. Only `--mode audit` works so far.
- **[independent-review](./independent-review/SKILL.md)**: Get a review from a reviewer in a fresh context on the configured model, and record its schema-checked report. Owns the helper CLI and the report schemas.
- **[acceptance-audit](./acceptance-audit/SKILL.md)**: Audit whether the code at a pinned commit meets a ticket's acceptance criteria, with evidence for each.
