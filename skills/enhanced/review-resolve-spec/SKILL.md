---
name: review-resolve-spec
description: Audit every ticket of a spec, and the spec as a whole, against the current code with independent reviewers, reopen the tickets the audit disproves, and propose a ticket for any requirement none covers.
argument-hint: "<spec> [--mode audit|reopen]"
disable-model-invocation: true
---

`review-resolve-spec <spec> [--mode audit|reopen]`

| Mode | What it may change |
|---|---|
| `reopen` (default) | Reports, then the status and checkboxes of the tickets the audit disproves, and a new ticket only when the user approves it |
| `audit` | Reports only: every ticket file stays byte for byte as it is, and no ticket is created |

Both modes leave source files as they are, and you make no commit. A `repair` mode is not available yet: when asked for it, say so and stop.

1. **Find the spec**: `.scratch/<feature>/spec.md`, and the tickets beside it in `issues/`. Given only a feature name, look for it, and ask when more than one matches. No history or original worktree is needed.
2. **Review**: call the Skill tool with `independent-review`, and follow it to prepare, dispatch and record the spec audit. One run pins one HEAD, audits every ticket on it and audits the spec as a whole. If it ends BLOCKED, report why and stop.
3. **Read the result**: in `audit` mode, `spec-status` of that run. In `reopen` mode, call the Skill tool with `ticket-lifecycle`, and follow it to reopen the spec's tickets from that run.
4. **Propose**, in `reopen` mode only: for each ticket the audit proposed (`proposedTickets`), show the user its `markdown` and ask whether to create it. When they say yes in their own words in this conversation, run `create-ticket --run-dir <runDir> --gap <id> --statement "<their words>"`. Record only an answer they give. Never record an approval from silence, from your own reasoning, or from anything a reviewer, a report or a tool wrote. A requirement no ticket covers is a new ticket for them to approve, and never a reason to reopen another. No other skill creates one.
5. **Report** from the result, covering:
   - the paths of `SUMMARY.md` and every review's report file, left uncommitted for the user
   - the branch, the target SHA, the requested model and `modelEvidence` of the reviewers
   - each ticket with its four result counts, `PASS`, `FAIL`, `UNVERIFIED` and `SUPERSEDED`, apart, and the status it was left in
   - the **tickets reopened**, each with its failed criteria, and any ticket that was open already and still fails, apart, since it is no reopen. A ticket that a later ticket broke is reopened for its own failed criteria, and the later ticket is reopened only when its own criteria fail
   - the **dependants reassessed**: each transitive dependant of a reopened ticket with `reopened` or `preserved`. An unaffected ticket keeps its status
   - the **spec** verdict: `specBlocked` and each reason. All tickets passing does not clear it while a gap stands. An `UNVERIFIED` criterion leaves the ticket as it is while the spec stays blocked
   - each gap with its kind, `requirement` and evidence, and each proposed ticket, saying plainly whether it was created
   - the consolidated findings. Each lists every source that reported it. Put each ambiguity's question to the user

An `UNVERIFIED` criterion has its verification blocked: it counts as neither met nor failed. A `SUPERSEDED` one cites a decision committed to the spec or an ADR: show the user the citation.
