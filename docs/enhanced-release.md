# Enhanced bundle: pulling upstream and cutting a release

How a maintainer takes in a newer upstream and publishes a release of `enhanced-engineering-skills`. The decisions are in [ADR 1008](../.agents/adr/1008-upstream-merge-rehearsal-and-release-gates.md) and [ADR 1000](../.agents/adr/1000-downstream-enhanced-workflows-baseline.md). What each host was shown to do is in [the compatibility matrix](./enhanced-compatibility-matrix.md).

## Pull a newer upstream

1. Advance the mirror, as the design says: on `upstream-sync`, `git merge --ff-only upstream/main`, then push it. Never put a downstream commit on it.
2. Rehearse before merging. From the branch you will merge into:

   ```sh
   node scripts/enhanced/rehearse-merge.mjs --into develop --from upstream-sync --upstream upstream/main
   ```

   It prints a JSON report and changes nothing. A failing check names itself: `merge` lists conflicts, `additive-only` lists the upstream files downstream changed, `upstream-skills-intact` lists files of an upstream skill that differ in the bundle, and each gate shows its output. CI runs the same command on every push and pull request.
3. If `upstream-contract` fails, upstream changed a skill the bundle depends on. Read `git diff <old> upstream/main -- <path>`, update the enhanced skills that depend on it, then `node scripts/enhanced/upstream-contract.mjs pin` and commit the lock with that change.
4. Merge with a merge commit (not a squash), so the next merge has its ancestry.

## Cut a release

By default a release gates all four hosts, so run it on a machine with Claude Code, Codex, Cursor and Antigravity installed, with Cursor and Antigravity logged in (their live checks read your real login; the Cursor one makes one cheap model call). To release without a host, declare the ones you gate with `--hosts claude,codex,cursor`: the tag notes then list the others under "Not gated in this release" and make no claim about them. There is no flag to skip a single gate.

```sh
node scripts/enhanced/publish-release.mjs --version 0.1.0 \
  --upstream-sync origin/upstream-sync --upstream upstream/main --dry-run
```

`--dry-run` runs every check and gate and builds the `dist` commit, and pushes nothing. Drop it to publish. It refuses when the tag exists anywhere, when the rehearsal's git checks fail, when a supported host has no gate or cannot report a version, or when a gate fails (its log path is printed). Publishing adds one commit to `dist` and the tag `enhanced-v0.1.0` in a single atomic push, with no force. Add `--zip-dir <dir>` to also write the Antigravity release zip and its sha256, which `RELEASE.json` then records.

## Verify a release

```sh
node scripts/enhanced/verify-release.mjs --remote https://github.com/ffernest/skills.git --version 0.1.0 --install
```

It fetches `dist` and the tag, checks the record, the notes and the history, rebuilds from the recorded source SHA and compares file by file, and (`--install`) installs from the branch and from the tag in Claude Code, Codex and Cursor. Antigravity has no custom marketplace, so its published route is the release zip, installed by unzipping it (see the matrix).

## Install a release

End users: see [enhanced-install.md](./enhanced-install.md), which also has the detect-and-install helper. The same commands in short:

- Follow releases: the `dist` branch. Pin one: the tag `enhanced-v0.1.0`. Each command below takes the branch or the tag as its ref. The `owner/repo@ref` shorthand was not exercised, so use the URL forms.
- Claude Code: `claude plugin marketplace add https://github.com/ffernest/skills.git#dist`, then `claude plugin install enhanced-engineering-skills@enhanced-skills`.
- Codex: `codex plugin marketplace add https://github.com/ffernest/skills.git --ref dist`, then `codex plugin add enhanced-engineering-skills@enhanced-skills`.
- Cursor: `npx skills@1.10.0 add https://github.com/ffernest/skills.git#dist -a cursor`.
- Remove the upstream plugin first: both would register each upstream skill (ADR 1000, decision 2).

## Protect the refs on GitHub

The scripts never force-push `dist` and never move a tag, but only by what they do: nothing on the remote stops another person or tool. Set a branch rule on `dist` that blocks force pushes and deletion, and a tag rule on `enhanced-v*` that blocks updates and deletion. The tests run against a remote configured that way (`receive.denyNonFastForwards`, `receive.denyDeletes`).
