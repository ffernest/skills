// Seam: the helper CLI, run as a process, for the integration checkpoints and
// the final spec gate of `implement-spec-reviewed`: when a checkpoint is due, what
// a checkpoint that disproves a ticket does to the schedule, the repair of that
// ticket through its own gate, which worktrees may be cleaned up, and the summary
// a run ends with. Tests assert only on exit codes, JSON output and files.
import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { blocked, cli, git, ok, readJson, write } from "./fixtures/review-harness.mjs";
import {
  IDS,
  SCHEDULE,
  SPEC,
  call,
  callOk,
  commitTicket,
  deliver,
  feature,
  gate,
  implement,
  misreviewedGate,
  merge,
  newWorktree,
  path,
  planned,
  preflight,
  specAuditOf,
  ticket,
  withSpec,
} from "./fixtures/schedule-harness.mjs";
import { GAP } from "./fixtures/spec-harness.mjs";

test("prepare-spec --resolved-only audits the resolved tickets and tells the spec-wide reviewer which are not due", () => {
  const repo = planned(withSpec());
  deliver(repo, "01-one");
  const run = ok(repo, "prepare-spec", "--spec", SPEC, "--resolved-only");
  assert.deepEqual(run.reviews.map(({ reviewId }) => reviewId), ["AUDIT-001", "SPEC-AUDIT"]);
  assert.deepEqual(run.notDue, ["02-two", "03-three", "04-four"]);
  const wide = readJson(run.reviews[1].requestPath);
  assert.deepEqual(wide.tickets.map(({ id }) => id), ["01-one"]);
  assert.deepEqual(wide.notDue.map(({ id }) => id), ["02-two", "03-three", "04-four"]);

  // A requirement an unresolved ticket covers is covered, not a gap.
  const audited = specAuditOf(repo, {}, { args: ["--resolved-only"], covers: "02-two" });
  assert.deepEqual(ok(repo, "spec-status", "--run-dir", audited.runDir).reasons, []);
});

test("prepare-spec --resolved-only refuses a spec with no resolved ticket", () => {
  const repo = planned(withSpec());
  blocked(cli(repo, "prepare-spec", "--spec", SPEC, "--resolved-only"), "no-tickets");
});

const status = (repo) => ok(repo, "schedule-status", "--spec", SPEC);

test("a checkpoint is due after every N passed gates, and never mid-run when only the end is configured", () => {
  const every = planned(withSpec(), IDS, { checkpoints: { kind: "merges", every: 2 } });
  assert.equal(status(every).checkpoint.due, false);
  deliver(every, "03-three");
  assert.equal(status(every).checkpoint.due, false);
  assert.deepEqual(status(every).checkpoint.passedSince, ["03-three"]);
  deliver(every, "01-one");
  const now = status(every).checkpoint;
  assert.equal(now.due, true);
  assert.deepEqual(now.passedSince, ["03-three", "01-one"]);
  assert.match(now.reason, /2 tickets passed their gates since the last checkpoint/);

  const end = planned(withSpec(), IDS, { checkpoints: { kind: "end" } });
  deliver(end, "03-three");
  deliver(end, "01-one");
  assert.equal(status(end).checkpoint.due, false);
  assert.equal(status(end).checkpoint.kind, "end");
});

test("a ticket with at least the threshold of dependants makes a checkpoint due, one with fewer does not", () => {
  const repo = planned(withSpec(), IDS, { checkpoints: { kind: "dependants", threshold: 2 } });
  deliver(repo, "03-three");
  assert.equal(status(repo).checkpoint.due, false, "03 has no dependants");
  deliver(repo, "01-one");
  const now = status(repo).checkpoint;
  assert.equal(now.due, true, "02 and 04 wait for 01");
  assert.match(now.reason, /01-one has 2 dependants/);
});

test("once every ticket passed its gate no checkpoint is due, and the final spec gate is", () => {
  const repo = planned(withSpec(), IDS, { checkpoints: { kind: "merges", every: 1 } });
  deliver(repo, "03-three");
  assert.equal(status(repo).checkpoint.due, true);
  for (const id of ["01-one", "02-two", "04-four"]) deliver(repo, id);
  const done = status(repo);
  assert.equal(done.done, true);
  assert.equal(done.checkpoint.due, false, "the final spec gate takes over");
  assert.equal(done.final.state, "due");
});

const states = (repo) => Object.fromEntries(status(repo).tickets.map(({ ticket: id, state }) => [id, state]));
const checkpoint = (repo, audit, ...extra) => cli(repo, "schedule-checkpoint", "--spec", SPEC, "--audit", audit.runDir, ...extra);

/** A repository where 01 and 02 passed their gates, and a checkpoint's audit finds 01 failing. */
function disproved() {
  const repo = planned(withSpec(), IDS, { checkpoints: { kind: "merges", every: 2 } });
  deliver(repo, "01-one");
  deliver(repo, "02-two");
  assert.equal(status(repo).checkpoint.due, true);
  const audit = specAuditOf(repo, { "01-one": "FAIL" }, { args: ["--resolved-only"] });
  return { repo, audit };
}

test("a checkpoint that disproves a ticket records it and pauses what waits for it, directly or through others (T10, T17)", () => {
  const { repo, audit } = disproved();
  const recorded = ok(repo, "schedule-checkpoint", "--spec", SPEC, "--audit", audit.runDir);
  assert.deepEqual(recorded.reopen, [{ ticket: "01-one", failed: ["AC1"] }]);

  const now = status(repo);
  assert.equal(states(repo)["01-one"], "reopened");
  assert.match(now.blocked.find((b) => b.ticket === "01-one").why, /still resolved: the reopen is not applied yet/);
  assert.equal(now.checkpoint.due, false, "a checkpoint is recorded, and the repair comes first");
  // 02 passed its own gate and is not reopened on a guess. 04 waits for 02, and 01 behind it.
  assert.equal(states(repo)["02-two"], "passed");
  assert.equal(states(repo)["04-four"], "paused");
  assert.deepEqual(now.paused, [{ ticket: "04-four", pausedBy: ["01-one"] }]);
  // Unrelated work goes on.
  assert.deepEqual(now.frontier, ["03-three"]);
  assert.equal(readJson(join(repo, SCHEDULE)).checkpoints.length, 1);

  // Recording the same audit again is the same checkpoint.
  const again = ok(repo, "schedule-checkpoint", "--spec", SPEC, "--audit", audit.runDir);
  assert.equal(again.already, true);
  assert.equal(readJson(join(repo, SCHEDULE)).checkpoints.length, 1);
});

test("a repair begins only once the reopen is applied and committed, and takes the lane", () => {
  const { repo, audit } = disproved();
  ok(repo, "schedule-checkpoint", "--spec", SPEC, "--audit", audit.runDir);
  blocked(call(repo, "schedule-repair-begin", "01-one"), "not-reopened");

  ok(repo, "reopen-spec", "--run-dir", audit.runDir);
  assert.equal(states(repo)["01-one"], "reopened");
  assert.equal(status(repo).tickets.find((t) => t.ticket === "01-one").applied, true);
  blocked(call(repo, "schedule-repair-begin", "01-one"), "dirty-tree");
  commitTicket(repo, "01-one");

  const head = git(repo, "rev-parse", "HEAD");
  const begun = callOk(repo, "schedule-repair-begin", "01-one");
  assert.equal(begun.before, head);
  assert.equal(begun.seams, "Seams of 01-one.");
  assert.deepEqual(status(repo).lane, { ticket: "01-one", phase: "repair", before: head });
  assert.equal(states(repo)["01-one"], "repairing");
  // The lane is the repair's: no merge, and no second repair.
  const three = implement(repo, "03-three");
  blocked(call(repo, "schedule-merge-begin", "03-three"), "lane-busy");
  assert.equal(three.branch, "enhanced/greeting/03-three");
});

test("the repair is gated by its own review of its own diff, and only then does 04 go on (T10)", () => {
  const { repo, audit } = disproved();
  ok(repo, "schedule-checkpoint", "--spec", SPEC, "--audit", audit.runDir);
  ok(repo, "reopen-spec", "--run-dir", audit.runDir);
  commitTicket(repo, "01-one");
  const { before } = callOk(repo, "schedule-repair-begin", "01-one");

  // The repair, committed on the integration branch where the lane is held.
  write(repo, "src/repair.mjs", "export const repaired = 1;\n");
  git(repo, "add", "--", "src/repair.mjs");
  git(repo, "commit", "--quiet", "-m", "repair 01");
  const closed = gate(repo, "01-one", before);
  assert.equal(closed.status, 0, JSON.stringify(closed.json, null, 2));
  commitTicket(repo, "01-one");

  assert.equal(states(repo)["01-one"], "passed");
  assert.equal(status(repo).lane, null);
  assert.equal(states(repo)["04-four"], "ready", "04 is unpaused once the repair passed its gate");
  assert.deepEqual(status(repo).frontier, ["03-three", "04-four"]);
});

/** The state of a disproved ticket whose repair is committed and whose gate has not run. */
function repaired() {
  const { repo, audit } = disproved();
  ok(repo, "schedule-checkpoint", "--spec", SPEC, "--audit", audit.runDir);
  ok(repo, "reopen-spec", "--run-dir", audit.runDir);
  commitTicket(repo, "01-one");
  const { before } = callOk(repo, "schedule-repair-begin", "01-one");
  write(repo, "src/repair.mjs", "export const repaired = 1;\n");
  git(repo, "add", "--", "src/repair.mjs");
  git(repo, "commit", "--quiet", "-m", "repair 01");
  return { repo, before };
}

test("a repair gate that reviewed from before the repair began does not unblock anything", () => {
  const { repo, before } = repaired();
  const closed = misreviewedGate(repo, "01-one", { base: git(repo, "rev-parse", `${before}~1`) });
  assert.equal(closed.status, 0, JSON.stringify(closed.json, null, 2));
  commitTicket(repo, "01-one");
  assert.equal(states(repo)["01-one"], "unverified");
  assert.match(status(repo).blocked[0].why, /the repair's gate resolved it, but its round \d+ reviewed from/);
  assert.equal(states(repo)["04-four"], "paused");
  assert.equal(status(repo).lane, null);
});

test("a repair gate that ended BLOCKED leaves the ticket blocked and frees the lane", () => {
  const { repo, before } = repaired();
  const failed = gate(repo, "01-one", before, "FAIL");
  assert.equal(failed.status, 3);
  assert.equal(states(repo)["01-one"], "blocked");
  assert.match(status(repo).blocked[0].why, /its repair's gate ended BLOCKED/);
  assert.equal(status(repo).lane, null);
  assert.equal(states(repo)["04-four"], "paused");
});

test("a checkpoint refuses a held lane, and records nothing when it does", () => {
  const repo = planned(withSpec(), IDS, { checkpoints: { kind: "merges", every: 1 } });
  deliver(repo, "01-one");
  const audit = specAuditOf(repo, {}, { args: ["--resolved-only"] });
  const two = implement(repo, "02-two");
  merge(repo, "02-two", two.branch);
  blocked(checkpoint(repo, audit), "lane-busy");
  assert.equal(readJson(join(repo, SCHEDULE)).checkpoints.length, 0, "a refused checkpoint records nothing");
});

test("a ticket resolved before pre-flight and disproved by a checkpoint stops the run until it is pre-flighted again", () => {
  const files = withSpec(feature({ [path("01-one")]: ticket("01", { status: "resolved", box: "x" }) }));
  const repo = planned(files, ["02-two", "03-three", "04-four"], { checkpoints: { kind: "merges", every: 1 } });
  deliver(repo, "03-three");
  const audit = specAuditOf(repo, { "01-one": "FAIL" }, { args: ["--resolved-only"] });
  ok(repo, "schedule-checkpoint", "--spec", SPEC, "--audit", audit.runDir);
  ok(repo, "reopen-spec", "--run-dir", audit.runDir);
  commitTicket(repo, "01-one");

  // It has no seams in the plan, so nothing unattended can repair it: the plan is stale.
  const refused = cli(repo, "schedule-status", "--spec", SPEC);
  blocked(refused, "plan-stale");
  assert.match(refused.json.details.join("\n"), /01-one is ready-for-agent now, and was resolved at pre-flight/);

  preflight(repo, ["01-one", "02-two", "04-four"], { kind: "end" });
  git(repo, "add", "answers.json");
  git(repo, "commit", "--quiet", "-m", "pre-flight again");
  assert.equal(states(repo)["01-one"], "reopened");
  const begun = callOk(repo, "schedule-repair-begin", "01-one");
  assert.equal(begun.seams, "Seams of 01-one.");
});

const final = (repo, audit, ...extra) => cli(repo, "schedule-final", "--spec", SPEC, "--audit", audit.runDir, ...extra);

/** A repository where all four tickets passed their own gates. */
function finished() {
  const repo = planned(withSpec());
  for (const id of IDS) deliver(repo, id);
  assert.equal(status(repo).done, true);
  return repo;
}

test("the final spec gate refuses until every ticket passed its own gate", () => {
  const repo = planned(withSpec());
  deliver(repo, "01-one");
  assert.equal(status(repo).final.state, "not-due");
  assert.equal(status(repo).complete, false);
  const audit = specAuditOf(repo, {}, { args: ["--resolved-only"] });
  const refused = final(repo, audit);
  blocked(refused, "tickets-not-passed");
  assert.match(refused.json.details.join("\n"), /02-two/);
});

test("a final audit of the integrated HEAD that is clean, with the checks passing, completes the spec", () => {
  const repo = finished();
  assert.equal(status(repo).final.state, "due");
  assert.equal(status(repo).complete, false, "every ticket passing is not the spec passing");
  const audit = specAuditOf(repo);
  const done = final(repo, audit);
  assert.equal(done.status, 0, JSON.stringify(done.json, null, 2));
  assert.equal(done.json.outcome, "COMPLETE");
  assert.deepEqual(done.json.gates.map(({ command, status: result }) => [command, result]), [["true", "passed"]]);
  assert.equal(readJson(done.json.finalJson).outcome, "COMPLETE");

  const now = status(repo);
  assert.equal(now.final.state, "passed");
  assert.equal(now.complete, true);
  assert.equal(readJson(join(repo, SCHEDULE)).final.runId, audit.runId);

  // A commit of code makes the verdict about another HEAD.
  write(repo, "src/after.mjs", "export {};\n");
  git(repo, "add", "--", "src/after.mjs");
  git(repo, "commit", "--quiet", "-m", "after the gate");
  assert.equal(status(repo).complete, false);
  assert.equal(status(repo).final.state, "due");
});

test("the final audit must cover every ticket, not only those that were resolved when it was taken", () => {
  const repo = planned(withSpec());
  for (const id of ["01-one", "02-two", "03-three"]) deliver(repo, id);
  const early = specAuditOf(repo, {}, { args: ["--resolved-only"] });
  deliver(repo, "04-four");
  const refused = final(repo, early);
  blocked(refused, "audit-not-full");
  assert.deepEqual(refused.json.details, ["04-four"]);
});

test("a final audit that disproves a ticket blocks the spec, and a checkpoint reopens the ticket from it", () => {
  const repo = finished();
  const audit = specAuditOf(repo, { "02-two": "FAIL" });
  const result = final(repo, audit);
  assert.equal(result.status, 3, JSON.stringify(result.json, null, 2));
  assert.equal(result.json.outcome, "BLOCKED");
  assert.equal(result.json.reasons[0].reason, "spec-blocked");
  assert.match(result.json.reasons[0].details.join("\n"), /02-two: AC1 failed/);
  assert.equal(status(repo).final.state, "blocked");
  assert.equal(status(repo).complete, false);

  // The same audit reopens it through the checkpoint path, and its repair goes through the gate.
  ok(repo, "schedule-checkpoint", "--spec", SPEC, "--audit", audit.runDir);
  assert.equal(states(repo)["02-two"], "reopened");
  assert.equal(states(repo)["04-four"], "passed", "a ticket that passed is not reopened on a guess");
  assert.equal(status(repo).final.state, "not-due");
});

test("the final gate blocks on a blocking gap, a stale audit and a failing check, and passes advisory gaps with a warning", () => {
  const repo = finished();
  const gap = { ...GAP, tickets: ["01-one", "02-two"] };
  const blocking = final(repo, specAuditOf(repo, {}, { gaps: [gap] }));
  assert.equal(blocking.json.outcome, "BLOCKED");
  assert.equal(blocking.json.reasons[0].reason, "spec-blocked");

  const failing = final(repo, specAuditOf(repo), "--check", "false");
  assert.equal(failing.json.outcome, "BLOCKED");
  assert.equal(failing.json.reasons[0].reason, "quality-gate-failed");

  const stale = specAuditOf(repo);
  git(repo, "commit", "--quiet", "--allow-empty", "-m", "moved");
  const moved = final(repo, stale);
  assert.equal(moved.json.outcome, "BLOCKED");
  assert.equal(moved.json.reasons[0].reason, "stale-audit");

  const advisory = final(repo, specAuditOf(repo, {}, { gaps: [{ ...gap, blocking: false }] }));
  assert.equal(advisory.status, 0, JSON.stringify(advisory.json, null, 2));
  assert.equal(advisory.json.outcome, "COMPLETE_WITH_WARNINGS");
  assert.equal(status(repo).complete, true);
});

test("a dirty tree stops the final gate, and its checks run on the code that was audited", () => {
  const repo = finished();
  const audit = specAuditOf(repo);
  write(repo, "src/loose.mjs", "export {};\n");
  const result = final(repo, audit);
  assert.equal(result.json.outcome, "BLOCKED");
  assert.equal(result.json.reasons[0].reason, "dirty-tree");
  assert.equal(result.json.gates.length, 0, "no check ran on a tree that is not the audited one");
});

const cleanup = (repo) => ok(repo, "schedule-cleanup", "--spec", SPEC);

test("only a worktree of this run whose ticket passed its gate and is integrated may be removed", () => {
  const repo = planned(withSpec());
  const one = deliver(repo, "01-one").started; // merged and gated
  const three = implement(repo, "03-three"); // still being implemented
  const now = cleanup(repo);
  assert.deepEqual(now.remove.map(({ ticket: id }) => id), ["01-one"]);
  assert.deepEqual(now.remove[0].commands, [`git worktree remove ${one.worktree}`, `git branch -d ${one.branch}`]);
  assert.deepEqual(now.keep.map(({ ticket: id }) => id), ["03-three"]);
  assert.match(now.keep[0].why.join(" "), /its ticket is implementing/);

  // The listed commands are safe to run, and what they remove is then gone.
  for (const command of now.remove[0].commands) git(repo, ...command.split(" ").slice(1));
  assert.deepEqual(cleanup(repo).gone.map(({ ticket: id }) => id), ["01-one"]);
  assert.equal(git(three.worktree, "rev-parse", "--abbrev-ref", "HEAD"), three.branch, "an unfinished worktree is untouched");
});

test("blocked work, uncommitted work and unmerged commits are kept", () => {
  const repo = planned(withSpec());
  // 01 merged, its gate BLOCKED: its work is the evidence, so it stays.
  const one = implement(repo, "01-one");
  const { ended } = merge(repo, "01-one", one.branch);
  assert.equal(gate(repo, "01-one", ended.before, "FAIL").status, 3);
  // 03 passed, then its worktree was used again.
  const three = deliver(repo, "03-three").started;
  write(three.worktree, "src/loose.mjs", "export {};\n");
  const dirty = cleanup(repo);
  assert.deepEqual(dirty.remove, []);
  assert.match(dirty.keep.find((k) => k.ticket === "01-one").why.join(" "), /its ticket is blocked/);
  assert.match(dirty.keep.find((k) => k.ticket === "03-three").why.join(" "), /uncommitted work: src\/loose\.mjs/);

  git(three.worktree, "add", "--", "src/loose.mjs");
  git(three.worktree, "commit", "--quiet", "-m", "after the merge");
  assert.match(cleanup(repo).keep.find((k) => k.ticket === "03-three").why.join(" "), /holds commits that main does not/);
});

test("a ticket this run never started has nothing to clean, and cleaning changes nothing", () => {
  const files = withSpec(feature({ [path("01-one")]: ticket("01", { status: "resolved", box: "x" }) }));
  const repo = planned(files, ["02-two", "03-three", "04-four"]);
  const before = git(repo, "status", "--porcelain=v1", "--ignored");
  const now = cleanup(repo);
  assert.deepEqual([now.remove, now.keep, now.gone], [[], [], []]);
  assert.equal(git(repo, "status", "--porcelain=v1", "--ignored"), before);
});

test("the summary of a run that stopped lists gated, blocked and pending tickets, each with its next action", () => {
  const repo = planned(withSpec());
  deliver(repo, "01-one");
  callOk(repo, "schedule-block", "03-three", "--question", "Should a greeting end with a full stop?");
  const { report } = status(repo);

  assert.deepEqual(report.gated.map(({ ticket: id, outcome }) => [id, outcome]), [["01-one", "COMPLETE"]]);
  assert.equal(report.blocked.length, 1);
  assert.equal(report.blocked[0].ticket, "03-three");
  assert.match(report.blocked[0].why, /full stop/);
  assert.match(report.blocked[0].next, /developer settles/);
  assert.deepEqual(report.pending.map(({ ticket: id, state }) => [id, state]), [["02-two", "ready"], ["04-four", "pending"]]);
  assert.match(report.pending[0].next, /schedule-start/);
  assert.match(report.pending[1].next, /Wait for 02-two/);
  assert.deepEqual(report.pending[1].waitingFor, ["02-two"]);
  // Every ticket is in exactly one list.
  const listed = [...report.gated, ...report.blocked, ...report.pending].map(({ ticket: id }) => id).sort();
  assert.deepEqual(listed, IDS);
});

test("a run interrupted mid-repair resumes from its records, duplicating no checkpoint, repair or commit", () => {
  const { repo, audit } = disproved();
  ok(repo, "schedule-checkpoint", "--spec", SPEC, "--audit", audit.runDir);
  ok(repo, "reopen-spec", "--run-dir", audit.runDir);
  commitTicket(repo, "01-one");
  const { before } = callOk(repo, "schedule-repair-begin", "01-one");
  write(repo, "src/repair.mjs", "export const repaired = 1;\n");
  git(repo, "add", "--", "src/repair.mjs");
  git(repo, "commit", "--quiet", "-m", "repair 01");
  const commits = git(repo, "rev-list", "--count", "HEAD");

  // Every command now starts from the files alone, as after a crash.
  assert.equal(states(repo)["01-one"], "repairing");
  assert.equal(status(repo).lane.phase, "repair");
  assert.equal(ok(repo, "schedule-checkpoint", "--spec", SPEC, "--audit", audit.runDir).already, true);
  blocked(call(repo, "schedule-repair-begin", "01-one"), "not-reopened");
  blocked(call(repo, "schedule-start", "01-one", "--worktree", newWorktree()), "not-on-frontier");
  assert.match(status(repo).tickets.find((t) => t.ticket === "01-one").next, /Run its repair's gate from the ledger/);

  assert.equal(gate(repo, "01-one", before).status, 0);
  commitTicket(repo, "01-one");
  assert.equal(states(repo)["01-one"], "passed");
  assert.equal(git(repo, "rev-list", "--count", "HEAD"), String(Number(commits) + 1), "only the ticket's own write was committed");
  assert.equal(readJson(join(repo, SCHEDULE)).checkpoints.length, 1);
  assert.equal(status(repo).checkpoint.due, false, "one gate since the checkpoint is below the 2 that make the next one due");
});

test("a disproved ticket is repaired only after every disproved ticket behind it, even through a ticket that passed (T17)", () => {
  const repo = finished();
  const audit = specAuditOf(repo, { "01-one": "FAIL", "04-four": "FAIL" });
  const recorded = ok(repo, "schedule-checkpoint", "--spec", SPEC, "--audit", audit.runDir);
  assert.deepEqual(recorded.reopen.map(({ ticket: id }) => id), ["01-one", "04-four"]);
  ok(repo, "reopen-spec", "--run-dir", audit.runDir);
  git(repo, "add", "--", path("01-one"), path("04-four"));
  git(repo, "commit", "--quiet", "-m", "reopen");

  // 02 passed, but 01 behind it did not, so 04 waits for 01.
  const refused = call(repo, "schedule-repair-begin", "04-four");
  blocked(refused, "blocker-not-passed");
  assert.deepEqual(refused.json.details, ["01-one"]);
  assert.equal(status(repo).lane, null, "a refused repair takes no lane");
  callOk(repo, "schedule-repair-begin", "01-one");
});

test("committing the reports after the final gate keeps the spec complete, and any other commit retires it", () => {
  const repo = finished();
  const audit = specAuditOf(repo);
  assert.equal(final(repo, audit).status, 0);
  git(repo, "add", "-A", "--", ".scratch/greeting/reviews");
  git(repo, "commit", "--quiet", "-m", "reports");
  assert.equal(status(repo).complete, true);
  git(repo, "commit", "--quiet", "--allow-empty", "-m", "later");
  assert.equal(status(repo).complete, true, "an empty commit changes no code");
  write(repo, "src/other.mjs", "export {};\n");
  git(repo, "add", "--", "src/other.mjs");
  git(repo, "commit", "--quiet", "-m", "code");
  assert.equal(status(repo).complete, false);
});

test("a checkpoint refuses an audit that code has moved on from, since a ticket may have passed after it", () => {
  const repo = planned(withSpec(), IDS, { checkpoints: { kind: "merges", every: 1 } });
  deliver(repo, "01-one");
  const audit = specAuditOf(repo, {}, { args: ["--resolved-only"] });
  deliver(repo, "03-three");
  const refused = checkpoint(repo, audit);
  blocked(refused, "stale-audit");
  assert.match(refused.json.details.join(" "), /src\/03-three\.mjs/);
});

test("a check that edits the audited code stops the final gate from completing the spec", () => {
  const repo = finished();
  const audit = specAuditOf(repo);
  const result = final(repo, audit, "--check", "f=$(git ls-files 'src/*.mjs' | head -1); echo '// edited by a check' >> \"$f\"");
  assert.notEqual(result.json.outcome, "COMPLETE", JSON.stringify(result.json, null, 2));
  assert.equal(result.json.outcome, "BLOCKED");
  assert.ok(result.json.reasons.some(({ reason }) => reason === "dirty-tree"));
  assert.equal(status(repo).complete, false);
  assert.notEqual(status(repo).final.state, "passed");
});
