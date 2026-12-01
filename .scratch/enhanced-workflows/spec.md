# Spec: Enhanced engineering workflows

Status: ready-for-agent

Sources: the design document (`docs/enhanced-workflows-design.md`), ADR 1000 and its 2026-12-01 update, and the research note in `research/packaging-and-adapters.md` beside this spec. Where they disagree, ADR 1000 wins over the design document.

## Problem Statement

I use Matt Pocock's skills to go from a grilled idea to a spec, tickets and an implementation. The upstream `implement` and `implement-spec` workflows run one review pass and then commit the fixes without anyone checking them again. Nothing limits how many review rounds run, nothing stops a ticket closing while a material finding is still open, and the reviewer is a subagent of the same model on the same harness, so it is not independent.

When I suspect a ticket was resolved incorrectly, my only tool is `code-review`, which needs a non-empty diff from a fixed point. For older tickets I would have to reconstruct historical commit ranges, which I do not want to do. What I actually need to know is whether the current code satisfies the ticket's requirements now.

I also want to keep pulling upstream improvements without merge conflicts, and to install the result in Claude Code, Codex, Cursor and Antigravity under its own identity, replacing the upstream install rather than doubling it.

## Solution

A downstream bundle of skills, living in its own bucket beside the untouched upstream skills, that adds:

- **Independent review**: Standards and Spec review axes plus an acceptance audit, run in a fresh context by a reviewer I choose: a native subagent on a configured model, or an external CLI (first `claude -p`, then `codex exec`). It fails closed: if the configured reviewer cannot run, the workflow stops as BLOCKED instead of silently reviewing its own work.
- **Current-state acceptance audit**: checks each acceptance criterion of a ticket or spec against the code at a pinned commit, with evidence, and needs no history.
- **Bounded remediation**: findings are validated, fixed with TDD, and verified again by the independent reviewer, for at most three substantive review rounds by default.
- **A completion gate**: a ticket only reaches `resolved`, with its verified criteria ticked, when the gate says COMPLETE or COMPLETE_WITH_WARNINGS. Otherwise the work is preserved and the ticket stays open.
- **Reversible completion**: incorrectly resolved tickets are reopened to `ready-for-agent`, with only the failed criteria unticked.
- **Resumability**: structured reports, committed beside the tickets, let any workflow pick up where it stopped.

Four user-invoked skills expose this: `implement-reviewed`, `implement-spec-reviewed`, `review-resolve` and `review-resolve-spec`. They are backed by model-invoked supporting skills and one deterministic helper CLI that enforces the invariants. A build step produces a self-contained distribution for each harness under the downstream identity.

## User Stories

### Reviewer configuration and dispatch

1. As a developer, I want to configure which reviewer runs (internal subagent, external CLI or external MCP) and which model it uses, so that review is independent of the implementer.
2. As a developer, I want the configuration and the reviewer's availability validated before any work starts, so that a run does not fail halfway because a CLI is missing or not logged in.
3. As a developer, I want Standards and Spec reviews to run in separate fresh contexts, so that one axis does not bias the other.
4. As a developer, I want verification of fixes to run in a fresh context too, so that the verifier does not inherit the implementer's reasoning.
5. As a developer, I want the workflow to stop as BLOCKED when the configured reviewer is unavailable, so that it never falls back to reviewing its own work without telling me.
6. As a developer, I want transient reviewer failures (timeout, malformed output) retried a bounded number of times, so that a flaky network does not block me, without the retry counting as a new review round.
7. As a developer, I want the report to record the model that actually ran when the host proves it, and to say "requested, unverified" when it cannot, so that I never get a false claim about which model reviewed my code.
8. As a developer, I want a report rejected when the served model differs from the configured one, so that an alias silently resolving to another model is caught.
9. As a developer, I want the external `claude -p` adapter to run with write tools and subagents denied, so that the reviewer cannot change my code.
10. As a developer, I want the `codex exec` adapter to run in a read-only sandbox with an enforced output schema, so that I can use a non-Claude reviewer safely.
11. As a developer, I want every reviewer run against an isolated copy of the pinned snapshot and its report rejected if the source tree changed, so that a reviewer that edits code is detected whatever its flags claim.
12. As a developer, I want reviewer output treated as untrusted data and never executed, so that a malicious or confused finding cannot run commands.
13. As a developer, I want the workflow to refuse to send private code to an external provider unless I have authorised that adapter, so that code does not leak.
14. As a developer, I want secrets kept out of reports and logs, so that committed reports are safe to share.

### Acceptance audit

15. As a developer, I want to audit a resolved ticket against the current code without any historical commit range, so that I can check old tickets whose worktrees are long gone.
16. As a developer, I want each acceptance criterion mapped to a result (PASS, FAIL, UNVERIFIED, SUPERSEDED) with code location, test command, test result and evidence, so that I can see why the auditor decided what it did.
17. As a developer, I want the auditor to read test assertions rather than trust a passing count, so that tautological or empty tests do not count as evidence.
18. As a developer, I want UNVERIFIED kept distinct from both PASS and FAIL, so that broken test infrastructure neither certifies nor condemns a ticket.
19. As a developer, I want SUPERSEDED to require a cited approved decision, so that the auditor cannot excuse missing behaviour by pointing at later code.
20. As a developer, I want the audit pinned to one committed HEAD on a named branch, with branch and SHA recorded in the report, so that the result is reproducible.
21. As a developer, I want the audit to refuse a dirty working tree unless it can isolate a clean snapshot, so that my uncommitted work is never discarded or misread.
22. As a developer, I want concurrent audit reviewers to examine the same snapshot, so that their results are comparable.
23. As a developer, I want audit results invalidated if HEAD or the requirements change before any status change, so that a stale audit cannot reopen or close a ticket.
24. As a developer, I want a spec-wide audit to check requirements not covered by any ticket, cross-ticket interactions and end-to-end behaviour, so that "every ticket passes" does not hide an integration gap.
25. As a developer, I want the audit to read all relevant code paths, not only the files the ticket originally touched, so that a later ticket breaking an earlier one is found.

### Review and remediation loop

26. As a developer, I want findings to carry stable IDs per axis (STD-, SPEC-, AUD-), so that I can follow a finding across rounds.
27. As a developer, I want each finding to state severity, whether it blocks, location, the criterion or standard it cites, evidence and a suggested remedy, so that the implementer can act on it.
28. As a developer, I want duplicate findings across axes correlated without losing either source, so that I fix things once but keep both perspectives.
29. As a developer, I want Standards and Spec summaries kept separate and never globally re-ranked, so that one axis cannot mask the other (the same rule upstream `code-review` follows).
30. As a developer, I want the implementer to accept, dispute with evidence, defer with a proposed follow-up, or escalate each finding, so that material findings are never dismissed silently.
31. As a developer, I want accepted behavioural findings fixed with TDD at the agreed seams, so that each fix comes with a regression test that failed first.
32. As a developer, I want fixes committed separately from the original implementation, so that the remediation diff can be reviewed on its own.
33. As a developer, I want the verifier to check each previous finding and review the remediation diff for regressions, so that a fix does not introduce a new problem.
34. As a developer, I want at most three substantive review rounds by default, so that the loop cannot run forever.
35. As a developer, I want the workflow to stop early when all gates pass, so that clean work finishes quickly.
36. As a developer, I want the workflow to stop and escalate when the last allowed round still has material findings, so that an unverified final fix is never counted as complete.
37. As a developer, I want any extension of the round budget to require my explicit, recorded approval, so that the bound means something.
38. As a developer, I want a reviewer to be able to retract an erroneous finding with evidence, and the retraction recorded, so that false positives do not block forever.
39. As a developer, I want material security, data integrity, missing behaviour, failing mandatory tests and required standard violations to block by default, and subjective smells to be judged by impact, so that the gate is strict where it matters.

### Completion gate and ticket lifecycle

40. As a developer, I want each run to end in exactly one outcome (COMPLETE, COMPLETE_WITH_WARNINGS, BLOCKED or FAILED), so that I always know where things stand.
41. As a developer, I want a ticket set to `resolved` with its verified criteria ticked only on COMPLETE or COMPLETE_WITH_WARNINGS, so that the tracker reflects verified acceptance.
42. As a developer, I want BLOCKED and FAILED to leave tickets open, any draft PR as a draft, and all commits, reports and worktrees needed to continue in place, so that nothing is lost.
43. As a developer, I want the ticket file format left exactly as `to-tickets` writes it, so that upstream skills keep reading my tickets.
44. As a developer, I want the status reader to accept both `Status:` and `**Status:**`, so that tickets written by either convention work.
45. As a developer, I want reopening to set the native implementable status and untick only the criteria shown to fail, so that the rest of the ticket is preserved.
46. As a developer, I want ambiguity mapped to `needs-info`, so that unclear requirements go back to me rather than being guessed.
47. As a developer, I want a previously resolved ticket whose only problem is UNVERIFIED criteria to keep its status while the spec gate stays blocked, so that missing infrastructure does not reopen correct work.
48. As a developer, I want the workflow never to merge a PR automatically, so that merging stays my decision.
49. As a developer, I want only myself to be able to approve waivers, new tickets and spec changes, so that no model-invoked skill can lower the bar.
50. As a developer, I want internal lifecycle states (in progress, in review, blocked) kept in the sidecar reports, so that I do not need custom tracker statuses.

### The four user-facing workflows

51. As a developer, I want `implement-reviewed` to implement one ticket, run independent change review plus acceptance audit, remediate within the round budget and update status only after the gate, so that a single ticket is done properly.
52. As a developer, I want `implement-reviewed` to agree the test seams with me before implementing, so that the TDD work can then run without stopping to ask.
53. As a developer, I want `implement-reviewed` to inspect existing implementation on a reopened ticket and not redo already-correct work, so that repairs stay small.
54. As a developer, I want `implement-spec-reviewed` to load the ticket graph, detect cycles and missing dependencies, and schedule the frontier in isolated worktrees with fresh implementers, so that independent tickets run in parallel safely.
55. As a developer, I want `implement-spec-reviewed` to serialise merges and tracker writes, so that concurrent implementers do not corrupt the integration branch or tickets.
56. As a developer, I want `implement-spec-reviewed` to audit the integrated HEAD against every ticket and the spec, and only then mark the draft PR ready or resolve the tickets, so that integration problems block finalisation.
57. As a developer, I want `implement-spec-reviewed` to keep resolved, verified tickets and reassess only stale evidence when resumed, so that a resume never redoes finished work.
58. As a developer, I want worktrees cleaned up only when they are owned by the run and safely integrated, so that blocked work survives.
59. As a developer, I want `implement-spec-reviewed` to unblock a ticket's dependants only after that ticket passes its own gate (change review of its merged diff plus acceptance audit, with bounded remediation), so that no ticket is ever built on unreviewed work.
60. As a developer, I want per-ticket gates to run while independent tickets keep implementing, so that per-ticket review costs little wall-clock time.
61. As a developer, I want a ticket whose gate ends BLOCKED to pause only its own dependants while unrelated tickets continue, so that one problem does not stop the whole run.
62. As a developer, I want integration audits of all resolved tickets and the spec-wide requirements on one snapshot, at a frequency I configure (after tickets with many dependants, every N merges, or only at the end) and always as the final spec gate, so that cross-ticket regressions are caught early at a cost I choose.
63. As a developer, I want a pre-flight phase that finds open decisions, confirms test seams for every ticket, and authorises reviewers and a reviewer budget in one session before any implementer starts, so that the rest of the run can proceed unattended.
64. As a developer, I want a pre-flight-only mode that writes a run plan and stops, so that I can pre-flight now and start the unattended run later.
65. As a developer, I want the run to refuse a run plan whose spec or ticket content changed since pre-flight, and to pre-flight again, so that an unattended run never acts on outdated answers.
66. As a developer, I want decisions I settle during pre-flight that change requirements written into the spec or an ADR with my approval, so that later audits judge against them.
67. As a developer, I want a decision that only surfaces mid-run to block the affected ticket and its dependants instead of being guessed, so that unattended work never makes my decisions for me.
68. As a developer, I want a partial-run summary listing gated, blocked and pending tickets with the next action for each, so that I can resolve blockers and resume.
69. As a developer, I want `review-resolve <ticket>` with modes audit, reopen and repair, defaulting to reopen, so that I can choose how far a retrospective check goes.
70. As a developer, I want audit mode to write reports only, with no ticket or code change, so that I can inspect safely.
71. As a developer, I want reopen mode to change only native status and checkboxes, and only for demonstrated defects, so that a check never damages a ticket.
72. As a developer, I want repair mode to reopen, fix with TDD, review the new diff and re-audit within the bounded gate, so that one command takes a broken ticket back to verified.
73. As a developer, I want a ticket with no defects to keep its resolved status, and an open ticket never closed without completion evidence and an authorised mode, so that review-resolve cannot quietly complete work.
74. As a developer, I want `review-resolve-spec <spec>` to audit all tickets concurrently on one pinned revision before any mutation, so that the whole spec is judged against the same code.
75. As a developer, I want `review-resolve-spec` to reassess transitive dependants of a reopened ticket and reopen only those that demonstrably fail, so that unaffected work is preserved.
76. As a developer, I want a spec requirement covered by no ticket to produce a proposed remediation ticket for my approval, not an arbitrary reopen, so that I control new work.
77. As a developer, I want a later ticket that broke an earlier one handled by reopening the earlier one, repairing whatever code is needed, and verifying both, so that cross-ticket regressions are fixed where the requirement lives.
78. As a developer, I want an approved superseding requirement respected, so that the audit does not undo an intentional change.

### Reports and persistence

79. As a developer, I want every review, audit, response and verification stored as canonical JSON with a Markdown rendering, so that both tools and humans can read them.
80. As a developer, I want reports stored per ticket and per run beside the tickets and committed, so that review history travels with the work.
81. As a developer, I want every request and report validated against a versioned schema, with wrong SHA, wrong axis, missing fields or malformed content rejected, so that a bad report cannot drive a decision.
82. As a developer, I want report writes atomic and guarded by a lock, so that concurrent reviewers cannot corrupt them.
83. As a developer, I want a run summary with outcome, rounds, unresolved finding IDs, approved exceptions, quality gates, final HEAD, ticket and PR state and next action, so that I can resume or hand off from one place.

### Distribution and installation

84. As a developer, I want the bundle installable in Claude Code and Codex from a pinned ref under a downstream identity, so that I can replace the upstream install cleanly.
85. As a developer, I want the bundle installable in Antigravity through its native plugin format, and in Cursor through its plugin format or skills.sh, so that every harness I use is covered.
86. As a developer, I want the bundle built from a tested commit as real copied files, so that installers that drop symlinks still get every skill.
87. As a developer, I want the original upstream skills inside the bundle unchanged, so that my existing flows keep working.
88. As a developer, I want each user-invoked skill hidden from the model in every harness, so that orchestrators only run when I type them.
89. As a developer, I want a release compatibility matrix recording host versions, supported adapters, model evidence and limitations, so that I know what was actually tested.
90. As a developer, I want a separate setup step for reviewer and policy configuration, run after the upstream setup, so that upstream setup stays untouched.

### Upstream maintenance

91. As a maintainer, I want every downstream file to be new rather than an edit of an upstream file, so that merging `upstream-sync` into `develop` does not conflict.
92. As a maintainer, I want an upstream merge rehearsal in the release checks, so that I find contract changes before they reach `main`.
93. As a maintainer, I want the build to fail if an upstream skill the bundle depends on changed its contract, so that drift is caught in CI rather than in use.

## Implementation Decisions

### Placement and invocation

- All downstream skills live in a new bucket (`enhanced`), not in a promoted upstream bucket, so that no upstream README, plugin manifest, router or docs page needs editing (ADR 1000, decision 1).
- The four orchestrators are user-invoked: they carry both `disable-model-invocation: true` and `policy.allow_implicit_invocation: false`, because each harness honours only its own flag (verified for Claude Code and Codex).
- The supporting skills are model-invoked, because a user-invoked skill can never call another user-invoked skill. No orchestrator calls upstream `implement` or `implement-spec`, and no orchestrator calls another orchestrator.
- Supporting skills: `independent-review` (dispatch plus the request and report contract), `acceptance-audit` (criterion-level current-state audit), `review-and-resolve` (bounded loop and completion gate), `resolve-review` (validate, remediate with TDD, commit) and `ticket-lifecycle` (native status and checkbox reads and writes, resume and reconcile). Shared schemas and templates live inside the skill that owns them.
- Every skill that dispatches a subagent asks for a fresh context. On Codex that means `fork_turns: "none"` on v2 spawns.

### Helper CLI (the deterministic core)

- One Node CLI, with no dependencies beyond what the repo already uses, ships inside the bundle and is the only place invariants are enforced. Skills call it rather than reimplementing checks in prose.
- Subcommands cover:
  - pinning a snapshot (branch, HEAD SHA, clean-tree check, isolated copy) and detecting a moved HEAD;
  - validating requests, reports and config against versioned schemas;
  - reading and writing native ticket status and checkboxes (status line in either plain or bold form; reopen to `ready-for-agent`, resolve to `resolved`, ambiguity to `needs-info`; untick only named failed criteria; byte-for-byte preservation of everything else);
  - locking and atomic report writes;
  - rendering Markdown from canonical JSON;
  - running an adapter as a process with an argument array, timeout, bounded retry, exit-code mapping, schema validation and a source-tree mutation check;
  - computing the gate outcome from the current findings, criteria and quality-gate results.
- Exit codes and JSON output are stable and documented, because the skills and tests depend on them.

### Reviewer adapters

- One adapter contract: a request JSON in, a report JSON out, run as a process. Adapters are data (an argument template plus a parser), not code paths inside skills.
- Adapter order (ADR 1000 update): a mock adapter for tests, then `claude -p` (full model ID, JSON schema, `dontAsk` permissions, write tools and `Agent` denied, no session persistence, served model checked from `modelUsage`), then `codex exec` (read-only sandbox, output schema, ephemeral; model recorded as requested, unverified).
- Cursor and Antigravity are not reviewer adapters in this spec: neither reports the served model, Cursor has no schema flag and its plan mode wrote a file, and Antigravity's structured output contradicted its prose.
- The internal mode uses the host's native subagent tool with a configured model where the host supports it. Where the host cannot prove the model, the report says so.

### Reports and configuration

- Reports live under the local tracker's feature directory, in a `reviews` area keyed by ticket ID (or `spec`) and run ID. They are committed (ADR 1000, decision 7).
- The request, report and audit report schemas carry: schema version, run and review ID, operation (change review, acceptance audit, verification), axis, snapshot path, target SHA, base SHA only for diff review, spec and ticket references with content hashes, applicable standards, previous report and remediation references, requested and actual reviewer identity, criterion results, findings with evidence and disposition, test commands and results, limitations, errors and timestamps.
- Finding lifecycle: OPEN, ACCEPTED, FIXED_PENDING_VERIFICATION, VERIFIED; DISPUTED to WAIVED only with user approval; DEFERRED to TRACKED only with user approval and a follow-up reference; RETRACTED by the reviewer with evidence.
- A repository-level config file declares the reviewer mode, model, adapter, timeout and policy (round budget default three, self-review disallowed, silent fallback disallowed, waivers require user approval, quality gates required, integration checkpoint frequency, reviewer budget). Its location and format are fixed by the setup skill for these workflows, which is separate from upstream setup.

### Git scope

- Change review pins a fixed point and the reviewed HEAD, and uses the three-dot diff. An empty diff means no change review happened, and the report says so; the acceptance audit still runs.
- Repair captures HEAD before starting and reviews the cumulative repair diff.
- Acceptance audit needs only the pinned current HEAD; branch and SHA go into the report, never into the ticket.

### Spec orchestration

- `implement-spec-reviewed` runs in three phases: pre-flight, gated scheduling, and integration checkpoints ending in the final spec gate. Per-ticket gates and checkpoints are run-time behaviour and live only in this orchestrator; pre-flight is its first phase, not a separate skill, so that the run plan's writer and reader share one owner.
- **Pre-flight** interviews the developer once: open decisions found in the spec and tickets, test seams per ticket, which reviewers are authorised to receive the code, a reviewer budget, and the checkpoint frequency. A pre-flight-only mode stops after writing the run plan. `implement-reviewed` reuses the same pre-flight logic for a single ticket.
- The **run plan** is a sidecar report beside the other reports. It records confirmed seams per ticket, authorised reviewers, budget, checkpoint frequency and a content hash of the spec and every ticket. A run validates those hashes before starting and re-runs pre-flight when any changed. Decisions that change requirements are written into the spec or an ADR with the developer's approval, never only into the run plan. Ticket files stay untouched.
- **Gated scheduling**: a ticket enters the frontier only when every blocker has passed its gate. After a ticket's work merges, the orchestrator records the integration HEAD before and after the merge in the run reports, then runs that ticket's gate (`review-and-resolve`: change review of its merged diff, acceptance audit, bounded remediation) on the merged HEAD. Only COMPLETE or COMPLETE_WITH_WARNINGS resolves the ticket and unblocks its dependants. Gates run concurrently with independent implementers; merges and tracker writes stay serialised. A BLOCKED gate pauses only that ticket's transitive dependants.
- **Integration checkpoints** audit every resolved ticket plus spec-wide requirements on one snapshot. The configured frequency is one of: after tickets above a dependant-count threshold, every N merges, or end only. The final spec gate always runs. A checkpoint that reopens an earlier ticket pauses its dependants and schedules the repair through the same gate.
- The helper CLI owns the deterministic parts: computing the frontier from the ticket graph and gate results, run plan validation and hash checks, and the partial-run summary.

### Distribution

- A build step copies the upstream promoted skills and the `enhanced` bucket into a generated bundle of real files, plus downstream-owned manifests: a Claude Code and Codex marketplace entry carrying the skills list without a plugin manifest, a native Antigravity plugin manifest (and a release zip with sha256 for a marketplace route), and a Cursor plugin manifest.
- Which ref carries the bundle (a `dist` branch, or tags) is decided in the first slice, under the constraint that generated root manifests never live on a branch that merges `upstream-sync`.
- Proposed identities: plugin `enhanced-engineering-skills`, marketplace `enhanced-skills`.

## Testing Decisions

- Good tests exercise external behaviour only: process exit codes, JSON output, files written and ticket bytes, never the CLI's internal functions. Expected values come from hand-written fixtures, never recomputed the way the code computes them.
- **Seam 1, primary, in CI: the helper CLI as a process.** Tests build small fixture git repositories with tickets in the exact upstream format, run the CLI, and assert on output, exit codes and resulting files. A mock adapter (a script returning canned reports, including malformed JSON, wrong SHA, wrong model, a timeout and a source-tree mutation) stands in for real reviewers. This seam covers design scenarios T03, T04, T06 to T09, T11 to T14 and T18 deterministically, plus the gate outcome table, frontier computation under per-ticket gates (a blocked gate pauses only its dependants), and run plan staleness detection.
- **Seam 2, in CI: the build and packaging output.** The generated bundle is checked with `claude plugin validate --strict` and `agy plugin validate`, frontmatter is checked with the existing checker, both invocation flags are asserted on every user-invoked skill, and installs run into an isolated HOME and config directory. Covers T21, T22, T24, T28 and T30 where the harness can run headless.
- **Seam 3, manual or nightly, not in CI: agent smoke tests.** Real harness runs of the four orchestrators on fixture repositories with the mock adapter, and separately with each real adapter, for T01, T02, T05, T10, T15 to T17, T19, T20, T23, T25 to T27 and T29. Results feed the compatibility matrix.
- Prior art: the repo's only automated check is the frontmatter checker, a Node script run in CI by the check workflow. The new tests follow that pattern (Node, no new framework unless one becomes necessary) and run from the same workflow.

## Out of Scope

- Any change to upstream skills, the upstream ticket format, upstream manifests, `CLAUDE.md` or `.gitignore`.
- Per-ticket historical SHA metadata, mandatory commit trailers, or reconstructing historical commit ranges.
- Recovering original worktrees.
- Merging PRs automatically.
- Changing requirements, waiving findings or creating tickets without user approval.
- GitHub, GitLab or other trackers: local markdown first; others follow once the local workflow is proven.
- Cursor and Antigravity as reviewer adapters, and MCP reviewer adapters (no host offers a usable MCP reviewer today).
- Guaranteeing correctness because tests pass.

## Further Notes

- The project glossary says to avoid "ticket" except for decision tickets, but upstream's own skills (`to-tickets`, `implement-spec`) and the design use "ticket" for implementation slices. This spec follows upstream usage; the glossary drift is worth raising with `domain-modeling`.
- Codex sessions in this repo do not load the downstream config (ADR 1000 consequences), so repo work runs in Claude Code or Antigravity.
- Still unknown, to resolve in the first slice: the bundle ref, how to register a custom Antigravity marketplace, whether Codex exposes subagent model overrides by default, and native Codex and Cursor installs of the generated bundle.
- Release gating follows the design's section 17: release only after the mandatory checks pass for each supported harness, and document unsupported adapters and trackers.
