# Install the enhanced bundle

`enhanced-engineering-skills` is Matt Pocock's skills plus the enhanced workflows, installed **instead of** the upstream plugin. A plugin is managed by the host, which can update it; skills.sh copies files you own and update by hand. Pick one route per agent. Installing the upstream plugin beside this one registers every upstream skill twice, so remove it first.

Releases live on two refs of `ffernest/skills`: the `dist` branch moves with each release, and the tag `enhanced-vX.Y.Z` never moves. Use `dist` to follow releases and a tag to stay put. Both are built from a tested commit by [`publish-release.mjs`](./enhanced-release.md).

> **Not yet tested against github.com.** The commands below were run against a local copy of the published layout (Claude Code 2.1.334, codex-cli 0.172.0, skills@1.10.0), not against the real `ffernest/skills`. Until the first release is published and verified, treat them as the intended routes. See [the compatibility matrix](./enhanced-compatibility-matrix.md).

## The quick way: install for every agent you have

From a checkout of this repository:

```bash
node scripts/enhanced/install.mjs
```

It looks for `claude`, `codex`, `cursor-agent` and `agy` on your `PATH`, prints the commands it would run for each one it finds, and runs nothing. In a terminal it asks first. Run it again with `--yes` to go ahead without asking:

```bash
node scripts/enhanced/install.mjs --yes                          # follow releases (the dist branch)
node scripts/enhanced/install.mjs --yes --ref enhanced-v0.1.0    # pin a release
node scripts/enhanced/install.mjs --yes --host claude --host codex   # only these
```

- A host that already has the upstream `mattpocock-skills` plugin is **blocked** and left alone. Remove that plugin yourself, then run it again.
- Hosts are independent. One failing does not stop the next, and the exit code is 1 if any failed or was blocked.
- Cursor's install goes into the project in the current directory, so run it from the project you want the skills in. The others install for your user.
- Running it twice is safe: Claude Code and Codex answer "already installed". Whether a re-run with a different `--ref` moves a host to the new ref was not verified; to be sure, remove the marketplace (`claude plugin marketplace remove enhanced-skills`, `codex plugin marketplace remove enhanced-skills`) first.

## One agent by hand

### Claude Code

```bash
claude plugin marketplace add https://github.com/ffernest/skills.git#dist
claude plugin install enhanced-engineering-skills@enhanced-skills
```

To take a new release, run `claude plugin marketplace update enhanced-skills` and then `claude plugin update enhanced-engineering-skills@enhanced-skills`. Whether Claude Code runs that on its own was not tested. For a pinned release use `#enhanced-v0.1.0`, which stays on that release.

### Codex

```bash
codex plugin marketplace add https://github.com/ffernest/skills.git --ref dist
codex plugin add enhanced-engineering-skills@enhanced-skills
```

To take a new release, run `codex plugin marketplace upgrade`. Whether Codex runs that on its own was not tested. For a pinned release use `--ref enhanced-v0.1.0`.

### Cursor (manual updates)

```bash
npx skills@1.10.0 add https://github.com/ffernest/skills.git#dist -a cursor -y
```

Run it in the project you want the skills in. To update, run it again; skills this release dropped stay behind until you run `npx skills@1.10.0 remove <name>`.

### Antigravity (manual updates)

Antigravity has no custom marketplace, so it installs from a directory:

```bash
git clone --depth 1 --branch dist https://github.com/ffernest/skills.git enhanced-skills
rm -rf enhanced-skills/.git
agy plugin install ./enhanced-skills
```

To update, repeat it: a reinstall replaces the old copy.

## Then set up the workflows

In each repo, run your agent's `/setup-matt-pocock-skills` once (it writes the issue tracker docs), then `/setup-enhanced-workflows` (it picks and checks the independent reviewer).
