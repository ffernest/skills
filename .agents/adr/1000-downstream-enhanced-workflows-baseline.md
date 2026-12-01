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

## Update, 2026-12-01: adapters, bundle layout and fresh contexts

Evidence: [`.scratch/enhanced-workflows/research/packaging-and-adapters.md`](../../.scratch/enhanced-workflows/research/packaging-and-adapters.md).

### External reviewer adapter order

1. **`claude -p`** first: `--model <full-id> --output-format json --json-schema <file> --permission-mode dontAsk --disallowedTools "Bash Edit Write NotebookEdit Agent" --no-session-persistence`, under an external timeout, in a pinned checkout. It is the only route with schema-enforced output and server-side model evidence (`modelUsage`). Always pass a full model ID: under plan mode the `haiku` alias ran a Sonnet model. Reject a report whose `modelUsage` names a different model, and deny `Agent` as well as the write tools, because a reviewer denied `Write` tried to write through a subagent.
2. **`codex exec`** second, for a non-Claude reviewer: `-m <id> -s read-only --ephemeral --output-schema <file> -o <file>`. The sandbox blocked writes and the schema is enforced, but the model is recorded as requested, not verified.
3. **Cursor (`cursor-agent -p`) and Antigravity (`agy -p`)** are not reviewer adapters yet. Neither reports the model that ran. Cursor has no schema flag, and its `--mode plan` wrote a file when asked to. `agy`'s structured output contradicted its own prose in one run.

Every adapter, whatever its read-only flags, runs against an isolated copy and has its report rejected if the source tree changed (design test T04). No adapter claims a verified model unless the host returns server-side evidence of it.

### Generated bundle layout

The generated distribution is a directory of real copied skill folders (no symlinks) plus downstream-owned manifests, built from a tested commit:

- **Claude Code and Codex:** a `.claude-plugin/marketplace.json` entry under the downstream identity, carrying the `skills` array itself with no `plugin.json`. Claude Code treats such an entry as the whole manifest, so `strict` is not needed. Codex reads the same marketplace file.
- **Antigravity:** a native `.antigravity-plugin/plugin.json`, and, for a marketplace route, a release zip of the bundle with a `sha256`, because Antigravity marketplace entries accept only archive sources and do not convert Claude plugins.
- **Cursor:** `.cursor-plugin/plugin.json`, or skills.sh, to be verified in S0.

Pinned installs use a ref: Claude Code and Codex both accept `owner/repo@ref`. Which ref carries the generated bundle is decided in [the bundle ref update](#update-2026-12-01-bundle-ref) below, because the generated root manifests must not collide with upstream's on any branch that merges `upstream-sync`.

### Fresh contexts and invocation flags

- Codex's v2 `spawn_agent` defaults `fork_turns` to `all`, so the subagent inherits the parent's history. Every downstream skill that dispatches a Codex subagent asks for `fork_turns: "none"` (v1: omit `fork_context`), as the fresh-context rule in `CLAUDE.md` requires.
- Codex ignores `disable-model-invocation` and Claude Code ignores `allow_implicit_invocation`, both verified. Every user-invoked downstream skill carries both flags.

## Update, 2026-12-01: bundle ref

**Decision (the user's): a `dist` branch plus immutable release tags.**

- `dist` is an orphan branch that holds build output only. It shares no history with `develop`, `main` or `upstream-sync`, is never merged into or from any of them, and is never force-pushed.
- Each release adds one commit to `dist`, built from a tested commit and recording that commit's SHA, and tags the `dist` commit `enhanced-vX.Y.Z`. A tag never moves. The prefix keeps downstream tags apart from upstream's `vX.Y.Z`.
- To follow releases, install from `ffernest/skills@dist`. To pin one, install from `ffernest/skills@enhanced-vX.Y.Z`.
- The downstream marketplace entry carries no `version`. Claude Code then versions a git install by its commit SHA, so each `dist` commit counts as an update.

**Reason.** The generated root manifests live only on a branch that never meets `upstream-sync`, so they cannot collide with upstream's. The two refs give users both behaviours: a branch install moves to a new release when updated, which gets fixes to people, and a tag install stays put, which spec story 84 (installable from a pinned ref) needs. The costs are two refs to publish, which one `git push --atomic` covers, and a branch that must never be rewritten.

**Rejected.**

- *Tags on `main`*, as the layout section first put it: a tag carries its commit's tree, so `main` would have to commit the generated root manifests over upstream's.
- *`dist` without tags*: pinning would be possible by commit SHA only. Claude Code documents SHA refs, and neither harness was tested with one.
- *Tags without a branch*: no install would ever update. Upgrading would mean adding the marketplace again at the new tag.

These are rules for whoever publishes. Nothing enforces them yet.

**Evidence** ([method](../../.scratch/enhanced-workflows/research/packaging-and-adapters.md#addendum-bundle-ref-probes-2026-12-01)). Claude Code 2.1.333 and codex-cli 0.172.0, installing into isolated homes from a probe marketplace served by `git http-backend` on localhost. After a second commit and tag were published, running each harness's update command moved a `dist` install to the new content and left a tag install on the old. Whether either harness runs that update on its own was not tested.

**Publishing (the user's decision).** Nothing publishes `dist` or creates a tag yet. Ticket 18 owns publishing along with the release gates. A tag on `dist` cannot point at the tested source commit, so the commit it points at records that commit's SHA.

**Also settled by the first slice.** Both harnesses install the generated bundle from its marketplace entry with no `plugin.json`. Each loads every bundled skill once and leaves the user-invoked ones out of what the model is shown. The build cannot tell that a skill carrying neither flag was meant to be user-invoked, so each orchestrator's ticket requires a CI check that names it. The `Enhanced bundle` CI workflow checks this with `scripts/enhanced/smoke-install.mjs`. It installs from a local directory, so installing from the published `dist` ref stays untested until that ref exists.

## Update, 2026-12-01: reviewer commands, committed decisions, secret scan

The user's decisions, after the first batch of reviewed tickets (02 to 06).

1. **The reviewer runs commands itself.** The `claude -p` adapter allows the reviewer a shell in its isolated snapshot, so it chooses and runs the checks a criterion needs and reports their outcomes. The file-editing tools (`Edit`, `Write`, `NotebookEdit`) and `Agent` stay denied. This supersedes the `Bash` entry in the `--disallowedTools` list above. Why: with the shell denied, the reviewer could not run tests, so a criterion that needs one came back `UNVERIFIED`, and one live reviewer listed a code inspection as a passed test. What it costs: a shell can write outside the snapshot, reach the network and read files outside it. The source-tree mutation check still rejects a report when the source repository or the snapshot's tracked files changed, and it cannot see anything else a command did. A test outcome in a report is the reviewer's own claim, not something the CLI observed.
2. **A committed decision is an approved decision.** A `SUPERSEDED` result cites a quote from the committed spec or from a committed ADR (a `.md` file under an `adr/` directory), and an ADR may override the spec. No report field says "approved". What makes a committed document approved is decision 9: no model-invoked skill changes the spec or an ADR without the user's approval. The helper CLI cannot see who wrote a commit, so every skill that can edit those files must follow that rule.
3. **The secret scan covers well-known key formats only.** A report is rejected when it holds a key or token of a known format (cloud and model-provider API keys, access tokens, private keys, JSON web tokens). Environment variable values are not scanned, because a secret-named variable can hold harmless text. Other secrets are not detected, and ticket and spec text is not scanned.

