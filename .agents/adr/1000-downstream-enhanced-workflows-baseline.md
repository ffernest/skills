# Downstream enhanced workflows: layout, packaging, review and authority baseline

This repo is a downstream extension of `mattpocock/skills` that adds the enhanced engineering workflows described in [`docs/enhanced-workflows-design.md`](../../docs/enhanced-workflows-design.md). Discovery against upstream `fe3b143` (plugin version 1.3.2) found that the design's proposed placement and packaging would edit upstream-owned files on every change, turning each upstream merge into a conflict. These decisions keep `upstream-sync` mergeable and keep authority with the human. They supersede the design document where the two disagree.

Downstream ADRs are numbered from 1000 so they never collide with upstream's sequence.

## Decisions

1. **New bucket.** Downstream skills live in a new bucket, `skills/enhanced/`, not beside upstream in `skills/engineering/`. A promoted upstream bucket requires edits to `README.md`, `.claude-plugin/plugin.json`, the bucket `README.md`, `ask-matt` and `docs/engineering/`, all upstream-owned. `scripts/link-skills.sh` already links any bucket other than `deprecated/` and `misc/`. Shared schemas and templates live inside the skill that owns them, per [`.agents/invocation.md`](../invocation.md).

2. **Full bundle, installed instead of upstream.** The downstream distribution carries the upstream skills plus ours. Users uninstall the upstream plugin or skills.sh copies first, so no skill is registered twice.

3. **Generated distribution, downstream-owned manifests.** The root `.claude-plugin/plugin.json` and `marketplace.json` stay upstream's. A build step generates the distribution with real copied files (Codex drops symlinks on install, see [ADR 0002](./0002-ship-as-a-claude-code-plugin.md)) and its own manifests under distinct identities. Antigravity needs its own manifest or a tested conversion: `agy plugin validate` rejects upstream's `marketplace.json` because it expects `source` as an object.

4. **Independent review re-implements the two axes.** Upstream `code-review` spawns its own subagents on the harness default model and returns prose, so a dispatcher cannot choose its reviewer model, route it to an external CLI or MCP, or read structured findings from it. `independent-review` re-implements the Standards and Spec axes against our structured request and report contract, citing `code-review` as the reference and keeping its rule that the axes are never merged or re-ranked. Upstream `code-review` stays unchanged.

5. **Local ticket status.** On the local-markdown tracker, `Status: resolved` means done. Upstream defines `resolved` only for wayfinder tickets and gives no instruction to tick acceptance checkboxes, so our completion gate does both explicitly: it sets `resolved` and ticks each criterion it verified. Reopening sets the native implementable status (`ready-for-agent`) and unticks only criteria shown to fail. The ticket template is unchanged; the parser accepts both `Status:` and `**Status:**`.

6. **TDD seams are agreed up front.** Upstream `tdd` forbids tests at seams the user has not confirmed, which stalls unattended implementers. `implement-reviewed` and `review-resolve` agree the seams with the user before dispatching work, and pass the agreed seams to every implementer.

7. **Review reports are committed.** Reports under `.scratch/<feature>/reviews/` are versioned with the tickets they describe. They must not contain secrets or unnecessary source excerpts.

8. **Downstream config stays out of upstream files.** `CLAUDE.md` and `.gitignore` stay as upstream ships them. Repo config for this downstream lives in `CLAUDE.local.md` (committed), with `GEMINI.md` as a symlink to it for Antigravity, and in `docs/agents/issue-tracker.md` and `docs/agents/domain.md`. Local-only ignores go in `.git/info/exclude`.

9. **Only the user holds authority.** Only the user approves waivers, new tickets and spec changes. Model-invoked skills never grant these; when one is needed, the workflow stops as BLOCKED and asks.

## Consequences

- Codex reads only `AGENTS.md` (a symlink to upstream `CLAUDE.md`) or `AGENTS.override.md`, which replaces rather than supplements it. Codex sessions in this repo therefore do not see the downstream config. Repo work runs in Claude Code or Antigravity until that matters.
- Upstream's invocation rule still binds: a user-invoked skill can never call another user-invoked skill. The four orchestrators are user-invoked; every supporting skill they call is model-invoked, and none of them calls upstream `implement` or `implement-spec`.
- The design's §13 layout (`skills/engineering/...`, top-level `schemas/`, `templates/`, `tests/`) is replaced by decision 1.

## Evidence (2026-12-01)

- Claude Code 2.1.333 loads a committed `CLAUDE.local.md` in this repo alongside `CLAUDE.md`.
- Antigravity CLI 1.5.21 loads `AGENTS.md` and `GEMINI.md` (including the symlink), discovers workspace `.agents/skills/` and global `~/.agents/skills/`, hides `disable-model-invocation: true` skills from the model while still running them as `/name` in print mode, and honours `--json-schema` with a `structured_output` field. Its JSON output carries no model identity, so the reviewer's model is self-reported only.
- Codex 0.172.0 loads `AGENTS.override.md` in place of `AGENTS.md`.
