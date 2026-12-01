# Packaging and reviewer adapters: research (2026-12-01)

Versions: Claude Code 2.1.333, codex-cli 0.172.0, cursor-agent 2026.07.01-41b2de7 (logged in later; see the Cursor addendum), agy 1.5.21. Probes ran in a disposable scratch dir with tiny probe skills. Installs used `CLAUDE_CONFIG_DIR=<scratch>` and `HOME=<scratch>` so global config stayed untouched.

## 1. Codex and Cursor: subagent model choice and skill discovery

**Answer.** Both can pick a model per subagent. Codex can do it per spawn, but its v2 spawn forks the parent history by default. Codex hides a skill from the model only through `policy.allow_implicit_invocation: false`, and it ignores `disable-model-invocation`. Cursor honours `disable-model-invocation`.

Codex:
- `spawn_agent` takes `model` and `reasoning_effort` when model overrides are exposed. v1 has `fork_context` (omitted means a fresh context). v2 has `fork_turns`, which "Defaults to `all`", so a fresh context needs `fork_turns: "none"` (`codex-rs/core/src/tools/handlers/multi_agents_spec.rs`). Custom agents in `.codex/agents/*.toml` can set `model` and `model_reasoning_effort` but not `sandbox_mode` (https://learn.chatgpt.com/docs/agent-configuration/subagents). The Done list does not show which model ran.
- Skills are discovered in `.agents/skills` from cwd up to the repo root, `$HOME/.agents/skills`, `/etc/codex/skills`, system skills and plugins. Explicit invocation is `$name` or `/skills` (https://learn.chatgpt.com/docs/build-skills).
- Plugins: `.codex-plugin/plugin.json`, falling back to `.claude-plugin/plugin.json`. `skills` is a path or a string array (`codex-rs/core-plugins/src/manifest.rs`). Marketplace files are looked up at `.agents/plugins/marketplace.json`, `.claude-plugin/marketplace.json` and `.cursor-plugin/marketplace.json`, with Local, Url and GitSubdir sources that take a ref (`core-plugins/src/marketplace.rs`). `codex plugin marketplace add` accepts `owner/repo[@ref]`, `--ref` and `--sparse` (`--help`).

Cursor (its docs now redirect to docs.grok.com):
- Subagents are `.cursor/agents/*.md` or `.claude/agents/*.md` files. Frontmatter `model` is `inherit` (the default) or a specific model ID, and `readonly` is also available. Subagents "start with a clean context". `cursor-agent` reads project subagents only, not ones in the home folder (https://docs.grok.com/build/agents-window/subagents).
- Skills are read from `.agents/skills`, `.cursor/skills`, the matching `~/` paths, and for compatibility `.claude/skills` and `.codex/skills`. `disable-model-invocation: true` means "only included when explicitly invoked via `/skill-name`" (https://docs.grok.com/build/agents-window/skills).
- Plugins: `.cursor-plugin/plugin.json` with `skills` as a "string or array", and `.cursor-plugin/marketplace.json` (https://docs.grok.com/build/agents-window/reference/plugins). `cursor-agent --plugin-dir` loads a plugin locally.

Verified empirically: with probe skills in `.agents/skills`, Codex (`gpt-6-luna`) listed `probe-visible` and `probe-hidden` (the latter has only `disable-model-invocation: true`) and did not list `probe-policy` (`allow_implicit_invocation: false`). In the same repo, Claude listed `probe-visible` and `probe-policy`. So each harness needs its own flag, as `.agents/invocation.md` already requires.
From docs/source only: all of the Cursor findings, and the Codex spawn parameters.
Unknown: whether Codex exposes spawn model overrides in the default config (`expose_spawn_agent_model_overrides`), and how Cursor treats an `agents/openai.yaml` policy.

## 2. Claude Code: pinned marketplace sources, subdirectories and `strict`

**Answer.** Yes on all counts, but `strict: false` does not do what was assumed.
- Marketplace sources accept `owner/repo`, `owner/repo@ref` or `owner/repo#ref`, and git URLs with `#ref`. `ref` can be a branch, a tag or (from v2.1.324) a full SHA (https://code.claude.com/docs/en/plugins/marketplace-reference.md, "Marketplace sources").
- A plugin entry can point at `./subdir` in the same repo, at `git-subdir` (`url`, `path`, `ref`, `sha`), or at `github` or `url` sources pinned with `ref` and `sha`. Release channels are two marketplaces with different names whose entries point at different refs (host-marketplace.md, "Run release channels").
- When there is no `plugin.json`, "the entry is the manifest regardless of `strict`". `strict: false` only turns component fields that the entry and `plugin.json` both declare into a load-time conflict.

Verified empirically: `claude plugin marketplace add mattpocock/skills#v1.3.2` and `...@main` both cloned the requested ref and wrote `{"source":"github","repo":"mattpocock/skills","ref":...}`. A local marketplace entry with `"source":"./pkg"`, no `plugin.json`, and `"skills":["./skills/a/probe-a","./skills/b/probe-b"]` validated, installed, and loaded exactly those two skills, excluding a third skill on disk.
Unknown: whether the in-session `/plugin` UI treats `@ref` the same way.

## 3. Antigravity (`agy`) plugin packaging

**Answer.** `agy plugin install` converts this repo correctly, but a marketplace needs a native manifest plus a zip archive.
- `agy plugin validate .` on this repo reports: "no plugin.json found at the plugin root or in .antigravity-plugin or .gemini-plugin. This looks like a Claude Code plugin: `plugin install` converts it".
- `HOME=<scratch> agy plugin install <copy of repo>` and `agy plugin install https://github.com/mattpocock/skills/tree/v1.3.2` both installed exactly the 27 promoted skills. The converted root `plugin.json` keeps the `skills` array. The whole repo tree was copied, but `misc/` and `in-progress/` were not loaded.
- Native manifest: `plugin.json` at the root, or `.antigravity-plugin/plugin.json`, which takes precedence. `skills` is a string or an array of directories "loaded in addition to the default `skills/` folder". `author` is a string or `{name,url}` (https://antigravity.google/docs/build-plugins). Copying the Claude fields into `.antigravity-plugin/plugin.json` validated with 27 skills. `AGENTS.md` and `GEMINI.md` produce a "never loaded" warning, because plugin rules come only from `rules/`.
- Native marketplace format, from the official catalog `https://www.gstatic.com/antigravity/plugins/marketplace.json`: each entry needs `name` and `version`, plus `source: {"type":"archive","url":"https://...zip","sha256":"..."}`. The validator rejects string sources ("cannot unmarshal string"), `local` sources, entries without `sha256`, non-https URLs and entries without `version`. A GitHub tag zip with the correct sha256 fetched, but failed because the zip had no native `plugin.json`, so marketplace validation does not run the conversion.

Unknown, not run: how a custom marketplace is registered. The binary has an `agy-plugin-marketplaces` list of `name=url` pairs whose defaults are the two Google catalogs, and `agy plugin link <mp> <target>` rejected an unregistered name. Next test: `HOME=<scratch> agy plugin install enhanced-engineering-skills@<mp>` after setting that key in `<scratch>/.gemini/antigravity-cli/settings.json`.

## 4. First external reviewer adapter

| Route | Schema enforced | Read-only | Model evidence | Timeout / exit | Writable copy |
|---|---|---|---|---|---|
| `codex exec` | `--output-schema` (verified) | `-s read-only` blocked a write with "operation not permitted" (verified) | text header `model: gpt-6-luna` (the requested model, not server-proven). `--json` events carry none | no built-in timeout; external `timeout` gave 124 with an empty `-o`. Bad model exits 1 | `-C <copy> -s workspace-write`, `--worktree` |
| `codex exec review` | `--output-schema`, `-m` | no `-s` flag | as above | as above | n/a |
| `codex review` | none; no `-m` | config only | none | none | n/a |
| `claude -p` | `--json-schema` gives `structured_output` (verified) | `--permission-mode dontAsk` with write tools disallowed: nothing was written (verified), but the model tried the **Agent** tool, so disallow `Agent` too | **`modelUsage` keys name the served model** (verified) | `--max-budget-usd` only. Bad model exits 1 | `-w` worktree or a copy dir |
| `cursor-agent -p` | no schema flag | `--mode plan` or `ask`, `--sandbox enabled` | unknown | unknown | `-w` |
| `agy -p` | `--json-schema` (verified), but the low model's `structured_output` contradicted its prose | `--mode plan`, `--sandbox` | none in JSON | `--print-timeout` exits 3 with `DEADLINE_EXCEEDED`; bad model exits 1 | copy dir |

Notes:
- **`claude -p --model haiku --permission-mode plan` ran `claude-sonnet-5-5`.** `modelUsage` exposed the swap. A full ID (`claude-haiku-4-5`) was honoured in plan mode, so use full IDs and check `modelUsage`.
- `agy -p` takes the next argument as its prompt, so `-p` must come last.
- Auth: Claude supports `ANTHROPIC_API_KEY` or `setup-token` (`--bare` reads only the key). Codex uses `codex login` (ChatGPT account here). Cursor uses `CURSOR_API_KEY`. agy uses Google login.
- MCP: Codex 0.172.0 has no `mcp-server` subcommand and `codex-rs` has no mcp-server crate, only the experimental `app-server`. `claude mcp serve` exposes Claude Code's tools, not a reviewer you can pick a model for. `agy acp` is an ACP stdio server. None was tested.

## Recommendation

Make the first adapter **`claude -p`**, run from a Codex or Antigravity orchestrator. Use: `claude -p --model <full-id> --output-format json --json-schema <file> --permission-mode dontAsk --disallowedTools "Bash Edit Write NotebookEdit Agent" --no-session-persistence`, under an external timeout, in a pinned read-only checkout. It is the only route that returns schema-enforced output and server-side evidence of the model (`modelUsage`). Reject a report whose `modelUsage` keys differ from the configured model. Second choice: `codex exec -m <id> -s read-only --ephemeral --output-schema <file> -o <file>`, with the model recorded as requested but unverified.

## Still unknown

- Cursor exit codes and timeout behaviour (headless fields and model evidence are in the addendum).
- How to register an agy custom marketplace, and whether agy honours `@ref` or tree refs.
- Why plan mode swaps the `haiku` alias (possibly a setting on this machine).
- Codex default exposure of spawn `model` overrides, and v2 `fork_turns: "none"` in practice.
- Native Codex and Cursor plugin installs of the generated downstream bundle.

## Addendum: Cursor headless, verified empirically (2026-12-01)

`cursor-agent` 2026.07.01-41b2de7, logged in, probes in a disposable git repo under the session scratchpad.

- **Skill discovery:** workspace `.agents/skills/` and `.cursor/skills/` are both discovered, alongside global skills. A `disable-model-invocation: true` skill is hidden from the model's list. (Command: `cursor-agent -p "List ... skills" --model gpt-5.3-codex-low --output-format json --trust --mode ask`.)
- **Model selection:** `--model <id>` is accepted and `cursor-agent models` lists the account's IDs (Codex, GPT, Claude, Grok, Composer families). The JSON result carries `session_id`, `request_id` and `usage` but no model identity, so the model is requested, not proven.
- **Structured output:** there is no `--json-schema` or output-schema flag, so a report schema can only be asked for in the prompt and validated afterwards.
- **Read-only is not enforced by `--mode plan`:** asked to create a file in plan mode, the model said it was switching to execution mode and wrote the file. `--mode ask` refused the same request in three runs, but that is the model declining, not a sandbox. `--sandbox enabled` restricts shell commands and was not shown to block file edits.
- **Consequence:** a Cursor adapter must run in an isolated disposable copy and reject any report whose source tree changed, as the design's mutation check (T04) already requires. Cursor ranks below `claude -p` and `codex exec` as a reviewer adapter.

## Addendum: bundle ref probes (2026-12-01)

Claude Code 2.1.333 and codex-cli 0.172.0. The probe marketplace had one entry with a `skills` array and no `plugin.json`, a `dist` branch and a `probe-v1` tag. `git http-backend` served it over HTTP on localhost, with isolated homes and config directories. Claude Code could not clone over git's dumb HTTP protocol ("does not support shallow capabilities"), and `claude plugin marketplace add` rejected a `file://` URL.

- **Added with:** `claude plugin marketplace add <url>#<ref>` and `codex plugin marketplace add <url> --ref <ref>`. The `owner/repo@ref` shorthand was not exercised here; section 2 covers it for Claude Code, and Codex's `--help` documents it.
- **After a second commit and tag were pushed:** `claude plugin marketplace update` plus `claude plugin update`, and `codex plugin marketplace upgrade`. On `dist`, both installed the new content. On the tag, both kept the old.
- **Versions:** Claude Code reported the commit SHA as the installed version for a git source with no `version`, and `unknown` for a local directory source. Codex reported `local`.
- **Native Codex install** of an entry with no `plugin.json` worked: Codex wrote its own `.codex-plugin/plugin.json` into its cache.

