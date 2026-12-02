---
name: ticket-lifecycle
description: "Read a local ticket's native status and acceptance checkboxes, or reopen it from a recorded acceptance audit. Use when a ticket under .scratch/ needs its status or checkboxes read or corrected."
---

A ticket's status line and checkboxes are read and changed through the helper CLI, which changes those characters and keeps every other byte. The CLI is the ticket's only editor here, even for a one-character change.

The CLI is `scripts/cli.mjs` in the `independent-review` skill's folder; call the Skill tool with `independent-review` if you do not have its path. Run it with `node` from inside the repository.

## Read

`ticket-status --ticket <path>` prints `status`, `statusForm` (`plain` for `Status:`, `bold` for `**Status:**`) and each criterion with `ticked`.

## Reopen

`reopen --run-dir <runDir>` applies the audit recorded for that run, once `record` or `run` has printed `"ok": true` for every review in it. Those records are its only input. The CLI decides what changes, and it only ever moves a ticket away from done, so take what changed from what it prints.

A ticket it takes from `resolved` to `ready-for-agent` also starts a new round budget for the repair that follows: the ledger counts only the rounds taken since, and drops extra rounds approved for the earlier run. Earlier rounds and findings stay on record. A ticket that was open already keeps the rounds it spent.

The audit holds only for the branch, HEAD, ticket and spec it pinned, so reopen straight after recording. Any commit, including one that only adds the reports, voids it.

It prints:

- `status` (`before` and `after`), `unticked` and `changed`.
- `questions`: each ambiguity. Put them to the user. The requirement is theirs to settle and to rewrite.
- `verificationBlocked`: criteria nobody could judge, neither met nor failed. While any is listed, the audit does **not** certify the ticket, even one still `resolved`.

The ticket is left uncommitted for the user.

`reopen` never ticks a box or sets `resolved`. Only the completion gate does, through `gate-close`, which `review-and-resolve` runs after its review rounds: it resolves the ticket and ticks the criteria the last audit found `PASS` when the outcome is COMPLETE or COMPLETE_WITH_WARNINGS, and changes nothing otherwise. Asked to close a ticket, call the Skill tool with `review-and-resolve` rather than editing it.

## Reopen a spec's tickets

`reopen-spec --run-dir <runDir>` applies a spec run (`independent-review` prepares one with `prepare-spec`) once every review in it is recorded. Each ticket's own audit decides that ticket, as `reopen` does for one: a failed criterion is unticked and takes a `resolved` ticket to `ready-for-agent`, an ambiguity takes it to `needs-info`, and a `wontfix` ticket is left alone. A ticket whose own criteria all pass keeps its status and every byte, even when a ticket it depends on is reopened.

It checks that HEAD, the spec and every ticket are as the audit pinned them before it writes any, under one lock, and it creates no ticket. It prints what `spec-status` prints, plus `reopened` and `changed`:

- `reopened`: the tickets taken from `resolved` to `ready-for-agent` for a failed criterion. A ticket that was open already and fails keeps its status, is no reopen, and still blocks the spec through `reasons`. `reassessed`: each transitive dependant of those, with `reopened` or `preserved`, which its own audit decided.
- `specBlocked` and its `reasons`. An `UNVERIFIED` criterion leaves a ticket as it is and the spec blocked, and so does a blocking gap while every ticket passes.
- `proposedTickets`: proposals from the spec audit, for the user to approve. They exist only as text until the user approves one.

A ticket taken from `resolved` to `ready-for-agent` starts a new round budget, as in `reopen`. The tickets are left uncommitted for the user. The refusals below are `reopen`'s too: a `stale-audit` here names every document that moved.

## Refusals

Exit 3 is BLOCKED and leaves the ticket as it was. Report the `reason`, `message` and `details`, and stop there.

- `status-line`: the ticket needs exactly one status line, holding a known status. The user fixes it.
- `ticket-encoding`: the file is not UTF-8. The user converts it.
- `tracker-locked`: another command is writing a ticket. Once it has finished, the same `reopen` can run again. Deleting a leftover lock is the user's call.
- `stale-audit`: `details` names what moved since the audit, possibly through an earlier `reopen` of this run. The user's commits and edits stay as they are, and a fresh audit judges them.
- Any other reason means the audit no longer fits the ticket, or there is no usable audit. A fresh audit is the way forward.
