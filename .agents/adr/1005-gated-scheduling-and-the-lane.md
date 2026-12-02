# `implement-spec-reviewed`: gated scheduling and the integration lane

Ticket 14 of the enhanced workflows adds scheduling to `implement-spec-reviewed`. These decisions record how tickets are admitted, how work reaches the integration branch and what is kept, since the schedule is a sidecar report and its rules are hard to change once runs carry it. They build on [ADR 1001](./1001-review-gate-ledger-and-verified-findings.md) (the ticket gate), [ADR 1002](./1002-implement-reviewed-run-state.md) (run state) and [ADR 1004](./1004-spec-repair-and-the-spec-gate.md) (repair order).

## Decisions

1. **The schedule records facts, and the state of each ticket is derived.** `.scratch/<feature>/reviews/spec/schedule.json` holds, per ticket, when an implementer started (base, branch, worktree), the integration HEAD before and after its merge, and a mid-run block. Whether a ticket is `ready`, `implementing`, `merging`, `gating`, `passed`, `paused` or `blocked` is computed by `schedule-status` from those records, the run plan, the tickets and each ticket's gate ledger, as the phase of `implement-reviewed` is (ADR 1002, decision 2). A stored state could disagree with the ledger after a crash. The CLI reads git and writes none: the orchestrator creates the worktree and does the merge, and the CLI checks the result.

2. **A blocker has passed only through its own gate.** A ticket counts as passed when the plan found it `resolved`, or when its ledger closed COMPLETE or COMPLETE_WITH_WARNINGS after the merge was recorded and its status is `resolved`. A ticket that is `resolved` any other way is `unverified`, and pauses what waits for it: nothing is built on work this run did not gate (spec story 59). A `wontfix` blocker is blocked too, since only the developer can say what its dependants do.

3. **One lane carries merges, remediation and tracker writes.** `schedule-merge-begin` takes it and a ticket's gate holds it until `gate-close` records the close. The gate pins the integration HEAD (`gate-round` and `gate-close` refuse a moved HEAD), so a second merge during a gate would make its reviews stale, and remediation commits would interleave with another ticket's. The cost is that a finished implementer waits for the open gate before it merges. Implementers are not in the lane and keep working, which is what spec story 60 asks for. Merges overlapping, or a merge starting during a gate, are refused as `lane-busy`, and a lock around the schedule makes two commands racing for the lane refuse one of them. A BLOCKED or FAILED close frees the lane too, since the ticket stays as it is and the gate's reports stay on record.

4. **A gate must have reviewed that diff to pass.** A close that resolved the ticket counts only when the rounds taken since the merge reviewed from the recorded `before`: the first with a change review when the diff is not empty, and every change review from that base. Otherwise the ticket is `unverified` and its dependants wait, whatever the ledger says. The prose alone could not stop an audit-only gate, or one reviewing from the wrong base, from unblocking dependants.

   A gate reviews its ticket's merged diff from the HEAD recorded before the merge.** `schedule-merge-end` prints that `before` as the base for the gate's change review (`prepare-change --base <before> --cumulative`), so no earlier ticket's work is in the diff. `before` equal to `after` is an empty diff, which the change review already reports as no review having taken place, while the acceptance audit still runs.

5. **The tracker is committed before the lane is reused.** A resolving gate leaves the ticket file modified, and the next merge and gate refuse a tree with uncommitted changes outside reports. The orchestrator commits the ticket by name between gates (ADR 1004, decision 7). Reports stay uncommitted for the developer.

6. **A mid-run decision blocks its ticket and is cleared only by a later pre-flight.** `schedule-block` records the question. A block recorded before the plan's `createdAt` is ignored, since the developer's answer is a new pre-flight. A ticket in its merge or its gate cannot be blocked this way: its gate ends BLOCKED itself. A merge conflict is such a decision: the orchestrator aborts the merge, gives the lane up (`schedule-merge-end --abort`) and blocks the ticket, never resolving the conflict itself.

7. **The gate runs in the orchestrator's own conversation.** A gate dispatches reviewers, which an implementer subagent cannot do on most hosts. Gates run in the orchestrator, while the implementers it started in the background keep working. It is a consequence of the host, not of the CLI, and a host where subagents can dispatch could move gates out without a change to the schedule.

## Consequences

- An independent ticket may start while another ticket's merge or gate holds the lane, and then branches from a HEAD that holds that unreviewed merge and any remediation so far. Its own gate reviews its diff from its own `before`, so the earlier ticket's work never counts as its change. Starting only from a reviewed HEAD would stop implementers overlapping gates, which is the point of the lane.
- A `schedule-start` whose worktree was never made (the git command failed) may be run again, and records a new base.

- Gates are serial and only implementers overlap them. A spec with many independent tickets spends its wall-clock on gates, and the lane is the first thing to relax if that matters. A snapshot-based gate that tolerates a moved HEAD would need `gate-round` and `gate-close` to change first.
- The reviewer budget is the developer's limit and the skill asks the orchestrator to count against it. The CLI does not count reviewer runs yet.
- A blocked ticket's later resumption reviews from its recorded `before`, which includes tickets merged after it. A resumed gate of a blocked ticket is better run through `implement-reviewed`, which reviews from its own base.
- Worktree cleanup, integration checkpoints, the final spec gate and the partial-run summary belong to ticket 15. The schedule records each worktree so that cleanup can tell which it owns.
