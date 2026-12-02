// Seam: the helper CLI, run as a process, for the bounded review rounds and the
// completion gate (design scenarios T06 to T08). Tests assert only on exit
// codes, JSON output and files. Reviewers are internal, so each test plays the
// reviewer by writing the report a subagent would.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  TICKET,
  audit,
  blocked,
  changeReport,
  changeReview,
  cli,
  commit,
  fixtureRepo,
  git,
  ok,
  read,
  readJson,
  replyFor,
  report,
  write,
} from "./fixtures/review-harness.mjs";

const OPEN_TICKET = `# 01: Greet by name

**Status:** ready-for-agent

- [ ] greet("Ada") returns "Hello, Ada"
`;

const config = (extra = {}) => ({
  version: 1,
  reviewer: { mode: "internal", model: "reviewer-model-1" },
  ...extra,
});

const repoWith = (extra, ticket = OPEN_TICKET) =>
  fixtureRepo({ config: config(extra), files: { [TICKET]: ticket } });

const CRITERION = report().criteria[0];

const finding = (id, overrides = {}) => ({
  id,
  criterionId: "AC1",
  severity: "major",
  blocking: true,
  location: "src/greet.mjs:1",
  citation: "AC1",
  evidence: "greet ignores a missing name.",
  remedy: "Default the name.",
  disposition: "OPEN",
  ...overrides,
});

/** An audit report in which AC1 fails, with the finding that says why. */
const failing = (overrides = {}) =>
  report({
    criteria: [
      {
        ...CRITERION,
        result: "FAIL",
        tests: [{ command: "node --test", outcome: "failed", detail: "greets nobody" }],
      },
    ],
    findings: [finding("AUD-001")],
    ...overrides,
  });

/** What a reviewer says of each finding it was asked about again. */
const verdicts = (request, verdict, evidence = "checked the code at HEAD") =>
  request.previousFindings.map(({ key }) => ({ key, verdict, evidence }));

const gate = (repo, command, ...args) => cli(repo, command, "--ticket", TICKET, ...args);
const gateOk = (repo, command, ...args) => ok(repo, command, "--ticket", TICKET, ...args);
const round = (repo, runs, ...extra) =>
  gateOk(repo, "gate-round", "--audit", runs.audit.runDir, ...(runs.change ? ["--change", runs.change.runDir] : []), ...extra);
const close = (repo, ...checks) =>
  gate(repo, "gate-close", ...checks.flatMap((command) => ["--check", command]));

const status = (repo) => gateOk(repo, "gate-status");
const stateOf = (repo, key) => status(repo).findings.find((f) => f.key === key)?.state;
const accept = (repo, key) => gateOk(repo, "gate-disposition", "--finding", key, "--as", "accepted");
const fixed = (repo, key, sha) =>
  gateOk(repo, "gate-disposition", "--finding", key, "--as", "fixed", "--commit", sha);

/** The user's approval, in their words. */
const approve = (repo, kind, ...args) =>
  cli(repo, "gate-approve", "--ticket", TICKET, "--kind", kind, "--statement", "Yes, I approve.", ...args);

const gateRefusal = (result, reason) => blocked(result, reason);

test("a clean first review completes early, resolves the ticket and ticks the verified criteria (T06)", () => {
  const repo = repoWith();
  round(repo, { audit: audit(repo) });

  const { status: code, json } = close(repo, "true");
  assert.equal(code, 0, JSON.stringify(json, null, 2));
  assert.equal(json.outcome, "COMPLETE");
  assert.equal(json.rounds, 1);
  assert.deepEqual(json.unresolved, []);
  assert.deepEqual(json.gates, [{ command: "true", status: "passed", exitCode: 0 }]);
  assert.equal(json.finalHead, git(repo, "rev-parse", "HEAD"));
  assert.deepEqual(json.ticket, { path: TICKET, before: "ready-for-agent", after: "resolved", ticked: ["AC1"] });
  assert.equal(
    read(repo, TICKET),
    OPEN_TICKET.replace("ready-for-agent", "resolved").replace("- [ ]", "- [x]"),
  );

  const summary = readJson(json.summaryJson);
  assert.equal(summary.outcome, "COMPLETE");
  assert.equal(summary.finalHead, json.finalHead);
  assert.equal(summary.ticketState.after, "resolved");
  assert.match(readFileSync(json.summaryMarkdown, "utf8"), /# Review gate: COMPLETE/);
});

test("three rounds with a blocker left end BLOCKED, the ticket open and the work kept (T07)", () => {
  const repo = repoWith();
  const ticketBefore = read(repo, TICKET);
  const base = git(repo, "rev-parse", "HEAD");
  round(repo, { audit: audit(repo, () => failing()) });

  const commits = [];
  for (const [index, key] of ["1.AUD-001", "1.AUD-001"].entries()) {
    accept(repo, key);
    commits.push(commit(repo, `attempt ${index + 1}`));
    fixed(repo, key, commits.at(-1));
    // The reviewer finds it still wrong, so it goes back to the implementer.
    const next = audit(repo, (request) =>
      failing({ findings: [], verifications: verdicts(request, "NOT_FIXED", "still ignores a missing name") }),
    );
    const { roundsLeft } = round(repo, { audit: next, change: changeReview(repo, base) });
    assert.equal(roundsLeft, 1 - index);
    assert.equal(stateOf(repo, key), "OPEN");
  }
  assert.equal(status(repo).rounds, 3);

  // A fourth round is not allowed.
  const fourth = audit(repo, (request) => failing({ findings: [], verifications: verdicts(request, "NOT_FIXED") }));
  const reviewed = changeReview(repo, base);
  gateRefusal(
    gate(repo, "gate-round", "--audit", fourth.runDir, "--change", reviewed.runDir),
    "round-budget-exhausted",
  );

  const result = close(repo, "true");
  assert.equal(result.status, 3, JSON.stringify(result.json, null, 2));
  assert.equal(result.json.ok, false);
  assert.equal(result.json.outcome, "BLOCKED");
  assert.deepEqual(result.json.reasons.map((r) => r.reason).sort(), ["blocking-findings", "criteria-failed"]);
  assert.match(result.json.reasons.find((r) => r.reason === "blocking-findings").message, /no review round is left/);
  assert.deepEqual(result.json.unresolved, ["1.AUD-001"]);
  assert.equal(result.json.gates.length, 0, "checks do not run for work that is not done");

  assert.equal(read(repo, TICKET), ticketBefore, "the ticket stays open and untouched");
  assert.equal(git(repo, "rev-parse", "HEAD"), commits[1], "the fixes stay committed");
  assert.equal(readJson(result.json.summaryJson).outcome, "BLOCKED");
});

test("an approved non-blocking exception ends COMPLETE_WITH_WARNINGS with its evidence and follow-up (T08)", () => {
  const repo = repoWith();
  const minor = finding("AUD-001", { criterionId: null, blocking: false, severity: "minor", location: "src/greet.mjs" });
  round(repo, { audit: audit(repo, () => report({ findings: [minor] })) });

  // Standing and unapproved, it keeps the ticket from completing.
  const early = close(repo, "true");
  assert.equal(early.status, 3);
  assert.deepEqual(early.json.reasons.map((r) => r.reason), ["unapproved-exceptions"]);

  gateOk(repo, "gate-disposition", "--finding", "1.AUD-001", "--as", "deferred", "--follow-up", "Add a stranger greeting");
  assert.equal(stateOf(repo, "1.AUD-001"), "DEFERRED");
  const approval = approve(repo, "deferral", "--finding", "1.AUD-001", "--follow-up", ".scratch/greeting/issues/02-stranger.md");
  assert.equal(approval.status, 0, JSON.stringify(approval.json));
  assert.equal(stateOf(repo, "1.AUD-001"), "TRACKED");

  const { status: code, json } = close(repo, "true");
  assert.equal(code, 0, JSON.stringify(json, null, 2));
  assert.equal(json.outcome, "COMPLETE_WITH_WARNINGS");
  assert.deepEqual(json.approvedExceptions, ["1.AUD-001"]);
  const summary = readJson(json.summaryJson);
  assert.equal(summary.approvedExceptions[0].followUp, ".scratch/greeting/issues/02-stranger.md");
  assert.equal(summary.approvals[0].statement, "Yes, I approve.");
  assert.match(read(repo, TICKET), /\*\*Status:\*\* resolved/);
  assert.match(read(repo, TICKET), /- \[x\]/);
});

test("a disputed non-blocking finding is waived only on the user's recorded approval", () => {
  const repo = repoWith();
  const minor = finding("AUD-001", { criterionId: null, blocking: false, severity: "minor" });
  round(repo, { audit: audit(repo, () => report({ findings: [minor] })) });

  gateRefusal(approve(repo, "waiver", "--finding", "1.AUD-001"), "illegal-transition");
  gateOk(repo, "gate-disposition", "--finding", "1.AUD-001", "--as", "disputed", "--evidence", "src/greet.mjs:1 handles it");
  assert.equal(stateOf(repo, "1.AUD-001"), "DISPUTED");
  // A disputed finding is still standing: no one has approved anything.
  assert.equal(close(repo, "true").status, 3);

  approve(repo, "waiver", "--finding", "1.AUD-001");
  assert.equal(stateOf(repo, "1.AUD-001"), "WAIVED");
  assert.equal(close(repo, "true").json.outcome, "COMPLETE_WITH_WARNINGS");
});

test("the lifecycle admits only its legal moves", () => {
  const repo = repoWith();
  round(repo, { audit: audit(repo, () => failing()) });
  const key = "1.AUD-001";

  // Evidence, a follow-up or a question is required for the answers that need one.
  for (const how of ["escalated", "disputed", "deferred"]) {
    assert.equal(gate(repo, "gate-disposition", "--finding", key, "--as", how).status, 2, how);
  }
  assert.equal(gate(repo, "gate-disposition", "--finding", key, "--as", "nonsense").status, 2);
  assert.equal(stateOf(repo, key), "OPEN");

  // Fixed before accepted, and with a commit that is not a fix of this review.
  gateRefusal(gate(repo, "gate-disposition", "--finding", key, "--as", "fixed", "--commit", "HEAD"), "illegal-transition");
  accept(repo, key);
  gateRefusal(gate(repo, "gate-disposition", "--finding", key, "--as", "fixed", "--commit", "HEAD"), "fix-not-after-review");
  gateRefusal(gate(repo, "gate-disposition", "--finding", key, "--as", "disputed", "--evidence", "x"), "illegal-transition");
  gateRefusal(gate(repo, "gate-disposition", "--finding", "9.AUD-009", "--as", "accepted"), "unknown-finding");

  // A blocking finding is neither waived nor deferred, whatever the user says.
  const other = repoWith();
  round(other, { audit: audit(other, () => failing()) });
  gateOk(other, "gate-disposition", "--finding", key, "--as", "disputed", "--evidence", "the code is right");
  gateRefusal(approve(other, "waiver", "--finding", key), "blocking-not-waivable");
  assert.equal(stateOf(other, key), "DISPUTED");
});

test("an approval needs the user's words, and a credential is kept out of them", () => {
  const repo = repoWith();
  round(repo, { audit: audit(repo, () => failing()) });
  const bare = cli(repo, "gate-approve", "--ticket", TICKET, "--kind", "extension", "--rounds", "1");
  assert.equal(bare.status, 2);
  const empty = cli(repo, "gate-approve", "--ticket", TICKET, "--kind", "extension", "--rounds", "1", "--statement", "  ");
  assert.equal(empty.status, 2);
  const leaked = cli(
    repo,
    "gate-approve", "--ticket", TICKET, "--kind", "extension", "--rounds", "1",
    "--statement", `use sk-ant-${"a1".repeat(20)}`,
  );
  assert.equal(leaked.status, 3);
  assert.equal(status(repo).approvals.length, 0);
  assert.doesNotMatch(readFileSync(join(repo, ".scratch/greeting/reviews/01-greet/gate.json"), "utf8"), /sk-ant/);
});

test("a finding becomes VERIFIED only by the reviewer, and then the ticket completes", () => {
  const repo = repoWith();
  const base = git(repo, "rev-parse", "HEAD");
  round(repo, { audit: audit(repo, () => failing()) });
  const key = "1.AUD-001";
  const owed = () => status(repo).findings.find((f) => f.key === key).awaiting;
  assert.equal(owed(), "disposition");

  // A reviewer cannot verify a fix no one has recorded.
  const premature = ok(repo, "prepare", "--ticket", TICKET);
  writeFileSync(
    premature.reportPath,
    replyFor(premature, report({ verifications: verdicts(readJson(premature.requestPath), "VERIFIED") })),
  );
  const refused = cli(repo, "record", "--run-dir", premature.runDir);
  assert.equal(refused.status, 3);
  assert.equal(refused.json.reason, "report-rules");
  assert.match(refused.json.details[0], /not recorded as fixed/);

  accept(repo, key);
  assert.equal(owed(), "fix");
  const fix = commit(repo, "fix the greeting");
  fixed(repo, key, fix);
  assert.equal(stateOf(repo, key), "FIXED_PENDING_VERIFICATION");
  assert.equal(owed(), null);
  // Fixed is not verified: a close now would be an unverified final fix.
  const unreviewed = close(repo, "true");
  assert.equal(unreviewed.json.outcome, "BLOCKED");
  assert.ok(unreviewed.json.reasons.some((r) => r.reason === "head-moved"));

  const second = audit(repo, (request) => {
    assert.deepEqual(request.previousFindings.map((p) => [p.key, p.state, p.fixCommit]), [[key, "FIXED_PENDING_VERIFICATION", fix]]);
    return report({ verifications: verdicts(request, "VERIFIED") });
  });
  // The new commits are a remediation diff: an audit alone does not review them.
  gateRefusal(gate(repo, "gate-round", "--audit", second.runDir), "change-review-missing");
  const taken = round(repo, { audit: second, change: changeReview(repo, base) });
  assert.deepEqual(taken.verified, [key]);
  assert.equal(stateOf(repo, key), "VERIFIED");

  const done = close(repo, "true");
  assert.equal(done.json.outcome, "COMPLETE", JSON.stringify(done.json, null, 2));
  assert.equal(done.json.rounds, 2);
});

test("a reviewer's verdict has to agree with its own criterion results", () => {
  const repo = repoWith();
  round(repo, { audit: audit(repo, () => failing()) });
  accept(repo, "1.AUD-001");
  fixed(repo, "1.AUD-001", commit(repo, "fix"));

  // NOT_FIXED while the criterion passes, and VERIFIED while it fails.
  for (const [result, verdict] of [["PASS", "NOT_FIXED"], ["FAIL", "VERIFIED"]]) {
    const run = ok(repo, "prepare", "--ticket", TICKET);
    const request = readJson(run.requestPath);
    const reply = result === "PASS" ? report() : failing({ findings: [finding("AUD-001")] });
    writeFileSync(run.reportPath, replyFor(run, { ...reply, verifications: verdicts(request, verdict) }));
    const { status: code, json } = cli(repo, "record", "--run-dir", run.runDir);
    assert.equal(code, 3, JSON.stringify(json));
    assert.equal(json.reason, "report-rules");
  }
});

test("a reviewer may retract a disputed finding with evidence", () => {
  const repo = repoWith();
  const minor = finding("AUD-001", { criterionId: null, blocking: false, severity: "minor" });
  round(repo, { audit: audit(repo, () => report({ findings: [minor] })) });
  gateOk(repo, "gate-disposition", "--finding", "1.AUD-001", "--as", "disputed", "--evidence", "src/greet.mjs:1 is correct");

  const next = audit(repo, (request) => report({ verifications: verdicts(request, "RETRACTED", "the code does handle it") }));
  assert.deepEqual(round(repo, { audit: next }).retracted, ["1.AUD-001"]);
  assert.equal(stateOf(repo, "1.AUD-001"), "RETRACTED");
  assert.equal(close(repo, "true").json.outcome, "COMPLETE");
});

test("only the user extends the round budget, and the extension is recorded", () => {
  const repo = repoWith({ roundBudget: 1 });
  round(repo, { audit: audit(repo, () => failing()) });
  assert.equal(status(repo).roundsLeft, 0);

  const second = audit(repo, (request) => failing({ findings: [], verifications: verdicts(request, "NOT_FIXED") }));
  gateRefusal(gate(repo, "gate-round", "--audit", second.runDir), "round-budget-exhausted");

  const granted = cli(repo, "gate-approve", "--ticket", TICKET, "--kind", "extension", "--rounds", "1", "--statement", "One more round, please.");
  assert.equal(granted.status, 0, JSON.stringify(granted.json));
  assert.equal(granted.json.roundsLeft, 1);
  assert.equal(round(repo, { audit: second }).round, 2);
  assert.deepEqual(status(repo).approvals.map((a) => [a.kind, a.rounds, a.statement]), [["extension", 1, "One more round, please."]]);
  // Three more is the most a single approval gives.
  const excessive = cli(repo, "gate-approve", "--ticket", TICKET, "--kind", "extension", "--rounds", "9", "--statement", "Lots.");
  assert.equal(excessive.status, 2);
  assert.equal(status(repo).roundsLeft, 0);
});

test("change review findings are verified by the change review of the same axis", () => {
  const repo = repoWith();
  const base = git(repo, "rev-parse", "HEAD");
  commit(repo, "repair");
  const prepareChange = () => {
    const run = ok(repo, "prepare-change", "--ticket", TICKET, "--base", base, "--cumulative");
    return { ...run, requests: Object.fromEntries(run.reviews.map((r) => [r.axis, readJson(r.requestPath)])) };
  };
  const recordChange = (run, replies) => {
    for (const review of run.reviews) {
      writeFileSync(review.requestPath.replace("request", "report"), replyFor({ ...run, ...review, reviewId: review.reviewId }, replies[review.axis]));
      ok(repo, "record", "--run-dir", run.runDir, "--review", review.reviewId);
    }
  };
  const std = (id) => ({
    id, kind: "standard-violation", severity: "major", blocking: true,
    location: { path: "src/greet.mjs", line: 1 }, citation: "CLAUDE.md", evidence: "it breaks the rule", remedy: "follow it",
    disposition: "OPEN",
  });

  const first = prepareChange();
  recordChange(first, { standards: changeReport("standards", { findings: [std("STD-001")] }), spec: changeReport("spec") });
  round(repo, { audit: audit(repo), change: first });
  assert.equal(stateOf(repo, "1.STD-001"), "OPEN");

  accept(repo, "1.STD-001");
  fixed(repo, "1.STD-001", commit(repo, "follow the rule"));

  // The audit alone cannot rule on a change review finding.
  const auditOnly = audit(repo);
  gateRefusal(gate(repo, "gate-round", "--audit", auditOnly.runDir), "change-review-missing");

  const second = prepareChange();
  assert.deepEqual(second.requests.spec.previousFindings, []);
  assert.deepEqual(second.requests.standards.previousFindings.map((p) => p.key), ["1.STD-001"]);
  recordChange(second, {
    standards: changeReport("standards", { verifications: verdicts(second.requests.standards, "VERIFIED") }),
    spec: changeReport("spec"),
  });
  round(repo, { audit: auditOnly, change: second });
  assert.equal(stateOf(repo, "1.STD-001"), "VERIFIED");
  assert.equal(close(repo, "true").json.outcome, "COMPLETE");
});

test("moved code, uncommitted changes or changed requirements void the gate", () => {
  const repo = repoWith();
  round(repo, { audit: audit(repo) });
  const ticket = read(repo, TICKET);

  commit(repo, "unreviewed change");
  const moved = close(repo, "true");
  assert.equal(moved.status, 3);
  assert.ok(moved.json.reasons.some((r) => r.reason === "head-moved"));
  assert.equal(read(repo, TICKET), ticket);
  git(repo, "reset", "--quiet", "--hard", "HEAD~1");

  write(repo, "src/extra.mjs", "export const extra = 1;\n");
  const dirty = close(repo, "true");
  assert.ok(dirty.json.reasons.some((r) => r.reason === "dirty-tree"), JSON.stringify(dirty.json));
  assert.deepEqual(dirty.json.reasons.find((r) => r.reason === "dirty-tree").details, ["src/extra.mjs"]);
  git(repo, "clean", "--quiet", "-f");

  write(repo, TICKET, OPEN_TICKET.replace("returns", "should return"));
  const stale = close(repo, "true");
  assert.ok(stale.json.reasons.some((r) => r.reason === "stale-audit"));
  assert.match(read(repo, TICKET), /ready-for-agent/);
});

test("an ambiguity, an unverified criterion or a failing check keeps the ticket open", () => {
  const unclear = repoWith();
  round(unclear, {
    audit: audit(unclear, () =>
      report({ criteria: [{ ...CRITERION, result: "UNVERIFIED", limitations: ["unclear"], ambiguity: "Which name?" }] }),
    ),
  });
  const a = close(unclear, "true");
  assert.deepEqual(a.json.reasons.map((r) => r.reason).sort(), ["ambiguity", "verification-blocked"]);

  const failingCheck = repoWith();
  round(failingCheck, { audit: audit(failingCheck) });
  const before = read(failingCheck, TICKET);
  const b = close(failingCheck, "true", "exit 7");
  assert.equal(b.status, 3);
  assert.deepEqual(b.json.gates.map((g) => [g.command, g.status, g.exitCode]), [["true", "passed", 0], ["exit 7", "failed", 7]]);
  assert.equal(b.json.reasons[0].reason, "quality-gate-failed");
  assert.equal(read(failingCheck, TICKET), before);

  const unnamed = repoWith();
  round(unnamed, { audit: audit(unnamed) });
  assert.equal(close(unnamed).json.reasons[0].reason, "no-quality-gates");
});

test("the mandatory checks come from the config as well as the command line", () => {
  const repo = repoWith({ qualityGates: ["true"] });
  round(repo, { audit: audit(repo) });
  const { json } = close(repo);
  assert.equal(json.outcome, "COMPLETE");
  assert.deepEqual(json.gates.map((g) => g.command), ["true"]);
});

test("a ledger edited by hand is not trusted", () => {
  const repo = repoWith();
  round(repo, { audit: audit(repo, () => failing()) });
  const path = join(repo, ".scratch/greeting/reviews/01-greet/gate.json");
  const ledger = JSON.parse(readFileSync(path, "utf8"));
  ledger.findings[0].state = "VERIFIED";
  writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`);

  gateRefusal(gate(repo, "gate-status"), "ledger-untrusted");
  gateRefusal(close(repo, "true"), "ledger-untrusted");
  assert.match(read(repo, TICKET), /ready-for-agent/);
});

test("a round is counted once, and only at the HEAD it reviewed", () => {
  const repo = repoWith();
  const run = audit(repo);
  round(repo, { audit: run });
  gateRefusal(gate(repo, "gate-round", "--audit", run.runDir), "round-already-ingested");

  const other = audit(repo);
  commit(repo, "moved on");
  gateRefusal(gate(repo, "gate-round", "--audit", other.runDir), "head-moved");
  assert.equal(status(repo).rounds, 1);
  assert.equal(existsSync(join(repo, ".scratch/greeting/reviews/01-greet/gate.json")), true);
});

test("a ticket closed as not planned is never resolved", () => {
  const repo = repoWith({}, OPEN_TICKET.replace("ready-for-agent", "wontfix"));
  round(repo, { audit: audit(repo) });
  const { status: code, json } = close(repo, "true");
  assert.equal(code, 3);
  assert.deepEqual(json.reasons.map((r) => r.reason), ["ticket-wontfix"]);
  assert.match(read(repo, TICKET), /wontfix/);
});

test("a deleted ledger does not reset the rounds", () => {
  const repo = repoWith({ roundBudget: 1 });
  round(repo, { audit: audit(repo, () => failing()) });
  rmSync(join(repo, ".scratch/greeting/reviews/01-greet/gate.json"));

  gateRefusal(gate(repo, "gate-status"), "ledger-untrusted");
  // No new round can even be prepared against a ledger that went missing.
  gateRefusal(cli(repo, "prepare", "--ticket", TICKET), "ledger-untrusted");
});

test("a fix that a review already judged cannot be offered again", () => {
  const repo = repoWith();
  const base = git(repo, "rev-parse", "HEAD");
  round(repo, { audit: audit(repo, () => failing()) });
  accept(repo, "1.AUD-001");
  const fix = commit(repo, "first try");
  fixed(repo, "1.AUD-001", fix);
  const next = audit(repo, (request) => failing({ findings: [], verifications: verdicts(request, "NOT_FIXED") }));
  round(repo, { audit: next, change: changeReview(repo, base) });

  accept(repo, "1.AUD-001");
  gateRefusal(gate(repo, "gate-disposition", "--finding", "1.AUD-001", "--as", "fixed", "--commit", fix), "fix-not-after-review");
});

const RESOLVED_TICKET = OPEN_TICKET.replace("ready-for-agent", "resolved").replace("- [ ]", "- [x]");

test("reopening a resolved ticket starts a new round budget, and approved extra rounds do not carry over", () => {
  const repo = repoWith({ roundBudget: 1 }, RESOLVED_TICKET);
  round(repo, { audit: audit(repo) });
  assert.equal(
    cli(repo, "gate-approve", "--ticket", TICKET, "--kind", "extension", "--rounds", "2", "--statement", "Two more, please.").status,
    0,
  );
  const spent = status(repo);
  assert.deepEqual([spent.rounds, spent.roundsAllowed, spent.roundsLeft], [1, 3, 2]);

  const failed = audit(repo, () => failing());
  const reopened = ok(repo, "reopen", "--run-dir", failed.runDir);
  assert.deepEqual(reopened.status, { before: "resolved", after: "ready-for-agent" });

  const fresh = status(repo);
  assert.deepEqual(
    [fresh.rounds, fresh.roundsTotal, fresh.roundsAllowed, fresh.roundsLeft],
    [0, 1, 1, 1],
    "a whole new budget, without the earlier extension",
  );
  assert.equal(fresh.approvals.length, 1, "the approval stays on record");
  // The new budget is spendable, and exactly one round of it. The tracker's change is committed first.
  const base = git(repo, "rev-parse", "HEAD");
  git(repo, "add", "--", TICKET);
  git(repo, "commit", "--quiet", "-m", "reopen");
  round(repo, { audit: audit(repo, () => failing()), change: changeReview(repo, base) });
  assert.deepEqual([status(repo).rounds, status(repo).roundsLeft], [1, 0]);
  const next = audit(repo, (request) => failing({ findings: [], verifications: verdicts(request, "NOT_FIXED") }));
  const exhausted = cli(repo, "gate-round", "--ticket", TICKET, "--audit", next.runDir);
  blocked(exhausted, "round-budget-exhausted");
});

test("a reopen that changes no status keeps the rounds already spent", () => {
  const repo = repoWith({ roundBudget: 1 }, RESOLVED_TICKET);
  round(repo, { audit: audit(repo) });
  const clean = ok(repo, "reopen", "--run-dir", audit(repo).runDir);
  assert.equal(clean.changed, false);
  assert.deepEqual([status(repo).rounds, status(repo).roundsLeft], [1, 0]);

  const open = repoWith({ roundBudget: 1 });
  round(open, { audit: audit(open, () => failing()) });
  const later = audit(open, (request) => failing({ findings: [], verifications: verdicts(request, "NOT_FIXED") }));
  const again = ok(open, "reopen", "--run-dir", later.runDir);
  assert.deepEqual(again.status, { before: "ready-for-agent", after: "ready-for-agent" });
  assert.deepEqual([status(open).rounds, status(open).roundsLeft], [1, 0], "an open ticket is no reopen");
});

test("a check that edits the reviewed code cannot complete the ticket: the verdict would be about code nobody reviewed", () => {
  const repo = repoWith();
  round(repo, { audit: audit(repo) });

  const { status: code, json } = close(repo, "echo '// edited by a check' >> src/greet.mjs");
  assert.notEqual(code, 0, JSON.stringify(json, null, 2));
  assert.equal(json.outcome, "BLOCKED");
  assert.ok(json.reasons.some(({ reason, details }) => reason === "dirty-tree" && details.includes("src/greet.mjs")));
  assert.equal(json.ticket.after, json.ticket.before);
  assert.equal(read(repo, TICKET), OPEN_TICKET);
});

test("a check that commits moves HEAD off what was reviewed, so the ticket stays open", () => {
  const repo = repoWith();
  round(repo, { audit: audit(repo) });

  const { json } = close(
    repo,
    "echo '// committed by a check' >> src/greet.mjs && git add -A && git -c user.name=x -c user.email=x@x commit -q -m sneaky",
  );
  assert.equal(json.outcome, "BLOCKED");
  assert.ok(json.reasons.some(({ reason }) => reason === "head-moved"));
  assert.equal(read(repo, TICKET), OPEN_TICKET);
});

test("the first round after a reopen is an audit alone, and later commits in that budget still need a change review", () => {
  const repo = repoWith({}, RESOLVED_TICKET);
  round(repo, { audit: audit(repo) });
  ok(repo, "reopen", "--run-dir", audit(repo, () => failing()).runDir);
  git(repo, "add", "--", TICKET);
  git(repo, "commit", "--quiet", "-m", "reopen");

  // The tracker commit moved HEAD since the old budget's last round, but nothing changed in the code:
  // the prescribed first audit of the repair has no change diff to review.
  const first = cli(repo, "gate-round", "--ticket", TICKET, "--audit", audit(repo, () => failing()).runDir);
  assert.equal(first.status, 0, JSON.stringify(first.json, null, 2));

  // Inside the new budget a remediation commit still needs its change review.
  const key = status(repo).findings.find((f) => f.state === "OPEN").key;
  const base = git(repo, "rev-parse", "HEAD");
  accept(repo, key);
  const fix = commit(repo, "attempt");
  fixed(repo, key, fix);
  const next = audit(repo, (request) => failing({ findings: [], verifications: verdicts(request, "NOT_FIXED") }));
  blocked(cli(repo, "gate-round", "--ticket", TICKET, "--audit", next.runDir), "change-review-missing");
  assert.ok(base);
});

test("a ticket closed as not planned while the checks run is not resolved over, and its criterion is not ticked", () => {
  const repo = repoWith();
  round(repo, { audit: audit(repo) });

  const { json } = close(
    repo,
    `node -e "const fs = require('fs'); const p = process.argv[1]; fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('ready-for-agent', 'wontfix'))" ${TICKET}`,
  );
  assert.equal(json.outcome, "BLOCKED", JSON.stringify(json, null, 2));
  assert.ok(json.reasons.some(({ reason }) => reason === "ticket-wontfix"));
  assert.equal(read(repo, TICKET), OPEN_TICKET.replace("ready-for-agent", "wontfix"));
});
