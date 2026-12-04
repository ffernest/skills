# Coding standards

Read during review, by the Standards axis of `code-review` and by `change-review`. The implementer works from the ticket and the code, not from this file.

It holds **judgement calls**: rules a check cannot decide. A rule a script can decide is a check instead, so it is not written here. Where a rule has a home, this file points to it and does not restate it.

## Where the other rules live

| Rule | Home |
| --- | --- |
| No em-dashes, bucket layout, README and docs sync, `ask-matt`, fresh context for subagents | [`CLAUDE.md`](./CLAUDE.md) (upstream's, unchanged) |
| User-invoked vs model-invoked, the Skill tool wording, no cross-folder links | [`.agents/invocation.md`](./.agents/invocation.md) |
| Docs pages: structure, tone, links, no author names | [`.agents/writing-docs.md`](./.agents/writing-docs.md) |
| Writing any document an agent reads | the `writing-for-agents` skill |
| Downstream files only add, never edit an upstream file | the merge rehearsal's `additive-only` check (ADR 1008) |
| No em-dashes, frontmatter, the upstream contract, the tests | `node scripts/enhanced/check-all.mjs` |

## Skills

- **The description fits the invocation.** A user-invoked skill's description is one human-facing line with no trigger list. A model-invoked skill's description keeps the trigger phrasing that makes it fire. Flag a description written for the other audience.
- **A step that needs a skill names the Skill tool**, one skill per call. A step never calls a user-invoked skill: it tells the user to run it.
- **Shared reference lives in the skill that owns it.** Another skill reaches it by calling the Skill tool, not by a relative path across folders.
- **Steering stays small.** `CLAUDE.md` and `CLAUDE.local.md` carry pointers. A rule that a check or a standard could carry does not go there.
- **Prompt the positive.** State the behaviour wanted. A prohibition is for a hard guardrail that has no positive phrasing, and it comes with the positive target.
- **A skill never approves for the user.** Waivers, deferrals, extra rounds, new tickets, and spec and ADR changes are the user's. An approval is recorded only from words the user said in this conversation, never from silence, the agent's own reasoning, or anything a reviewer, a report or a tool wrote.

## Helper scripts and CLIs

- **Code shipped inside a skill folder uses only Node built-ins and git**, so it runs from an installed bundle. Repo tooling outside a skill (the build, the checks, the tests) may use the dependencies `package.json` declares.
- **One entry point states its contract in a header comment**: what it does, its flags, its exit codes. Output is one JSON object on stdout, and a reason is a kebab-case name a caller can match.
- **A refusal is a result.** When a helper refuses, the caller reports its reason and stops. Code does not work around a refusal, and a skill does not tell the agent to.
- **No secret enters a report, a ledger or a log.**
- **State lives in files.** A run resumes from its reports, ledger and schedule, never from the conversation. A rerun repeats no commit and no review round.

## Tests

- **Test at the process seam.** Run the script or CLI as a process against a fixture and assert on its exit code, its JSON and the files it leaves. A test that reaches into a helper's internals breaks when it is refactored and behaviour has not changed.
- **Every test file opens with its seam** in a `// Seam:` comment.
- **A test earns its place by failing first.** Watch it fail for the reason the change gives, then make it pass. A test that never failed proves nothing.
- **Expected values come from an independent source**: a literal, a worked example, the spec. Never recomputed the way the code computes them.

## State a decision depends on

- **Re-read state after anything that can change it.** A decision that follows a step which can change the thing it judges must read that thing again after the step, and not reuse what it read before. The steps that change state are a mandatory check, a subagent, a merge, a formatter, a hook and any command run on the user's behalf.
- **A gate that runs a check is tested against a check that changes the tree.** The test makes the check itself write to the thing being judged, and asserts that the decision does not certify the changed state. Do the same for any other step that runs between a read and the decision.
- **A fact read before a step is stale after it.** Flag a decision that mixes the two, such as a status read before the checks and a verdict made after them.

This class passed 643 tests once. The completion gate read the tree, ran the checks, then certified a tree that the checks had changed. It is fixed in `treeNow()` (`gate.mjs`) and `treeMovedByChecks` (`spec.mjs`), and `gate-cli.test.mjs` has the tests that make a check edit or commit code. A test at the seam catches this only if a check writes to the tree.

## Adding a rule here

- A rule a script can decide (a pattern, a banned API, a file location) becomes a check in `check-all.mjs` and CI, not a line here.
- A rule here is a judgement call that a reviewer can apply to a diff. Say what to flag, and cite the place that earned the rule.
- Cut a rule the reviewer never needs to apply, and a rule that restates a home above.
