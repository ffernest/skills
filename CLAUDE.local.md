# Downstream configuration

This repo is a downstream extension of `mattpocock/skills`. `CLAUDE.md` is an upstream file and stays unchanged; downstream configuration lives here instead (and in `GEMINI.md`, a symlink to this file, for Antigravity).

## Agent skills

These entries supplement the upstream `## Agent skills` block in `CLAUDE.md`.

### Issue tracker

Issues live as local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: `GLOSSARY.md` at the repo root, ADRs in `.agents/adr/`. See `docs/agents/domain.md`.
