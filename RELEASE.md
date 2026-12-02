# enhanced-engineering-skills 0.1.0

Built from source commit `4a29971bbe5916a1d85cb28cb3fe7bc56673f86c`, after every gate below passed on that commit.

Upstream baseline: mattpocock/skills `fe3b143d813e0d9f0b22531e4e4c5f239745d643` (plugin version 1.3.2).

## Hosts gated

- claude: 2.1.334 (Claude Code)
- codex: codex-cli 0.172.0
- cursor: 2026.12.02-5c6ebdc
- antigravity: 1.5.22

## Not gated in this release

None.

## Gates passed

- frontmatter (all)
- upstream-contract (all)
- downstream-tests (all)
- claude-validate (claude)
- claude-install (claude)
- codex-install (codex)
- cursor-install (cursor)
- antigravity-install (antigravity)

Release zip `enhanced-engineering-skills-0.1.0.zip`: sha256 `cb175781a20ba5ed4908a968f2a5344206b907325288fcb5c89a803ed4d4e227`.

## Host capabilities

# Enhanced bundle: release compatibility matrix

What each host was actually shown to do with the generated `enhanced-engineering-skills` bundle (see [ADR 1000](../.agents/adr/1000-downstream-enhanced-workflows-baseline.md)). A cell says **verified** only for something run against that host and version on 2026-12-02. Anything else says **not tested**, **unsupported** or **from earlier evidence**, and names where the evidence lives.

Installation compatibility (the host discovers the skills and a person can invoke them) is kept apart from execution compatibility (the host can run an independent reviewer). Installing proves nothing about the second.

## Hosts and versions

| Host | Version tested | Where the version comes from |
| --- | --- | --- |
| Claude Code | 2.1.334 (CI pins 2.1.333) | `claude --version` |
| Codex | codex-cli 0.172.0 | `codex --version` |
| Antigravity CLI | `agy` 1.5.21 | `agy --version` |
| Cursor CLI | `cursor-agent` 2026.12.01-2cce722 | `cursor-agent --version` |
| skills.sh CLI | `skills@1.10.0`, on Node 22.17.1 (it asks for 22.20 and only warns) | `npx skills@1.10.0` |

## Install routes

The generated bundle holds one manifest per host, all naming the same skills (the build refuses to write anything where two skills share a name or a user-invoked skill lacks either invocation flag):

| Host | Manifest in the bundle | Local install route | Published route |
| --- | --- | --- | --- |
| Claude Code | `.claude-plugin/marketplace.json` (the entry is the manifest, no `version`) | `claude plugin marketplace add <bundle>` then `claude plugin install enhanced-engineering-skills@enhanced-skills` | `<git url>#dist` or `#enhanced-vX.Y.Z`, **not tested** against `github.com`: only a local remote was exercised (below) |
| Codex | the same file | `codex plugin marketplace add <bundle>` then `codex plugin add enhanced-engineering-skills@enhanced-skills` | as above, **not tested** |
| Antigravity CLI | `.antigravity-plugin/plugin.json` | `agy plugin install <bundle directory>` | **unsupported** for a custom marketplace (below); `agy plugin install <github tree URL>` **not tested** |
| Cursor CLI | `.cursor-plugin/plugin.json` | `cursor-agent --plugin-dir <bundle>` for a session, or `npx skills@1.10.0 add <bundle> -a cursor -y` for a workspace | `npx skills add <git url>#dist -a cursor`, **not tested** against `github.com` (the local-remote check is below); `cursor-agent plugin marketplace add <git url>` registers the repo against the account, so it was **not run** |

`--version X.Y.Z` on the build writes the release version into the Antigravity and Cursor manifests only. `--zip-dir <dir>` also writes `enhanced-engineering-skills-X.Y.Z.zip` and `enhanced-engineering-skills-X.Y.Z.zip.sha256`. The zip is deterministic (sorted paths, a fixed timestamp, each file's executable bit kept), so one digest names one release. That holds for one Node and zlib build: deflate output can differ between zlib versions, so a digest is only comparable for a zip built by the same toolchain, and the published digest is the one in the release.

## What was verified

| Check | Result |
| --- | --- |
| `claude plugin validate <bundle> --strict` | Passes. |
| Claude Code and Codex install into isolated homes (`smoke-install.mjs`) | 38 skills load once each, and the five user-invoked orchestrators are hidden from the model, on both. |
| `agy plugin validate <bundle> --strict` | Passes with 38 skills. One note, no logo, which `--strict` does not fail on. |
| `agy plugin validate <release zip> --strict` | Passes with 38 skills, from the zip alone. |
| Antigravity native install, isolated home (global scope, T25) | `agy plugin install <bundle>` writes one folder under `~/.gemini/config/plugins/` and `agy plugin list --json` shows the plugin once with each of the 38 skills once. |
| Antigravity upgrade and rollback (T26) | Reinstalling over an install reports "replaced existing installation" (the script asserts the message). Upgrading to a bundle that dropped a skill and changed another leaves the new version, the changed copy and 37 skills. Rolling back restores the 38 skills and the original copy. One plugin folder throughout. |
| Antigravity workspace discovery (T24) | With the bundle's skills copied into `<workspace>/.agents/skills/`, `agy -p /skills` lists each exactly once. 11 of the 38 are not installed globally on the test machine, and a control workspace did not list them, so those 11 prove the workspace was read. No model call is made. |
| Cursor plugin, local checkout in a disposable workspace (T23) | `cursor-agent --plugin-dir <bundle>` makes the 6 model-invoked downstream skills visible to the model. A control run without the flag lacks them (the check counts only skills the control did not show). None of the 5 user-invoked ones is shown. Model `gpt-5.3-codex-low`, one call each for the control and the plugin run. |
| Cursor skills.sh route, local checkout in a disposable workspace (T23, T26) | `skills add <bundle> -a cursor -y` writes the 38 skills to `.agents/skills/`, each once. Adding an upgraded bundle overwrites the changed skill. A rollback restores the dropped skill and the original copy. |
| Publish to a local bare remote, then verify (ticket 18, T30) | `publish-release.mjs` added one orphan commit to `dist` and an annotated tag in one atomic push. `verify-release.mjs` found the tag annotated and on `dist`, the record and notes complete, and a rebuild from the recorded source SHA identical to the commit. The remote refuses non-fast-forward pushes and deletions. |
| Install from the published refs, served from a local bare remote over localhost HTTP (ticket 18, T21, T22, T23) | From `dist` and from the tag: Claude Code 2.1.334 and codex-cli 0.172.0 each load the 38 skills once, with the user-invoked ones hidden from the model, and `skills@1.10.0 add <url>#<ref> -a cursor` writes the 38 skills once each. The release carried gates that always pass, so this proves the routes, not a release. It is **not** the install from `github.com/ffernest/skills`. |

CI runs the build, `claude plugin validate --strict`, the frontmatter check, both unit suites, the upstream contract check, `smoke-install.mjs` (Claude Code and Codex) and `smoke-native.mjs cursor-skills`, and in a second job the upstream merge rehearsal ([how releases are cut](./enhanced-release.md)). The Antigravity checks and the two live checks are run on a person's machine with `node scripts/enhanced/smoke-native.mjs antigravity antigravity-workspace cursor-plugin`: `agy` installs by an unpinned `curl | bash`, which CI should not run, and the live checks need a login.

## Reviewer adapters

Nothing in this ticket changed an adapter. The rows below come from [ADR 1000](../.agents/adr/1000-downstream-enhanced-workflows-baseline.md) and the [research note](../.scratch/enhanced-workflows/research/packaging-and-adapters.md), and tickets 04 and 10 test the first two.

| Adapter | Status | Model evidence | Limitations |
| --- | --- | --- | --- |
| `claude -p` | First adapter | Server-side: `modelUsage` names the model that ran, and a report naming another model is rejected. | Needs `ANTHROPIC_API_KEY` or a `setup-token`. Pass a full model ID, not an alias. |
| `codex exec` | Second adapter, for a non-Claude reviewer | The model is recorded as requested, not verified. | Sandbox `read-only` and the output schema are enforced. Needs `codex login`. |
| `cursor-agent -p` | Not an adapter | None: its JSON carries no model identity. | No schema flag, and `--mode plan` wrote a file when asked to. |
| `agy -p` | Not an adapter | None: its JSON carries no model identity. | `structured_output` contradicted its own prose in one run. |

## Limitations

- **Antigravity has no custom marketplace.** A marketplace entry takes only an `archive` source (an https zip URL plus a `sha256`), and `agy plugin install <plugin>@<marketplace>` answers `unknown marketplace` for any name that is not one of Google's. In 1.5.21 the only setting that mentions marketplaces is a server-side flag: `agy --settings '{"agy-plugin-marketplaces": [...]}'` fails with `unknown setting`, and the same key in `~/.gemini/antigravity-cli/settings.json`, or in an environment variable of that name, left the error unchanged. `agy plugin validate` also rejects an `http` source. So the release zip and digest are ready for a marketplace entry, and no route a user could register themselves exists. `agy plugin install` itself takes a directory (a zip file is refused), so the supported way to install the release is to unzip it.
- **A skills.sh upgrade leaves dropped skills behind.** `skills add` overwrites what changed but never deletes a skill the new bundle no longer has, and `skills update --prune` reported "No project skills to update" for a local source. A skill dropped or renamed upstream therefore stays installed under its old name until `skills remove <old-name>` runs. Antigravity's reinstall does not have this problem.
- **Antigravity global skill folders and the App and IDE were not exercised.** The global native plugin install is verified through `agy plugin list`, because an isolated home has no login and `/skills` needs one. Discovery from `~/.agents/skills` was observed on 2026-12-01 (ADR 1000, evidence), not on this run. The Antigravity App and IDE were not run.
- **Hiding user-invoked skills from the Antigravity model is from earlier evidence** (ADR 1000), checked there on workspace skills. It was not re-checked on a plugin-installed copy.
- **Cursor's `/name` invocation of a hidden skill was not exercised**, and neither was `skills add -g` or the Cursor App and IDE.
- **Cursor's model is requested, not proven.** The check asks for `gpt-5.3-codex-low`, set with `CURSOR_MODEL`, and Cursor reports no model identity.
- **Do not install the upstream plugin beside this one.** Each route registers every skill under its own name, so the two installs would register each upstream skill twice (ADR 1000, decision 2). Remove the upstream install first.
