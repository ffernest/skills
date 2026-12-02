# `setup-enhanced-workflows`: how the reviewer is configured and verified

Ticket 16 of the enhanced workflows adds the separate setup step the spec asks for (story 90). These decisions record what it writes, what it proves before it says done, and who may consent to what. They build on [ADR 1000](./1000-downstream-enhanced-workflows-baseline.md) (config stays out of upstream files, only the user holds authority).

## Decisions

1. **One file, and no other.** Setup writes `docs/agents/review-config.json` and nothing else. It does not run, wrap or edit `setup-matt-pocock-skills` or anything that skill wrote (`CLAUDE.md`, `AGENTS.md`, the rest of `docs/agents/`). It is user-invoked and tells the user to run the upstream setup first when `docs/agents/issue-tracker.md` is missing. It commits nothing: reviews refuse a dirty tree, so it says when the config is uncommitted and the user commits it.

2. **The helper writes the file, the skill only asks.** `config-write` composes the config, validates it against `review-config.schema.json` and the rule the schema cannot say (an adapter belongs to external mode alone), and writes it atomically. The skill never edits the file by hand, so a schema-invalid config cannot be written, and the bytes are the same for the same answers (one fixed key order), which keeps a rerun from showing up as a diff.

3. **Setup is done only when the reviewer is shown to run.** For `external-cli`, `config-write` runs the adapter's `probe` before it writes a byte: a login check where the program has one (`codex login status`), then a one-word question with no tools, in an empty temporary directory, so no code of the repository is sent. The probe is data in the adapter file, like its argv, and has its own parsers. Each failure has its own `reason`: `reviewer-missing` (program not on the `PATH`), `reviewer-not-logged-in`, `model-unavailable`, `model-mismatch` (the host served another model), `model-unverified`, `reviewer-timeout`, `reviewer-failed`. A refusal leaves the config as it was. For `internal`, only the host can say whether its subagent tool serves the model, so the skill dispatches one fresh subagent on the model with a one-word prompt and writes nothing if it cannot.

4. **Full model IDs, as in review.** An adapter's `modelPattern` is checked before the probe, so an alias is refused without running anything. The probe's evidence is the same as a review's: `claude -p` is `host-verified` from `modelUsage`, and `codex exec` is `requested-unverified`.

5. **Consent comes before the probe.** The probe is a request to the provider too, and a config that names an adapter missing from `authorizedAdapters` could never run a review (`adapter-not-authorized`). So `config-write` refuses an external reviewer the config does not authorise, before running anything, and `--authorize` is the only way to add the adapter. Only the user's yes may pass it, so the skill is user-invoked, asks the question in plain words and carries the flag, and the policy test (extended by this ticket) fails if a model-invoked skill carries `config-write`. A rerun keeps a consent the user already gave. `--revoke` withdraws one, and not the one the reviewer in use depends on.

6. **A rerun changes only what was asked.** `config-write` starts from the config on disk and applies the options it was given, so the round budget, the quality gates, other adapters' consent and an external reviewer's time limit survive a change of model. Switching to `internal` drops the adapter and time limit, which that mode refuses, and keeps the consent. The reviewer is verified again every time, so a reviewer that has logged out since is caught on the next setup. `reviewer-check` does the same verification without writing.

7. **An invalid config is the user's to discard.** `config-show` reports an invalid file instead of refusing, and `config-write` leaves it as it is (`config-invalid`) unless the user asks for `--replace-invalid`. It may hold work, and an uncommitted file is not in git.

8. **The config holds the repository's policies, the run holds the run's.** Setup asks for the round budget, the quality gates and an external reviewer's time limit, the keys the config schema has. The checkpoint frequency and the reviewer budget stay in the run plan that `implement-spec-reviewed` pre-flight writes with the user (ADR 1005), since they differ from one run to the next. The spec's wording ("a repository-level config file declares ... checkpoint frequency, reviewer budget") is satisfied by the plan, which is what the run reads.

## Consequences

- A reviewer that the probe verifies can still fail in a review: the probe has no tools and a one-word answer, so it proves the program, the login and the model, not the review's shell, its time limit or the schema-enforced output.
- The probe sends a short fixed prompt to the provider. It sends nothing of the repository, but it does spend a request, so setup and `reviewer-check` are not free.
- The orchestrators that need a config now tell the user to run `/setup-enhanced-workflows` instead of improvising one.
- The `claude` probe's classification reads the host's error text for its kind (`Not logged in`, `selected model`) and never repeats it. A host that words these differently is `reviewer-failed`, which is a safe refusal and a reason to update the parser.
