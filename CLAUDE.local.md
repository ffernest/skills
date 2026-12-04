# Downstream configuration

This repo is a downstream extension of `mattpocock/skills`. `CLAUDE.md` is an upstream file and stays unchanged; downstream configuration lives here instead (and in `GEMINI.md`, a symlink to this file, for Antigravity).

## Agent skills

These entries supplement the upstream `## Agent skills` block in `CLAUDE.md`.

### Issue tracker

Issues live as local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: `GLOSSARY.md` at the repo root, ADRs in `.agents/adr/`. See `docs/agents/domain.md`.

### Standards

Review reads `CODING_STANDARDS.md`: the judgement calls only. Mechanical rules are checks, listed in its first table.

### Checks

`node scripts/enhanced/check-all.mjs` runs every downstream check and the full test suite, and `--quick` skips the suite. Upstream's `package.json` stays unedited, so this is the test command. Release: `docs/enhanced-release.md`. Install: `docs/enhanced-install.md`. What was verified on which host: `docs/enhanced-compatibility-matrix.md`.
