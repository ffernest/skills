---
name: ticket-lifecycle
description: "Read a local ticket's native status and acceptance checkboxes, or reopen it from a recorded acceptance audit. Use when a ticket under .scratch/ needs its status or checkboxes read or corrected."
---

A ticket's status line and checkboxes are read and changed through the helper CLI, which changes those characters and keeps every other byte. The CLI is the ticket's only editor here, even for a one-character change.

The CLI is `scripts/cli.mjs` in the `independent-review` skill's folder; call the Skill tool with `independent-review` if you do not have its path. Run it with `node` from inside the repository.

## Read

`ticket-status --ticket <path>` prints `status`, `statusForm` (`plain` for `Status:`, `bold` for `**Status:**`) and each criterion with `ticked`.

## Reopen

`reopen --run-dir <runDir>` applies the audit recorded for that run, once `record` or `run` has printed `"ok": true` for every review in it. Those records are its only input: the CLI decides what changes, and it only ever moves a ticket away from done. A `FAIL` or ambiguity from any one reviewer counts.

The audit holds only for the branch, HEAD, ticket and spec it pinned, so reopen straight after recording. Any commit, including one that only adds the reports, voids it.

- A `FAIL` unticks that criterion, and takes a `resolved` ticket to `ready-for-agent`.
- An ambiguity takes a `resolved` or `ready-for-agent` ticket to `needs-info`, ahead of `ready-for-agent`.
- `PASS`, `SUPERSEDED` and an `UNVERIFIED` with no ambiguity change nothing.
- An open ticket otherwise keeps its status, and a `wontfix` ticket is left untouched.

It prints:

- `status` (`before` and `after`), `unticked` and `changed`.
- `questions`: each ambiguity. Put them to the user. The requirement is theirs to settle and to rewrite.
- `verificationBlocked`: criteria nobody could judge, neither met nor failed. A `resolved` ticket keeps its status, and the audit does **not** certify it.

The ticket is left uncommitted for the user.

No command ticks a box or sets `resolved`. Asked to close a ticket, say that these workflows cannot do it yet.

## Refusals

Exit 3 is BLOCKED and leaves the ticket as it was. Report the `reason`, `message` and `details`, and stop there.

- `status-line`: the ticket needs exactly one status line, holding a known status. The user fixes it.
- `ticket-encoding`: the file is not UTF-8. The user converts it.
- `tracker-locked`: another command is writing a ticket. Once it has finished, the same `reopen` can run again. Deleting a leftover lock is the user's call.
- `stale-audit`: `details` names what moved since the audit, possibly through an earlier `reopen` of this run. The user's commits and edits stay as they are, and a fresh audit judges them.
- Any other reason means the audit no longer fits the ticket, or there is no usable audit. A fresh audit is the way forward.
