# Acceptance audit AUDIT-001

- Run: 20261201T222647Z-c96f5b
- Ticket: .scratch/enhanced-workflows/issues/06-stale-audit-rejection.md (sha256 6d49b92daec59572fc17a1a10da46ee979c79eaf553ff3a0e0f88758c3b3dace)
- Spec: .scratch/enhanced-workflows/spec.md (sha256 98458685a571b2e64fe4a0b1edc580cae2195f329884690a5f0eb697feb89735)
- Branch: enhanced-workflows-02-06
- Target SHA: 0c1ad5c3d4aa018641b781d0bbc6d19d7e71998e
- Reviewer: internal
- Requested model: opus
- Self-reported model: claude-opus-5-5
- Served model: not reported by the host
- Model evidence: requested-unverified
- Reviewer attempt: 1 (discarded: none)
- Requested at: 2026-12-01T22:26:47.967Z
- Recorded at: 2026-12-01T22:35:02.882Z
- Uncommitted changes left out of the audit: none

Results: 4 PASS, 0 FAIL, 0 UNVERIFIED, 0 SUPERSEDED

## AC1: PASS

> Concurrent audit reviewers in one run examine the same pinned snapshot (design T18)

- Code:
  - skills/enhanced/independent-review/scripts/lib/commands.mjs:106
  - skills/enhanced/independent-review/scripts/lib/commands.mjs:130
  - skills/enhanced/independent-review/scripts/lib/git.mjs:172
  - scripts/enhanced/review-cli.test.mjs:943
- Tests:
  - node --test --test-name-pattern="same pinned snapshot|several reviews records each" scripts/enhanced/review-cli.test.mjs (passed) exit 0; # pass 2, # fail 0, including 'concurrent reviewers in one run examine the same pinned snapshot (T18)'
- Evidence: prepare pins branch, HEAD SHA, ticket and spec bytes once into a single `pinned` object (commands.mjs 106-128) and writes every --reviewers request from it, each with its own clone of that same SHA (commands.mjs 130-138, git.mjs cloneSnapshot). Spec story 11 asks for an isolated copy per reviewer and story 22 for the same snapshot; separate clones of one pinned commit and one set of requirement hashes satisfies both. The T18 test prepares 3 reviewers, asserts identical runId/branch/targetSha/ticket/spec/criteria across requests, that each snapshot's HEAD equals the pinned SHA, that snapshot and report paths are distinct, and then runs all three concurrently, asserting each record carries the pinned SHA and ticket hash. Each review's request file is also watched by the integrity baseline (integrity.mjs 88-93), so a reviewer cannot edit its pin.
- Limitations: none
- Findings: none

## AC2: PASS

> If HEAD moves or a ticket or spec changes between audit and mutation, the results are invalidated and no ticket is changed

- Code:
  - skills/enhanced/independent-review/scripts/lib/lifecycle.mjs:71
  - skills/enhanced/independent-review/scripts/lib/lifecycle.mjs:101
  - skills/enhanced/independent-review/scripts/lib/integrity.mjs:104
  - scripts/enhanced/reopen-cli.test.mjs:489
- Tests:
  - node --test --test-name-pattern="invalidates it|after the audit is not changed|since the audit is not changed|stale audit is refused|cannot be replayed|resolved again after later work|refused reopen releases|HEAD moving between two" scripts/enhanced/reopen-cli.test.mjs (passed) exit 0; # pass 14, # fail 0 (new commit, branch switch at same commit, ticket edits, spec edited/deleted/added, replay, stale-but-no-op)
- Evidence: The only ticket writer in the helper is reopen -> changeTicket (lifecycle.mjs 101-111; no other writeAtomically/writeFileSync targets a ticket, and ticket-lifecycle SKILL.md makes the CLI the ticket's only editor). Under the tracker lock it re-reads the ticket and, for every request of the run, calls requireFresh (lifecycle.mjs 71-93), which compares current branch and HEAD with the pin and sha256 of ticket and spec with the pinned hashes, including a spec added or removed, and throws stale-audit before change() or writeAtomically runs. Before reopen, record/run also reject any report once HEAD, tracked files or requirements moved since prepare (integrity.mjs assertUntouched). Tests assert reason stale-audit, the detail names what moved, and the ticket bytes are unchanged.
- Limitations: none
- Findings: none

## AC3: PASS

> Two concurrent report writes never corrupt each other

- Code:
  - skills/enhanced/independent-review/scripts/lib/files.mjs:12
  - skills/enhanced/independent-review/scripts/lib/files.mjs:31
  - skills/enhanced/independent-review/scripts/lib/commands.mjs:181
  - skills/enhanced/independent-review/scripts/lib/record.mjs:68
  - scripts/enhanced/review-cli.test.mjs:1059
- Tests:
  - node --test --test-name-pattern="concurrent writes of one report|never visible half written|interrupted releases" scripts/enhanced/review-cli.test.mjs (passed) exit 0; # pass 3, # fail 0
  - node --test --test-name-pattern="same pinned snapshot|several reviews records each" scripts/enhanced/review-cli.test.mjs (passed) exit 0; # pass 2, # fail 0 (three reviews of one run written concurrently into one reviews folder, each whole)
  - node --test --test-name-pattern="concurrent reopens|another process is changing|keeps its file mode" scripts/enhanced/reopen-cli.test.mjs (passed) exit 0; # pass 3, # fail 0
- Evidence: Both report-writing commands, run and record, go through withPendingReview (commands.mjs 181-191), which holds an O_EXCL lock file per review (files.mjs withLock, flag wx) for the whole attempt and refuses a held lock as report-locked; it also refuses a review already recorded. Every record file (JSON, Markdown, receipt) is written by writeAtomically (files.mjs 12-23: unique temp file with wx, then rename), so readers see old or whole new content. Different reviews write distinct per-reviewId paths. Ticket writes use a separate tracker lock plus atomic rename. Tests: a second concurrent writer of one report is blocked with report-locked and the record holds only the first writer's content; a polling reader never sees a half-written record; three concurrent reviews each produce a whole record; five rounds of concurrent reopens never mix edits.
- Limitations: none
- Findings: none

## AC4: PASS

> Each case is covered by helper CLI tests

- Code:
  - scripts/enhanced/review-cli.test.mjs:943
  - scripts/enhanced/review-cli.test.mjs:1059
  - scripts/enhanced/reopen-cli.test.mjs:489
  - scripts/enhanced/reopen-cli.test.mjs:623
- Tests:
  - node --test --test-name-pattern="same pinned snapshot|several reviews records each" scripts/enhanced/review-cli.test.mjs (passed) exit 0; # pass 2, # fail 0
  - node --test --test-name-pattern="invalidates it|after the audit is not changed|since the audit is not changed|stale audit is refused|cannot be replayed|resolved again after later work|refused reopen releases|HEAD moving between two" scripts/enhanced/reopen-cli.test.mjs (passed) exit 0; # pass 14, # fail 0
  - node --test --test-name-pattern="concurrent writes of one report|never visible half written|interrupted releases" scripts/enhanced/review-cli.test.mjs (passed) exit 0; # pass 3, # fail 0
- Evidence: Each case is exercised through the CLI as a process against fixture git repositories (cli/cliAsync helpers spawning cli.mjs), and the assertions would fail if the behaviour broke: request pins and snapshot HEADs compared (AC1), reason stale-audit plus unchanged ticket bytes for HEAD, branch, ticket and spec moves (AC2), report-locked for the second writer and single whole record contents (AC3). The full test files were also run: review-cli 113/114 and reopen-cli 65/66 passed; the one failure in each is the built-bundle test, which fails because the snapshot has no node_modules ('Cannot find package yaml' imported by scripts/enhanced/build-bundle.mjs), and is unrelated to these criteria.
- Limitations:
  - The full suites were not listed as tests because each has one environment-only failure (missing devDependency 'yaml' in the snapshot for the bundle-build tests); dependencies were not installed. Only the targeted, criterion-relevant tests are listed.
- Findings: none

## Findings

None.

## Audit notes

- Limitations:
  - AC1 reads 'same pinned snapshot' as the same pinned commit and requirement bytes, with an isolated clone per reviewer, as spec stories 11 and 22 together require.
  - Bundle tests ('the CLI runs from a built bundle' and 'a built bundle reads and reopens a ticket') failed in the snapshot only because npm dependencies were not installed; not judged here.
- Errors: none
