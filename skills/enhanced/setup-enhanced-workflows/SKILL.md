---
name: setup-enhanced-workflows
description: "Configure this repo's independent reviewer and review policies for the enhanced workflows, and verify the reviewer can run before declaring setup done. Run after setup-matt-pocock-skills."
disable-model-invocation: true
---

# Setup Enhanced Workflows

Writes `docs/agents/review-config.json`, the one file the enhanced workflows read to learn who reviews the code, on which model, and under which policies. It is done only when the reviewer it names has been shown to run. Running it again updates the file in place.

It changes no other file. The upstream setup (`setup-matt-pocock-skills`) and everything it wrote, `CLAUDE.md`, `AGENTS.md` and the rest of `docs/agents/`, stay as they are, and you commit nothing and push nothing.

This is a prompt-driven skill around a deterministic helper. Explore, ask, verify, then write, and let the helper's refusals stand: when it refuses, tell the user its `reason` and `message`, and do not work round it.

The helper CLI is `scripts/cli.mjs` in the `independent-review` skill's folder. Call the Skill tool with `independent-review` if you do not have its path, and run the CLI with `node`, by its full path, from inside the repository. It prints one JSON object. Exit 3 is BLOCKED, exit 2 is a wrong command line, and exit 1 means the CLI failed.

## 1. Explore

- Is `docs/agents/issue-tracker.md` there? If not, the upstream setup has not run: tell the user to run `/setup-matt-pocock-skills` first, and stop. The enhanced workflows read the tickets it describes.
- Run `config-show`. It says whether the config `exists`, whether it is `valid` (with the `errors` when not), what it holds, whether it is `uncommitted`, and which `adapters` can be chosen, each with whether setup can verify it.

Summarise what you found. With a valid config this is a **re-run**: show the user the current reviewer and policies, offer each as the default answer below, and change only what they say to change. An invalid config is shown to the user with its errors. It is theirs to fix, or to discard with `--replace-invalid` on their yes.

## 2. Ask

One question at a time. Lead each with the recommended answer so the user can accept it in a word.

**A. Who reviews.** The reviewer is independent only if it is not you, so it always runs in a fresh context window.

- **`internal`** (recommended where the host can select a model): a native subagent of this host, on a model it can select. `model` is a value this host's subagent tool accepts, such as `opus`. The host cannot prove which model ran, so a report says so.
- **`external-cli`**: a program run as the reviewer, which sends this repository's code to that program's provider. It needs an adapter:
  - `claude-p`: Claude Code's `claude -p`. Needs `claude` installed and logged in, and a **full model ID** such as `claude-sonnet-5-5`, never an alias such as `sonnet`, which lets the host choose what runs. The host reports the model that served the request, so the report proves it. Its reviewer has a shell in an isolated copy of the repository so it can run the checks a criterion needs. Tell the user what that costs: the shell can write outside the copy, reach the network and read files outside it, and nothing here observes that.
  - `codex-exec`: `codex exec`, the route to a reviewer that is not a Claude model. Needs `codex` installed and logged in, and takes whatever model ID `codex exec` does. It runs read-only and ephemeral, so a criterion that needs a write or the network comes back `UNVERIFIED`. Its model is only ever recorded as requested, never verified. Say so whenever you name it.

**B. Which model.** The full model ID for an external adapter, or the subagent model value for `internal`.

**C. Consent, for `external-cli` only.** Ask plainly: "This sends the code of this repository to the provider behind `<adapter>` for every review. Allow it?" Their yes is the consent that goes into `authorizedAdapters`. On no, nothing external is configured. No answer of yours stands in for it, and a re-run keeps a consent the user already gave until they withdraw it.

**D. Policies**, each with its default so the user can accept all in one word:

- **Round budget**: how many review rounds a ticket gets before the gate stops (default 3, at most 10).
- **Quality gates**: the commands that must pass before a ticket resolves, such as the type check and the test command. Suggest them from `package.json` or the repo's own scripts, and let the user choose. `[]` is legitimate.
- **Reviewer time limit**, `external-cli` only: seconds per attempt (default 600).

Do not ask about the checkpoint frequency or the reviewer budget. `implement-spec-reviewed` settles those with the user for each run, in its pre-flight.

## 3. Verify, then write

Setup is not done until the reviewer is shown to run, and nothing is written for one that is not.

**`internal`.** Verify it yourself, first. Dispatch one subagent with the configured model and a **fresh context window**: in Claude Code a `general-purpose` subagent, which starts empty (a `fork` inherits this conversation), and in Codex `fork_turns: "none"` on a v2 `spawn_agent` (leave `fork_context` out of a v1 call). The whole prompt is `Reply with the single word OK.` and it carries nothing of this repository. Setup **fails now**, with nothing written, if the host's subagent tool cannot select that model, or cannot give a fresh context, or the subagent does not answer. Say which. Do not substitute another model. Then:

```
config-write --mode internal --model <model> [--round-budget <n>] [--quality-gate <command>]...
```

**`external-cli`.** The helper verifies and writes in one command, and writes nothing if verification fails:

```
config-write --mode external-cli --adapter <id> --model <full model ID> --authorize [--timeout-seconds <n>] [--round-budget <n>] [--quality-gate <command>]...
```

Pass `--authorize` only on the user's yes to question C. It asks the reviewer's program a one-word question with no tools, in an empty directory, so no code is sent. The verification ran if `check` is in the output: say what it proves. `claude-p` has `modelEvidence` `host-verified` and a `servedModel`, and `codex-exec` has `requested-unverified`.

On a **re-run**, pass only what the user changed (`--mode` and `--model` may be left out once a config exists). Everything else stays as it was, and the reviewer is verified again. `--quality-gate` replaces the whole list, so pass every gate that should remain, and `--no-quality-gates` clears it. `--default-round-budget` returns the round budget to its default. `--revoke <adapter>` withdraws a consent, which the user can ask for at any time. To check the reviewer without changing anything, run `reviewer-check`.

When the helper is BLOCKED, the config is as it was. Tell the user the cause and what they can do:

| `reason` | Tell the user |
|---|---|
| `reviewer-missing` | The program is not installed or not on the `PATH`. Install it, then run setup again |
| `reviewer-not-logged-in` | Log in to the program (run it once and log in), then run setup again |
| `model-unavailable` | The host does not serve that model to this account. Pick another |
| `model-mismatch` | The host served a different model than the one asked for. Pick a full model ID |
| `model-unverified`, `reviewer-failed` | The program answered but could not be trusted to review. Show the `details` |
| `reviewer-timeout` | The program gave no answer in time. Check the network or the program, then run setup again |
| `reviewer-unavailable` | The adapter is missing or cannot be verified. Show the `details` |
| `adapter-not-authorized` | The user has not consented to that adapter. Ask question C again, never answer it |
| `config-invalid` | Show `details`: a rejected model alias, a bad value, or an existing config to fix or replace |

## 4. Report

Say plainly what happened: the path, whether the config was `created` or `changed` (a re-run that changes nothing says "unchanged"), the final reviewer and policies, and what the verification proved or could not prove.

If `uncommitted` is true, tell the user to commit `docs/agents/review-config.json` themselves. Reviews refuse a tree with uncommitted changes, so an uncommitted config makes every review ask for `--isolate`. You commit nothing.
