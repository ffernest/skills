# Install helper and install doc

After ticket 18 the user asked for the install story to follow upstream's, with the bundle installed for whichever of Claude Code, Codex, Cursor and Antigravity is present. These decisions say what that means. They build on [ADR 1000](./1000-downstream-enhanced-workflows-baseline.md) (a full bundle installed instead of upstream) and [ADR 1008](./1008-upstream-merge-rehearsal-and-release-gates.md) (the published refs). The user is the reader: [`docs/enhanced-install.md`](../../docs/enhanced-install.md).

## Decisions

1. **Upstream's shape, plus detection.** Upstream's install block is one command block per agent, picked by the user. The doc keeps that shape (managed routes first, skills.sh labelled "manual updates", "pick one per agent"). Detection is added on top by `scripts/enhanced/install.mjs`, which upstream does not have.

2. **Detect by program on `PATH`, show first, run on consent.** The helper looks for `claude`, `codex`, `cursor-agent` and `agy`, prints each found host's exact commands, and runs nothing without `--yes` or a yes at a terminal prompt. A host the user names with `--host` but that is absent is an error. A host that is simply absent is skipped.

3. **The upstream plugin blocks a host, and the helper never uninstalls it.** Before running a host's commands the helper reads that host's plugin list for `mattpocock-skills`. If it is there, the host is blocked and left untouched with the reason, because removing someone's plugin is not the helper's call and installing beside it registers every upstream skill twice (ADR 1000, decision 2). The check covers Claude Code, Codex and Antigravity. Cursor is not checked: skills.sh writes skills of the same names into the project, and overwrites them.

4. **Hosts are independent.** A failed step ends that host and the next host still runs. The report names each host's status (`installed`, `failed`, `blocked`, `planned`, `not-found`) and the exit code is 1 unless every host went through.

5. **Antigravity installs from a checkout.** There is no custom marketplace (the compatibility matrix), and `agy plugin install` takes a directory, so the helper clones the ref shallowly into a temporary directory, removes `.git`, installs, and deletes the checkout.

6. **Same refs and forms as the release checks.** `dist` or `enhanced-vX.Y.Z`; Claude Code `<url>#<ref>`, Codex `<url> --ref <ref>`, skills.sh `<url>#<ref>`. These are the forms `verify-release.mjs` exercises, not the `owner/repo@ref` shorthand.

## Consequences

- The helper is exercised against fake host programs, so what is tested is what it detects, orders, runs and reports. That Claude Code and Codex accept a repeated run was checked by hand in isolated homes (both answer "already installed"). Nothing was installed on the user's real hosts, and nothing was run against `github.com`.
- Cursor's install is scoped to the current directory, not the user, so the helper must be run from the project. It detects the `cursor-agent` CLI only: a Cursor App-only user is not detected.
- Whether re-running with a different `--ref` moves an installed host was not verified. The doc says to remove the marketplace first.
- The `node` the helper needs is the one the repo already requires. Someone with only a downloaded release has no helper, and uses the per-agent commands.
