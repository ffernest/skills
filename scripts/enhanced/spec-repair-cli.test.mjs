// Seam: the helper CLI, run as a process against fixture repositories, for
// `review-resolve-spec --mode repair`: the order tickets are repaired in, the
// bounded gate each one goes through, and the completion gate of the whole spec
// on a re-audit of the integrated HEAD (design scenarios T10, T16 and T17).
// Reviews use internal mode: the test writes each reviewer's report, then `record`
// accepts it. A ticket's own gate is driven by the same commands a skill runs.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { blocked, cli, commit, git, ok, readJson, replyFor, report, write } from "./fixtures/review-harness.mjs";
import {
  ALL_PASS,
  FAIL,
  GAP,
  ISSUES,
  PASS,
  UNCOVERED,
  UNVERIFIED,
  audited,
  edited,
  path,
  specRepo,
} from "./fixtures/spec-harness.mjs";

const NONE = "**Blocked by:** None (can start immediately)";
const blockedBy = (text) => [NONE, `**Blocked by:** ${text}`];

/** Audits the spec, then reopens what the audit disproved: where a repair starts. */
function reopened(repo, results, options) {
  const run = audited(repo, results, options);
  ok(repo, "reopen-spec", "--run-dir", run.runDir);
  settle(repo, "reopen tickets");
  return run;
}

/** Commits the tracker's changes by themselves: a ticket's gate refuses a tree with other changes. */
function settle(repo, message) {
  git(repo, "add", "-A", "--", ISSUES);
  if (git(repo, "status", "--porcelain", "--", ISSUES) !== "") git(repo, "commit", "--quiet", "-m", message);
}

/** One ticket's own bounded gate: a clean audit round of its criteria, then the close. */
function gate(repo, id, check = "true") {
  const run = ok(repo, "prepare", "--ticket", path(id), "--isolate");
  const criteria = readJson(run.requestPath).criteria.map(({ id: criterion }) => ({ ...PASS, id: criterion }));
  writeFileSync(run.reportPath, replyFor(run, report({ selfReportedModel: null, criteria })));
  ok(repo, "record", "--run-dir", run.runDir);
  ok(repo, "gate-round", "--ticket", path(id), "--audit", run.runDir);
  const closed = cli(repo, "gate-close", "--ticket", path(id), "--check", check);
  settle(repo, `gate ${id}`);
  return closed;
}

/** The implementer's fix of a ticket, then its gate, as the repair of one ticket goes. */
function repair(repo, id, check) {
  commit(repo, `repair ${id}`, { [`src/${id}.mjs`]: `export const ${id.replace(/\W/g, "_")} = 1;\n` });
  const closed = gate(repo, id, check);
  assert.equal(closed.json.ticket.after, "resolved", JSON.stringify(closed.json, null, 2));
  return closed.json;
}

const status = (repo, run) => ok(repo, "spec-repair-status", "--run-dir", run.runDir);
const close = (repo, baseline, again, ...checks) =>
  cli(repo, "spec-close", "--run-dir", baseline.runDir, "--audit", again.runDir, ...checks.flatMap((c) => ["--check", c]));
const reasons = ({ json }) => json.reasons.map(({ reason }) => reason);

// 01 follows 04, so the numbers and the dependencies disagree on the order.
const REVERSED = () =>
  specRepo({ [path("01-greet")]: edited("01-greet", blockedBy("04 (Count greetings)")) });
const ALL_FAIL = { "01-greet": [FAIL, PASS], "02-shout": [FAIL], "03-excite": [FAIL], "04-count": [FAIL] };

test("repairs are ordered by dependency, whatever the ticket numbers say, and only the first can start", () => {
  const repo = REVERSED();
  const run = reopened(repo, ALL_FAIL);
  const before = git(repo, "status", "--porcelain");

  const json = status(repo, run);
  assert.deepEqual(json.order, ["04-count", "01-greet", "02-shout", "03-excite"]);
  assert.deepEqual(json.next, ["04-count"]);
  assert.deepEqual(json.repaired, []);
  assert.equal(json.done, false);
  const third = json.tickets.find((t) => t.ticket === "03-excite");
  assert.equal(third.state, "waiting");
  assert.deepEqual(third.waitingFor, ["04-count", "01-greet", "02-shout"]);
  assert.equal(git(repo, "status", "--porcelain"), before, "reading the plan changes nothing");
});

test("a repair can be resumed: a ticket already open for repair is still repaired, and one only the user can move is not", () => {
  const open = (id, status) => edited(id, ["**Status:** resolved", `**Status:** ${status}`], ["- [x]", "- [ ]"]);
  const repo = specRepo({
    [path("03-excite")]: open("03-excite", "ready-for-human"),
    [path("04-count")]: open("04-count", "ready-for-agent"),
  });
  const run = audited(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL], "03-excite": [FAIL], "04-count": [FAIL] });

  const json = status(repo, run);
  assert.deepEqual(json.order, ["01-greet", "04-count"]);
  assert.deepEqual(
    json.notRepaired.map(({ ticket, status: was }) => [ticket, was]),
    [["03-excite", "ready-for-human"]],
  );
  assert.deepEqual(json.tickets.map((t) => t.ticket), ["01-greet", "04-count"]);

  const clean = status(repo, audited(repo));
  assert.deepEqual(clean.order, []);
  assert.equal(clean.done, true);
});

test("a ticket put to the user as ambiguous is theirs to settle and is not repaired", () => {
  const repo = specRepo();
  const asked = { ...UNVERIFIED, ambiguity: "Is a stranger greeted by name?" };
  const run = reopened(repo, { ...ALL_PASS, "01-greet": [PASS, asked], "02-shout": [FAIL] });

  const json = status(repo, run);
  assert.deepEqual(json.order, ["02-shout"]);
  assert.deepEqual(json.awaitingUser.map(({ ticket }) => ticket), ["01-greet"]);
  assert.equal(json.awaitingUser[0].questions[0].question, "Is a stranger greeted by name?");
});

test("a repaired ticket unblocks its dependants, and a ticket whose gate ends BLOCKED pauses only its own (T17)", () => {
  const repo = specRepo();
  const run = reopened(repo, { ...ALL_PASS, "01-greet": [FAIL, PASS], "02-shout": [FAIL], "04-count": [FAIL] });
  assert.deepEqual(status(repo, run).next, ["01-greet", "04-count"]);

  repair(repo, "04-count");
  const afterFirst = status(repo, run);
  assert.deepEqual(afterFirst.repaired, ["04-count"]);
  assert.deepEqual(afterFirst.next, ["01-greet"]);

  // A mandatory check fails, so the gate of 01 ends BLOCKED and the ticket stays open.
  const stopped = gate(repo, "01-greet", "false");
  assert.equal(stopped.status, 3);
  assert.equal(stopped.json.outcome, "BLOCKED");
  const json = status(repo, run);
  assert.deepEqual(json.blocked, ["01-greet"]);
  assert.deepEqual(json.paused, [{ ticket: "02-shout", pausedBy: ["01-greet"] }]);
  assert.deepEqual(json.next, []);
  assert.equal(json.done, false);
  assert.equal(json.tickets.find((t) => t.ticket === "01-greet").gate.outcome, "BLOCKED");
});

test("a dependency cycle among the tickets to repair is refused, with the tickets in it", () => {
  const repo = specRepo({
    [path("01-greet")]: edited("01-greet", blockedBy("02 (Shout a greeting)")),
  });
  const run = audited(repo, { ...ALL_PASS, "01-greet": [FAIL, PASS], "02-shout": [FAIL] });
  const refused = cli(repo, "spec-repair-status", "--run-dir", run.runDir);
  blocked(refused, "dependency-cycle");
  assert.deepEqual(refused.json.details, ["01-greet", "02-shout"]);
});

test("every repaired ticket and every dependant of one is verified on the integrated HEAD, and the spec completes (T10, T17)", () => {
  const repo = specRepo();
  const baseline = reopened(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  const gateResult = repair(repo, "01-greet");
  assert.equal(gateResult.outcome, "COMPLETE");

  const again = audited(repo, ALL_PASS, { args: [] });
  const issues = git(repo, "show", "HEAD:" + path("01-greet"));
  const result = close(repo, baseline, again, "true");

  assert.equal(result.status, 0, JSON.stringify(result.json, null, 2));
  const { json } = result;
  assert.equal(json.outcome, "COMPLETE");
  assert.deepEqual(json.reasons, []);
  assert.deepEqual(json.repaired.map(({ ticket, gate: g }) => [ticket, g.outcome]), [["01-greet", "COMPLETE"]]);
  assert.deepEqual(
    json.verified.map(({ ticket, status: s, via }) => [ticket, s, via]),
    [
      ["01-greet", "verified", ["repaired"]],
      ["02-shout", "verified", ["dependant of 01-greet"]],
      ["03-excite", "verified", ["dependant of 01-greet"]],
    ],
  );
  assert.deepEqual(json.gates, [{ command: "true", status: "passed", exitCode: 0 }]);
  assert.equal(json.finalHead, git(repo, "rev-parse", "HEAD"));
  assert.equal(json.audit.targetSha, git(repo, "rev-parse", "HEAD"));
  assert.equal(json.baseline.targetSha, baseline.targetSha);
  assert.equal(git(repo, "show", "HEAD:" + path("01-greet")), issues, "closing the spec changes no ticket");
  assert.equal(git(repo, "status", "--porcelain", "--", ".", ":!.scratch/greeting/reviews"), "");

  const written = readJson(json.closeJson);
  assert.equal(written.outcome, "COMPLETE");
  assert.match(readFileSync(json.closeMarkdown, "utf8"), /# Spec repair: COMPLETE/);
});

test("a ticket the repair broke stays unverified, so the spec is BLOCKED (T10)", () => {
  const repo = specRepo();
  const baseline = reopened(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  repair(repo, "01-greet");

  // Fixing 01 broke 02, which depends on it.
  const again = audited(repo, { ...ALL_PASS, "02-shout": [FAIL] });
  const result = close(repo, baseline, again, "true");

  assert.equal(result.status, 3, JSON.stringify(result.json, null, 2));
  assert.equal(result.json.outcome, "BLOCKED");
  assert.deepEqual(reasons(result), ["not-verified", "spec-blocked"]);
  assert.deepEqual(result.json.gates, [], "no mandatory check runs for work that is not done");
  const two = result.json.verified.find((v) => v.ticket === "02-shout");
  assert.deepEqual([two.status, two.via], ["failing", ["dependant of 01-greet"]]);
  assert.match(result.json.reasons[1].details.join("\n"), /02-shout: AC1 failed/);
});

test("a ticket a gap named is verified after the repair even when it does not depend on the repaired one (T10)", () => {
  const repo = specRepo();
  const named = { ...GAP, tickets: ["01-greet", "04-count"] };
  const baseline = reopened(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] }, { gaps: [named] });
  repair(repo, "01-greet");

  const result = close(repo, baseline, audited(repo, ALL_PASS), "true");
  assert.equal(result.status, 0, JSON.stringify(result.json, null, 2));
  assert.deepEqual(result.json.verified.find((v) => v.ticket === "04-count").via, ["named by GAP-001"]);

  const broken = close(repo, baseline, audited(repo, { ...ALL_PASS, "04-count": [FAIL] }), "true");
  assert.equal(broken.status, 3);
  assert.deepEqual(reasons(broken), ["not-verified", "spec-blocked"]);
});

test("all tickets passing while a mandatory gap remains leaves the spec BLOCKED, and the repaired tickets stay resolved (T16)", () => {
  const repo = specRepo();
  const baseline = reopened(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  repair(repo, "01-greet");

  const again = audited(repo, ALL_PASS, { gaps: [UNCOVERED] });
  const result = close(repo, baseline, again, "true");
  assert.equal(result.status, 3, JSON.stringify(result.json, null, 2));
  assert.deepEqual(reasons(result), ["spec-blocked"]);
  assert.match(result.json.reasons[0].details.join("\n"), /GAP-002/);
  assert.equal(git(repo, "show", "HEAD:" + path("01-greet")).includes("**Status:** resolved"), true);
  assert.deepEqual(result.json.gates, []);
});

test("a gap that does not block is advisory: COMPLETE_WITH_WARNINGS, and it is named", () => {
  const repo = specRepo();
  const baseline = reopened(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  repair(repo, "01-greet");

  const advisory = { ...GAP, severity: "minor", blocking: false, evidence: "shout(<b>greet()</b>) throws." };
  const result = close(repo, baseline, audited(repo, ALL_PASS, { gaps: [advisory] }), "true");
  assert.equal(result.status, 0, JSON.stringify(result.json, null, 2));
  assert.equal(result.json.outcome, "COMPLETE_WITH_WARNINGS");
  assert.deepEqual(result.json.advisory.map(({ id }) => id), ["GAP-001"]);
  const markdown = readFileSync(result.json.closeMarkdown, "utf8");
  assert.ok(markdown.includes("shout(&lt;b>greet()"), "reviewer text cannot open a tag in the rendered report");
  assert.ok(!markdown.includes("<b>"));
});

test("a ticket that never went through its gate is not repaired, however well the re-audit goes", () => {
  const repo = specRepo();
  const baseline = reopened(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  commit(repo, "fix greet", { "src/greet.mjs": "export const greet = () => 'fixed';\n" });

  const result = close(repo, baseline, audited(repo, ALL_PASS), "true");
  assert.equal(result.status, 3, JSON.stringify(result.json, null, 2));
  assert.deepEqual(reasons(result), ["ticket-not-repaired"]);
  assert.match(result.json.reasons[0].details.join("\n"), /01-greet: its gate has not closed/);
  assert.deepEqual(result.json.gates, []);
});

test("a ticket whose gate ended BLOCKED is not repaired, and the spec says which outcome", () => {
  const repo = specRepo();
  const baseline = reopened(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  commit(repo, "fix greet", { "src/greet.mjs": "export const greet = () => 'fixed';\n" });
  assert.equal(gate(repo, "01-greet", "false").json.outcome, "BLOCKED");

  const result = close(repo, baseline, audited(repo, ALL_PASS), "true");
  assert.equal(result.status, 3);
  assert.deepEqual(reasons(result), ["ticket-not-repaired"]);
  assert.match(result.json.reasons[0].details.join("\n"), /01-greet: its gate ended BLOCKED/);
});

test("a ticket gate that FAILED makes the spec FAILED", () => {
  const repo = specRepo();
  const baseline = reopened(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  commit(repo, "fix greet", { "src/greet.mjs": "export const greet = () => 'fixed';\n" });
  assert.equal(gate(repo, "01-greet", "kill -9 $$").json.outcome, "FAILED");

  const result = close(repo, baseline, audited(repo, ALL_PASS), "true");
  assert.equal(result.status, 1, JSON.stringify(result.json, null, 2));
  assert.equal(result.json.outcome, "FAILED");
  assert.deepEqual(reasons(result), ["ticket-not-repaired"]);
});

test("a re-audit that HEAD or the requirements have moved past is refused", () => {
  const repo = specRepo();
  const baseline = reopened(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  repair(repo, "01-greet");
  const again = audited(repo, ALL_PASS);

  commit(repo, "later work", { "src/later.mjs": "export const later = 1;\n" });
  const moved = close(repo, baseline, again, "true");
  assert.equal(moved.status, 3);
  assert.ok(reasons(moved).includes("stale-audit"), JSON.stringify(moved.json, null, 2));
  assert.deepEqual(moved.json.gates, []);

  const next = audited(repo, ALL_PASS);
  write(repo, path("04-count"), edited("04-count", ["every greeting is counted", "every greeting is counted twice"]));
  const edit = close(repo, baseline, next, "true");
  assert.ok(reasons(edit).includes("stale-audit"));
});

test("a re-audit that does not follow the baseline is refused, and so is the baseline as its own re-audit", () => {
  const repo = specRepo();
  const first = audited(repo, ALL_PASS);
  commit(repo, "later work", { "src/later.mjs": "export const later = 1;\n" });
  const second = audited(repo, ALL_PASS);

  blocked(close(repo, second, second, "true"), "same-run");
  const backwards = close(repo, second, first, "true");
  assert.equal(backwards.status, 3);
  assert.ok(reasons(backwards).includes("not-a-descendant"), JSON.stringify(backwards.json, null, 2));
});

test("uncommitted changes besides the reports block the spec's close", () => {
  const repo = specRepo();
  const baseline = reopened(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  repair(repo, "01-greet");
  const again = audited(repo, ALL_PASS);
  write(repo, "src/stray.mjs", "export const stray = 1;\n");

  const result = close(repo, baseline, again, "true");
  assert.equal(result.status, 3);
  assert.ok(reasons(result).includes("dirty-tree"));
  assert.deepEqual(result.json.reasons.find((r) => r.reason === "dirty-tree").details, ["src/stray.mjs"]);
});

test("the mandatory checks run on the integrated HEAD, are required, and are read from their real exit codes", () => {
  const repo = specRepo();
  const baseline = reopened(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  repair(repo, "01-greet");
  const again = audited(repo, ALL_PASS);

  const none = close(repo, baseline, again);
  assert.equal(none.status, 3);
  assert.deepEqual(reasons(none), ["no-quality-gates"]);

  const failing = close(repo, baseline, again, "true", "exit 7");
  assert.equal(failing.status, 3);
  assert.deepEqual(reasons(failing), ["quality-gate-failed"]);
  assert.deepEqual(failing.json.reasons[0].details, ["exit 7 (exit 7)"]);
  assert.equal(failing.json.outcome, "BLOCKED");

  const unrunnable = close(repo, baseline, again, "kill -9 $$");
  assert.equal(unrunnable.status, 1);
  assert.equal(unrunnable.json.outcome, "FAILED");
  assert.deepEqual(reasons(unrunnable), ["quality-gate-unrunnable"]);
});

test("the repair commands refuse a run that is not a spec audit", () => {
  const repo = specRepo();
  const single = ok(repo, "prepare", "--ticket", path("01-greet"));
  blocked(cli(repo, "spec-repair-status", "--run-dir", single.runDir), "wrong-operation");
  const spec = audited(repo, ALL_PASS);
  blocked(cli(repo, "spec-close", "--run-dir", spec.runDir, "--audit", single.runDir, "--check", "true"), "wrong-operation");
});

test("reopening tickets in a spec gives each reopened ticket a new round budget, and no other", () => {
  const budget = JSON.stringify({ version: 1, reviewer: { mode: "internal", model: "reviewer-model-1" }, roundBudget: 1 });
  const repo = specRepo({ "docs/agents/review-config.json": `${budget}\n` });
  gate(repo, "01-greet");
  gate(repo, "02-shout");
  const left = (id) => ok(repo, "gate-status", "--ticket", path(id)).roundsLeft;
  assert.deepEqual([left("01-greet"), left("02-shout")], [0, 0]);

  const run = audited(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  ok(repo, "reopen-spec", "--run-dir", run.runDir);
  assert.equal(left("01-greet"), 1, "the reopened ticket");
  assert.equal(left("02-shout"), 0, "a ticket that was only reassessed keeps its rounds");
});

test("a check that edits the re-audited code stops the spec's close from completing", () => {
  const repo = specRepo();
  const baseline = reopened(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  repair(repo, "01-greet");
  const again = audited(repo, ALL_PASS);

  const result = close(repo, baseline, again, "f=$(git ls-files 'src/*.mjs' | head -1); echo '// edited by a check' >> \"$f\"");
  assert.equal(result.status, 3, JSON.stringify(result.json, null, 2));
  assert.equal(result.json.outcome, "BLOCKED");
  assert.ok(reasons(result).includes("dirty-tree"));
});
