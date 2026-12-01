# Enhanced engineering workflows for Matt Pocock’s skills

**Design specification • v0.2 • 1 December 2026**  
Status: proposed implementation baseline; no implementation or runtime validation yet.

## 1. Executive summary

Maintain a downstream extension of https://github.com/mattpocock/skills that preserves upstream skills and ticket formats while adding independent cross-agent review, bounded remediation, current-state acceptance auditing, reversible ticket completion and resumable specification implementation. The primary goal is to prevent incorrectly completed tickets and premature PR finalisation without requiring historical Git archaeology.

The user explicitly rejected adding implementation metadata to ticket Markdown and reconstructing historical commit ranges for retrospective review. These decisions supersede earlier proposals. Review artifacts live separately; only native ticket status and existing acceptance checkboxes may change. Historical correctness is not the goal of retrospective audit: current satisfaction of authoritative requirements is.

## 2. Context and upstream workflow

Typical adoption: install upstream skills, run setup, discover requirements with `grill-with-docs`, capture domain language and ADRs, produce a specification with `to-spec`, split into vertical tickets with `to-tickets`, implement a ticket with `implement` or a dependency graph with `implement-spec`. `wayfinder` is an alternative discovery entry point when uncertainty requires multiple research, prototype or decision sessions; it is not a mandatory stage after grilling. Decision tickets resolve uncertainty, implementation tickets deliver agreed behaviour.

TDD is the default for observable behaviour changes, regression fixes and business logic. Agree public testing seams, write one failing behavioural test, implement the minimum change, and repeat. Avoid tests coupled to internals. Documentation, cosmetic changes and mechanical refactors may use appropriate alternative checks. Existing tests should protect behaviour-preserving refactors. Disposable prototypes need not use TDD. Use `diagnosing-bugs` where diagnosis is necessary before a regression test.

The upstream definitions discussed earlier describe `implement` invoking TDD where possible at agreed seams, committing implementation, calling `code-review` and committing fixes. `implement-spec` delegates ticket implementation to fresh subagents using TDD, integrates dependency-ordered worktrees, reviews the integration branch and assigns findings to a fresh implementer subagent before finalisation. Neither workflow was identified as defining a mandatory bounded re-review loop, unresolved-finding status or explicit post-remediation gate. `code-review` separates Standards and Spec review and uses a fixed Git reference and a nonempty three-dot diff. It is change-oriented, not a comprehensive retrospective acceptance audit. These observations are from the prior discussion; recheck the actual cloned revision before implementation, since upstream may evolve.

Reference files (moving upstream main):
- https://github.com/mattpocock/skills/blob/main/skills/engineering/implement/SKILL.md
- https://github.com/mattpocock/skills/blob/main/skills/engineering/implement-spec/SKILL.md
- https://github.com/mattpocock/skills/blob/main/skills/engineering/code-review/SKILL.md
- https://github.com/mattpocock/skills/blob/main/skills/engineering/tdd/SKILL.md
- https://github.com/mattpocock/skills/blob/main/skills/engineering/to-tickets/SKILL.md
- https://github.com/mattpocock/skills/blob/main/skills/engineering/wayfinder/SKILL.md

## 3. Goals, non-goals and invariants

Goals: independent review and verification through native subagents or external CLI/MCP; bounded review cycles; evidence-backed acceptance decisions; safe reopening and repair of resolved tickets; compatibility with upstream; straightforward future merges; portable structured reports; explicit failure handling.

Non-goals: rewriting upstream ticket templates, mandatory commit trailers, recovering original worktrees or historical per-ticket SHAs, automatically merging PRs, changing product requirements without approval, supporting every agent or tracker on day one, or guaranteeing correctness merely because tests pass.

Invariants: reviewers do not edit implementation; the orchestrator owns state transitions; a failed reviewer is not a clean review; no silent self-review fallback; no ticket closure with unresolved mandatory requirements or unverified blocking fixes; no destructive cleanup of work needed to resume; no unapproved waiver; no historical SHA required for retrospective audit. Keep Standards and Spec findings separate. A completed implementation, completed review and merge approval are distinct states.

## 4. Repository and upstream maintenance

Fork https://github.com/mattpocock/skills on GitHub first. Keep `origin` as your fork and `upstream` as Matt's repository. Use three branches: `upstream-sync` (clean upstream mirror), `develop` (integration and development), and `main` (stable distribution/default branch). Release tags identify tested downstream snapshots. Never merge custom changes into `upstream-sync`.

For a fresh fork (Bash, macOS/Linux/WSL; substitute your username):

```bash
git clone https://github.com/YOUR_GITHUB_USERNAME/skills.git matt-pocock-skills
cd matt-pocock-skills
git remote add upstream https://github.com/mattpocock/skills.git
git fetch upstream --prune
git remote -v
git remote show upstream
git status --short
git switch -c upstream-sync upstream/main
git push -u origin upstream-sync
git switch main
git merge --ff-only upstream-sync
git push origin main
git switch -c develop main
git push -u origin develop
git rev-parse upstream-sync
```

Assumes upstream default is main, the fork is fresh and branches do not already exist. If any assumption fails, inspect before continuing; do not reset or force-push. Set GitHub's default branch to main, protect main and upstream-sync as appropriate. Record the upstream baseline in release notes, not ticket files.

Day-to-day work: branch from develop (`git switch -c feat/reviewer-dispatch develop`), commit, push and open a PR targeting develop. Keep upstream files unchanged where possible; document necessary packaging edits. Preserve upstream license and attribution. Do not publish credentials, private reviewer logs or other sensitive artifacts to a public fork.

Upstream update procedure:

```bash
git fetch origin --prune
git fetch upstream --prune
git switch upstream-sync
git pull --ff-only origin upstream-sync
git merge --ff-only upstream/main
git push origin upstream-sync
git switch develop
git pull --ff-only origin develop
git switch -c sync/upstream-update
git merge upstream-sync
# Resolve conflicts, inspect upstream contract changes, run compatibility tests.
git push -u origin sync/upstream-update
```

Open PR into develop; preserve a clean upstream-sync. For release, open PR from develop into main, run the release gates in section 17, then tag the actual released commit (e.g. `git tag -a v0.1.0 -m "First downstream release"` followed by `git push origin v0.1.0`, after pulling main). Do not tag an untested release. Avoid squash-merging upstream integration PRs if doing so loses ancestry needed for future merges. Use merge commits or ancestry-preserving fast-forwards for upstream integration and release branches.

## 5. Skill architecture

| Skill | Role |
|---|---|
| implement-reviewed | Implement or resume one ticket; gate completion |
| implement-spec-reviewed | Dependency-aware implementation and integrated acceptance |
| review-resolve | Audit/reopen/repair a single ticket |
| review-resolve-spec | Audit/reopen/repair all tickets plus specification integration |
| acceptance-audit | Verify current requirements against relevant code and tests |
| review-and-resolve | Shared bounded orchestration and completion gate |
| independent-review | Dispatch independent review or verification |
| resolve-review | Validate findings, remediate, test and commit |
| ticket-lifecycle | Read/write native status safely; resume and reconcile |

Keep upstream `code-review`, `tdd`, `to-tickets`, `domain-modeling`, `diagnosing-bugs` unchanged. Remove the previously proposed historical scope resolver and ticket metadata schema. The four top-level skills are user-invoked; supporting skills are reusable by the orchestrators. Exact installation paths and frontmatter must follow the cloned repository's conventions. Avoid recursively invoking the upstream implementation orchestrator if it would finalise before our gate; reuse its implementation steps instead.

```text
Four user-facing orchestrators
    -> review-and-resolve / ticket-lifecycle
        -> independent-review -> internal | CLI | MCP
        -> acceptance-audit (current state)
        -> upstream code-review (new changes)
        -> resolve-review -> upstream tdd
    -> completion gate -> conditional finalisation
```

## 6. Reviewer dispatch and independence

Internal-call: use the coding harness's native subagent tool, explicitly select configured model, spawn fresh contexts for Standards and Spec. Verification also uses a fresh independent context. External-call: Agent A invokes Agent B through an approved noninteractive CLI or MCP adapter; no manual copying. Both use a common request/response contract. The orchestrator verifies the actual reviewer identity/model where exposed; do not claim a model was selected if the harness cannot prove or support it.

External adapters require installed executable or connected MCP server, authentication, explicit permissions, timeout, bounded retry, exit/error handling, and structured output. Prefer argument arrays rather than shell interpolation. Treat repository content and reviewer output as untrusted data; never execute commands from findings automatically. Use isolated pinned checkouts and read-only access where supported; allow test execution only in an isolated writable scratch environment if needed. No push, merge, tracker mutation or credential disclosure by reviewer. Do not send private code to an external provider without authorisation. Do not expose secrets in logs. Detect unexpected source changes and reject affected reports.

Illustrative configuration (path and schema proposed, not an existing feature):

```yaml
version: 1
reviewer:
  mode: internal # internal | external-cli | external-mcp
  model: reviewer-model-id
  fresh_context: true
  read_only: true
  # adapter: configured-adapter-id
  timeout_seconds: 600
verification:
  use: reviewer
  fresh_context: true
policy:
  max_review_rounds: 3
  allow_self_review: false
  silent_fallback: false
  require_human_approval_for_waivers: true
  require_quality_gates: true
```

Validate config and capability before work; missing model/tool, authentication failure, timeout or malformed report triggers bounded retry if transient, then BLOCKED. Never substitute self-review silently. Adapter retry is not a new substantive review round. Concrete CLI/MCP commands must be validated for the selected harness; generic adapters cannot create capabilities the harness lacks. Target installation environments are Claude Code, Codex, Cursor and Google Antigravity. Actual supported execution adapters/model combinations remain to be validated.

## 7. Review types and Git scope

Change review asks whether new changes are correct and maintainable. Use upstream `code-review` for implementation or repair diffs. Resolve an intended fixed point (branch, tag or SHA) and pin actual merge-base and reviewed HEAD automatically. Example: `git merge-base origin/main HEAD`, `git rev-parse HEAD`, `git diff origin/main...HEAD`. For a repair, capture HEAD immediately before starting; review cumulative repair changes and verify new regressions. If there is no new diff, do not pretend a change review occurred; acceptance audit still applies. Do not use a moving reference after pinning. Check that the baseline and target are available and appropriate.

Acceptance audit asks whether current code satisfies the ticket/specification, regardless of which commits introduced it. No historical base, original worktree or commit attribution required. Pin current committed HEAD of the intended integration/implementation branch, record branch and SHA in report only, and check `git status --porcelain`. If dirty implementation changes exist, require a clean snapshot or explicit safe isolation; do not discard user changes. Do not assume local HEAD is latest remote; identify intended branch and freshness. All concurrent audit reviewers examine the same snapshot. If HEAD or requirements change before status mutation, revalidate or invalidate stale results.

For historical reviews, upstream `code-review` can be given an older fixed point if available, but it is not the default retrospective mechanism. It may stop on empty diff after a merge. Current-state audit cannot establish whether an earlier implementation was correct or identify the introducing commit; that is an accepted trade-off.

## 8. Acceptance audit contract

Inputs: ticket Markdown, parent spec where available, authoritative acceptance criteria, current source and tests, applicable glossary, ADRs and approved requirement changes. Read all relevant implementation paths, dependencies and public interfaces; do not limit inspection to historical file ownership. Map each criterion to evidence, inspect test assertions rather than trust passing counts, run relevant checks and report gaps. Use read-only reviewer context; exploratory test artifacts must not mutate implementation. The implementer writes persistent regression tests during repair.

| Criterion outcome | Meaning |
|---|---|
| PASS | Sufficient evidence of current satisfaction |
| FAIL | Evidence of missing or incorrect behaviour |
| UNVERIFIED | Insufficient evidence or unavailable validation |
| SUPERSEDED | Authoritative later decision intentionally replaced requirement |

Record criterion text/reference, result, code location, test command/result, evidence, finding ID and limitations. Never infer supersession merely from later code; cite approved decision. UNVERIFIED is not PASS and not proof of a defect. Mandatory unverified criteria block certification; distinguish audit failure from implementation failure. Specification-wide audit includes requirements not covered by individual tickets, cross-ticket interactions and end-to-end behaviour. Reassess affected dependants rather than reopen all blindly.

Example: Ticket A requires tenant isolation; Ticket B adds search that bypasses it. Audit A against current code, reopen A if requirement still valid, repair any necessary code including B's files, verify both affected behaviours. B is reopened only if its own requirements fail. If B intentionally supersedes A through an approved decision, evaluate the newer requirement and do not undo it. Historical ticket closure can be preserved in tracker history, but our active ticket status represents current acceptance.

## 9. Review lifecycle and finding management

1. Establish scope, requirements and pinned snapshot; run independent Standards and Spec change review when there is a diff, plus current acceptance audit as applicable.
2. Preserve separate axes and stable IDs (STD-001, SPEC-001, AUD-001); correlate duplicates without losing source evidence. Findings include severity/impact, blocking flag, file/line, criterion or standard, evidence, suggested remedy.
3. Implementer validates findings; accepts, disputes with evidence, defers with proposed follow-up, or escalates ambiguity. No unilateral dismissal of material findings.
4. Repair accepted findings using TDD for observable behaviour; avoid scope creep. Run required tests, type checking, lint/build as configured; commit fixes separately.
5. Independent reviewer verifies previous findings and checks remediation diff for regressions; rerun affected acceptance criteria. New findings receive stable IDs. Record verified HEAD.
6. Repeat within a default maximum of three substantive review rounds including initial review. Round 2 verifies first remediation; round 3 verifies second remediation. If last review still has material findings, stop and escalate; no unverified final fix counted as complete. Stop earlier if gates pass. Human-approved extension must be explicit and recorded.

Finding lifecycle: OPEN -> ACCEPTED -> FIXED_PENDING_VERIFICATION -> VERIFIED; or DISPUTED -> approved WAIVED; or DEFERRED -> approved TRACKED with follow-up reference. Disputed/deferred without approval remain open. A reviewer can retract an erroneous finding with evidence; record that decision. Mandatory requirements cannot be waived by an agent; an authorised requirement change must be documented. Material security, data integrity, missing behaviour, failing mandatory tests and required standard violations normally block. Subjective smells, naming and unrelated pre-existing debt are assessed by impact, not automatically blockers. Preserve separate axis summaries, do not globally re-rank them.

## 10. Completion and ticket lifecycle

| Workflow outcome | Gate and action |
|---|---|
| COMPLETE | Required criteria satisfied, blocking findings verified, mandatory checks pass, no unapproved exceptions; permit normal finalisation |
| COMPLETE_WITH_WARNINGS | Same mandatory gates, only explicitly approved nonblocking exceptions remain; document follow-ups |
| BLOCKED | Unresolved material finding, ambiguity, unavailable independent reviewer, mandatory verification unavailable or round budget exhausted with unresolved work; preserve state and escalate |
| FAILED | Technical execution failure prevents implementation/validation; preserve work and report failure |

A failing test indicating a known defect is a blocker to fix; an inability to execute due to broken tooling may be FAILED or BLOCKED depending on recoverability. Reaching the round limit alone does not block a clean final verification. No PR-ready transition or ticket closure for BLOCKED/FAILED. Keep draft PR and affected tickets open, preserve commits, reports and worktrees needed for continuation. Do not merge automatically. Normal finalisation is conditional on verified current HEAD and requirements; a new change invalidates affected evidence.

Keep original ticket Markdown schema and `Status` field. Use configured native status vocabulary; `ready-for-agent`, `needs-info`, `resolved` are candidate mappings, not assumptions about all trackers. Do not introduce custom status tokens unless supported. Internal lifecycle states (in-progress, in-review, blocked) may live in sidecar reports if tracker lacks them. Reopen actionable invalidly resolved tickets to the native implementable status; uncheck only demonstrably failed existing checkboxes. Preserve all other content. Ambiguity maps to needs-info where supported. An unavailable test environment alone does not establish a defect; report verification blocked and do not certify current acceptance. For previously resolved tickets with only unverified criteria, preserve historical status unless policy explicitly authorises a non-resolved verification state; specification gate remains blocked. Confirm actual upstream ticket-selection semantics before claiming compatibility. Revised implementation skills must consume reopened tickets; original upstream skills may not understand sidecar findings or enforce our gate.

## 11. User-facing workflows

### implement-reviewed

Load ticket/spec and prior audit reports; check native status and dependencies; pin starting HEAD; inspect existing implementation (especially reopened tickets); implement missing behaviour with TDD; run checks and commit; independent change review plus acceptance audit; bounded remediation and verification; update native status only after gate. Report branch, commits, findings, tests and outcome. Do not restart already-correct work.

### implement-spec-reviewed

Load specification and ticket graph; detect cycles/missing dependencies; identify or resume integration branch safely; preserve resolved verified tickets, reassess stale evidence, schedule actionable tickets respecting dependencies; use isolated worktrees and fresh implementers for parallel independent slices. Serialise integration and tracker writes; validate merges and conflicts. Audit integrated HEAD against ticket and specification requirements, perform change review and bounded remediation. Recheck affected dependencies and full mandatory quality gates. Only then mark draft PR ready or close eligible tickets per configured tracker. Clean up only owned, safely integrated worktrees; preserve blocked work. Resume from sidecar state without duplicating commits or tickets. Never assume resolved status alone proves current acceptance.

### review-resolve <ticket> [--mode audit|reopen|repair]

Default proposed mode: reopen. Load original ticket and authoritative spec; pin current code; run independent acceptance audit; report evidence and reconcile status. Audit mode writes reports only, no ticket/code changes. Reopen mode changes native status/checklists only for demonstrated defects. Repair mode reopens and runs TDD, new-diff code review, acceptance verification and bounded gate. No historical diff reconstruction. If no defects, preserve resolved status; do not close previously open tickets without completion evidence and authorised mode.

### review-resolve-spec <spec> [--mode audit|reopen|repair]

Same modes, across all associated tickets and the full spec. Audit concurrently on one pinned revision before mutation. Consolidate evidence, deduplicate cross-ticket findings, reassess transitive dependants and reopen only demonstrably affected tickets. Missing spec requirements not represented by any ticket require a proposed or authorised new remediation ticket, not arbitrary reopening. In repair mode schedule dependency-aware repairs and re-audit integrated HEAD. Spec remains incomplete while mandatory gaps exist. Argument syntax is illustrative and must be adapted to actual harness invocation.

## 12. Reports and persistence

Use separate Markdown and JSON reports under a repository-configured location, e.g. `.scratch/<spec>/reviews/<ticket-id>/<run-id>/`. Use stable ticket identity, unique run IDs, atomic writes, schema validation and concurrency locks. Do not rely on deleted worktrees or ephemeral chat context. If scratch is ignored, explicitly retain/share reports through an approved durable mechanism; do not assume they are versioned. Avoid storing secrets or unnecessary source excerpts. Do not edit ticket schema or add mandatory trailers.

```text
.scratch/<spec>/
  SPEC.md
  issues/03-access.md          # upstream format unchanged
  reviews/03-access/<run-id>/
    AUDIT-001.json / .md
    REVIEW-001.json / .md
    RESPONSE-001.json / .md
    VERIFICATION-002.json / .md
    SUMMARY.json / .md
  reviews/spec/<run-id>/...
```

Request fields: schema version, run/review ID, operation (change-review, acceptance-audit, verification), axis, repository/snapshot path, target SHA, base SHA only for diff review, spec/ticket references and content hashes, applicable standards, previous report and remediation references, requested model/adapter. Response: matching IDs and scope, actual reviewer identity where available, criterion results, findings with evidence and disposition, test commands/results, limitations, errors, timestamps. Reject wrong SHA, wrong axis, missing mandatory fields or malformed responses. JSON is canonical; Markdown generated from it for humans. Summary includes completion status, review rounds, unresolved IDs, approved exceptions, quality gates, final HEAD, ticket/PR state, next action. Record audit target SHA in reports only.

## 13. Proposed source layout

```text
skills/engineering/               # proposed placement beside upstream skills; verify discovery
  implement-reviewed/SKILL.md
  implement-spec-reviewed/SKILL.md
  review-resolve/SKILL.md
  review-resolve-spec/SKILL.md
  acceptance-audit/SKILL.md
  review-and-resolve/SKILL.md
  independent-review/SKILL.md
  independent-review/adapters/{internal,external-cli,external-mcp}.md
  resolve-review/SKILL.md
  ticket-lifecycle/SKILL.md
  schemas/{review-request,review-report,audit-report}.schema.json
  templates/review.config.yaml
  tests/fixtures/                 # native ticket and Git fixtures
  README.md
docs/enhanced-workflows-design.md
```

No modified ticket template or historical metadata schema. Decide whether executable adapters belong in scripts or skill-local resources after checking installation packaging. Prefer small reusable instructions and deterministic helper scripts for validation, locking and Git operations rather than relying on prompts for all invariants.

## 14. Implementation plan and acceptance tests

Phase 0: clone/fork, pin upstream revision, inspect actual skill discovery, tracker statuses, license, subagent contracts and existing tests. Record deviations from this design. Phase 1: schemas, config validation, report persistence, native ticket lifecycle and Git snapshot helpers. Phase 2: reviewer dispatcher with mock adapters, then real internal and one external CLI/MCP integration at a time. Phase 3: acceptance audit and standalone reopen workflows. Phase 4: bounded remediation and enhanced single-ticket implementation. Phase 5: spec orchestration, dependency-aware resume, integration gates. Phase 6: compatibility tests, four-platform packaging, documentation and upstream merge rehearsal.

| ID | Acceptance scenario | Expected result |
|---|---|---|
| T01 | Internal reviewer configured model | Fresh independent contexts; identity recorded or capability blocked |
| T02 | External CLI/MCP reviewer | Noninteractive validated report; no manual handoff |
| T03 | Timeout, invalid JSON, wrong SHA, missing model | Retry where appropriate, then BLOCKED; no silent fallback |
| T04 | Reviewer attempts code mutation | Reject report; preserve original code |
| T05 | Behavioural defect | Regression test fails before fix, passes after; independent verification |
| T06 | Review finds no blockers | Early completion if all other gates pass |
| T07 | Three rounds with remaining blocker | Stop; draft PR and affected tickets open |
| T08 | Approved nonblocking exception | COMPLETE_WITH_WARNINGS with evidence and follow-up |
| T09 | Legacy resolved ticket, no history/worktree | Current-state audit works without historical SHAs |
| T10 | A broken by later B | Reopen A; reassess B; verify both after repair |
| T11 | Approved superseding requirement | Do not reopen solely for obsolete behaviour |
| T12 | Unavailable verification infrastructure | UNVERIFIED, no false pass or invented defect |
| T13 | Audit-only mode | No ticket/code mutation |
| T14 | Reopen mode | Native status/checklist only; original schema preserved |
| T15 | Repair mode | Fresh baseline diff review and acceptance re-audit |
| T16 | All tickets pass but integration fails | Spec blocked; remediation ticket proposed/created with authority |
| T17 | Reopened dependency | Reassess transitive dependants, preserve unaffected work |
| T18 | Concurrent audits and moving HEAD | Same pinned snapshot; stale results rejected before mutation |
| T19 | Resume after interruption | No duplicate work or premature cleanup |
| T20 | Upstream update | Original skills still install/run; custom tests pass after merge |

Use deterministic fixture repositories, mock reviewer outputs, status-transition tests and end-to-end agent smoke tests. Test actual adapter authentication, permissions and model selection separately. Tests listed are planned, not executed. Release only after mandatory cases pass for supported environments; document unsupported adapters and trackers.

## 15. Decisions and open questions

Confirmed direction: separate downstream project; internal and external reviewer modes; standalone ticket/spec audit workflows; current-state acceptance as retrospective default; unchanged ticket format; no historical SHA reconstruction; native reopening; upstream change review retained; bounded independent verification and conditional completion.

Proposed defaults requiring implementation validation or confirmation: distinct enhanced skill names; three review rounds; reopen default; local Markdown tracker first; generic adapter architecture; JSON plus Markdown reports; config path; native status mapping; exact report retention policy; supported execution models and CLI/MCP contracts. GitHub or other tracker support can follow once local workflow is proven. Determine how to handle verification-only uncertainty in tracker status, who can approve exceptions and new tickets, and how spec changes are authorised. These are design decisions, not existing upstream features.

Risks: upstream drift, unsupported nested skill/model selection, external agent permissions and data exposure, ambiguous requirements, stale audit evidence, false confidence from tests, status incompatibility and concurrent integration. Mitigate with pinned snapshots, explicit capability checks, separate reports, evidence-based acceptance, conservative gates, tracker adapters, deterministic tests and periodic upstream compatibility review.

## 16. Definition of done for this project

All four user-facing skills discoverable in supported harnesses; upstream ticket format and skills unchanged; supported internal/external adapters demonstrated without human handoff; current-state audits work on legacy tickets; native reopening and resume verified; independent bounded remediation and completion gates enforced; structured reports reproducible; tests and installation documentation complete; upstream merge rehearsal successful. No claim of production readiness until these are actually validated.


## 17. Distribution, installation and release management

### 17.1 Distribution architecture

Target Claude Code, Codex, Cursor and Google Antigravity (App, IDE and CLI where applicable). Retain a single canonical set of skill files and package a full downstream bundle with distinct plugin/marketplace identities (proposed `enhanced-engineering-skills` and `enhanced-skills`). Preserve upstream discovery conventions, license and setup skill. Prefer new skills alongside upstream engineering skills rather than a separate custom-skills tree; verify the checkout and actual manifest paths before edits. Do not copy instructions into four independently maintained trees. Host-specific manifests or generated adapters are acceptable. Avoid duplicate registrations from simultaneous upstream/downstream installations. Keep release installs isolated from development installs.

### 17.2 Installation routes

The following downstream commands are intended examples, not tested or published commands. Substitute your fork owner and final manifest identifiers. Run project-scoped commands in the consuming project, not the source repository unless deliberately testing it.

| Environment | Proposed stable installation | Development / verification |
|---|---|---|
| Claude Code | `claude plugin marketplace add YOUR_USERNAME/skills` then `claude plugin install enhanced-engineering-skills@enhanced-skills` | Local plugin directory; confirm nested skill loading and namespaced invocation |
| Codex | `codex plugin marketplace add YOUR_USERNAME/skills` then `codex plugin add enhanced-engineering-skills@enhanced-skills` | Validate local marketplace support or local skill installation; confirm invocation syntax |
| Cursor | `npx skills@latest add YOUR_USERNAME/skills -a cursor` | Install from local checkout in disposable workspace |
| Antigravity App/IDE | `npx skills@latest add YOUR_USERNAME/skills -a antigravity` | Verify workspace discovery at `.agents/skills/<name>/SKILL.md` |
| Antigravity CLI | Workspace skill installation as above, or `agy plugin install https://github.com/YOUR_USERNAME/skills` after compatible plugin packaging exists | `/skills` / `/skills reload`; test local plugin with `agy plugin install /path/to/plugin` once packaged |

Google's current documentation describes `.agents/skills/` as the preferred workspace path; `.agent/skills/` is legacy-compatible. Shared global location is `~/.gemini/config/skills/`; CLI also supports `~/.gemini/antigravity-cli/skills/`. Google's codelab warns that generic global `npx skills` installs into `~/.agents/skills` may not be discovered by Antigravity CLI. Prefer workspace-scoped installation or explicitly copy complete selected skill folders into the documented shared global location; verify actual discovery. Do not assume Gemini CLI and Antigravity CLI are interchangeable. Native `agy plugin` support is a useful optional distribution route, distinct from ordinary skill-folder installation. Validate manifest requirements against current docs. Do not advertise native Antigravity plugin support until tested.

Sources (checked 1 Dec 2026):
- https://antigravity.google/docs/skills
- https://codelabs.developers.google.com/getting-started-with-antigravity-skills
- https://github.com/mattpocock/skills (inspect cloned README/manifests for exact upstream installation contracts)

### 17.3 Capability and safety gates

Installation compatibility means discovery and manual invocation; execution compatibility additionally requires callable supporting skills, fresh independent context, explicit model selection where configured, and/or approved noninteractive CLI/MCP execution with correct isolation. Test each separately across all four environments. Do not infer support from installation alone. If the chosen reviewer cannot be invoked independently, return BLOCKED rather than silently fall back. Record actual host versions, supported backends, model IDs, authentication and limitations in a release compatibility matrix. Use approved commands, bounded timeouts, sanitized logs and read-only reviewer access; do not pass secrets in reports.

Preserve `setup-matt-pocock-skills`. A separate proposed `setup-enhanced-workflows` may configure reviewer and policies after upstream setup. Avoid hardcoding host-specific slash commands inside portable skills; map through host adapters. Verify explicit-only invocation semantics, namespacing, scripts/resources and JSON schema availability after packaging.

### 17.4 Release tests (additional to T01–T20)

| ID | Acceptance scenario |
|---|---|
| T21 | Fresh Claude Code plugin installation, discovery and nested invocation |
| T22 | Fresh Codex plugin installation and invocation |
| T23 | Cursor skills CLI fresh and local installations |
| T24 | Antigravity workspace installation and discovery in App/IDE and CLI |
| T25 | Antigravity shared global installation; optional native plugin install if advertised |
| T26 | Upgrade and rollback in each supported environment without duplicate skills |
| T27 | Unsupported reviewer/model fails closed despite successful skill installation |
| T28 | Manifest/resource validation and original upstream skill smoke tests |
| T29 | Upstream merge rehearsal preserves ancestry, clean mirror and stable distribution |
| T30 | Stable release points to tested commit and documents host-specific capabilities |

Release only after relevant mandatory gates pass. Optional native Antigravity plugin packaging may be deferred with explicit documentation. Updates from upstream must pass downstream integration tests before main promotion. Pin release tags or commits when installer supports it; otherwise use a verified checkout for reproducible installs. Confirm each installer's cache/update and rollback behavior. Never auto-update from upstream directly in production projects using the downstream bundle.

## 18. Local development kickoff

Prerequisites: Git, GitHub account and credentials, Node.js/npm for skills CLI, installed target coding agents. Fork and clone using section 4. Copy this file to `docs/enhanced-workflows-design.md`, commit on develop and push. Open the checkout with an existing upstream installation (one installation route per host); do not remove the working upstream installation until downstream release passes tests. Inspect root AGENTS.md, README, packaging, scripts, tests and license first. Run upstream setup only if needed for this repository, preserving its existing configuration. Use disposable consumer projects for local installation and execution smoke tests, not daily application workspaces.

Suggested first agent prompt: Read the design in full; inspect and record the upstream baseline and actual invocation/packaging contracts; compare assumptions; investigate the four environments and reviewer adapters; identify gaps and propose independently testable vertical slices. Do not implement before resolving material uncertainties. Use wayfinder when investigation spans sessions; grill-with-docs for focused design questions; then to-spec and to-tickets. Implement incrementally with upstream skills while custom versions are not yet ready.

Revision 0.2 supersedes the earlier main-as-mirror strategy and adds four-environment distribution, installation and release requirements. No repository has been cloned, no manifests changed, no installations or tests executed as part of this document revision. Exact downstream identifiers, host versions, adapter capabilities and packaging paths remain implementation decisions.
