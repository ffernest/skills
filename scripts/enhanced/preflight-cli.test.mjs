// Seam: the helper CLI, run as a process, for the pre-flight of
// `implement-spec-reviewed`: the ticket graph check, the run plan it writes and
// the hash check that refuses a stale plan. Tests assert only on exit codes, JSON
// output and files.
import assert from "node:assert/strict";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { blocked, cli, external, fixtureRepo, git, internal, ok, read, readJson, write } from "./fixtures/review-harness.mjs";

const SPEC = ".scratch/greeting/spec.md";
const PLAN = ".scratch/greeting/reviews/spec/run-plan.json";
const ANSWERS = "answers.json";

const ticket = (number, { blockedBy = "None", status = "ready-for-agent", box = " " } = {}) =>
  `# ${number}: Ticket ${number}

**What to build:** Something.

**Blocked by:** ${blockedBy}

**Status:** ${status}

- [${box}] Criterion of ${number}
`;

const path = (name) => `.scratch/greeting/issues/${name}.md`;

/** A feature with tickets 01, 02 (blocked by 01) and 03 (independent). */
const feature = (overrides = {}) => ({
  [path("01-one")]: ticket("01"),
  [path("02-two")]: ticket("02", { blockedBy: "01" }),
  [path("03-three")]: ticket("03"),
  ...overrides,
});

const repoWith = (files = feature(), config = internal()) =>
  fixtureRepo({ config, files: { [path("01-greet")]: null, ...files } });

const preflight = (repo) => cli(repo, "preflight", "--spec", SPEC);

test("pre-flight reads the ticket graph and changes nothing", () => {
  const repo = repoWith();
  const before = git(repo, "status", "--porcelain");
  const { status, json } = preflight(repo);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.deepEqual(
    json.tickets.map(({ id, status, blockedBy }) => ({ id, status, blockedBy })),
    [
      { id: "01-one", status: "ready-for-agent", blockedBy: [] },
      { id: "02-two", status: "ready-for-agent", blockedBy: ["01-one"] },
      { id: "03-three", status: "ready-for-agent", blockedBy: [] },
    ],
  );
  assert.equal(git(repo, "status", "--porcelain"), before);
  assert.equal(existsSync(join(repo, PLAN)), false);
});

test("a dependency cycle is refused in pre-flight", () => {
  const repo = repoWith(
    feature({
      [path("01-one")]: ticket("01", { blockedBy: "02" }),
      [path("02-two")]: ticket("02", { blockedBy: "01" }),
    }),
  );
  const result = preflight(repo);
  blocked(result, "dependency-cycle");
  assert.deepEqual(result.json.details.sort(), ["01-one", "02-two"]);
});

test("a ticket that waits for itself is a cycle", () => {
  const repo = repoWith(feature({ [path("03-three")]: ticket("03", { blockedBy: "03" }) }));
  blocked(preflight(repo), "dependency-cycle");
});

test("a blocker that is no ticket of the feature is refused in pre-flight", () => {
  const repo = repoWith(feature({ [path("03-three")]: ticket("03", { blockedBy: "01, 07" }) }));
  const result = preflight(repo);
  blocked(result, "missing-dependency");
  assert.deepEqual(result.json.details, ["03-three waits for 07, which is no ticket of this feature"]);
});

// ---- the run plan ----

const SEAMS = "Test through the exported function only.";

/** The developer's answers for `feature()`: seams for every ticket. */
const answers = (overrides = {}) => ({
  schemaVersion: 1,
  tickets: [
    { ticket: "01-one", seams: SEAMS },
    { ticket: "02-two", seams: "Test through the CLI." },
    { ticket: "03-three", seams: SEAMS },
  ],
  reviewers: ["internal"],
  reviewerBudget: 30,
  checkpoints: { kind: "merges", every: 2 },
  checks: ["npm test"],
  decisions: [],
  ...overrides,
});

const planWrite = (repo, body = answers()) => {
  write(repo, ANSWERS, `${JSON.stringify(body, null, 2)}\n`);
  return cli(repo, "plan-write", "--spec", SPEC, "--answers", ANSWERS);
};

const planOk = (repo, body) => {
  const result = planWrite(repo, body);
  assert.equal(result.status, 0, JSON.stringify(result.json, null, 2));
  return result.json;
};

/** What a refusal of the answers says, after checking it is one. */
const refused = (repo, body, reason = "answers-invalid") => {
  const result = planWrite(repo, body);
  blocked(result, reason);
  assert.equal(existsSync(join(repo, PLAN)), false, "a refused plan must not be written");
  return result.json.details.join("\n");
};

test("pre-flight-only writes a schema-valid run plan and starts no implementer", () => {
  const repo = repoWith();
  const headBefore = git(repo, "rev-parse", "HEAD");
  const result = planOk(repo);
  assert.equal(result.plan, PLAN);

  const plan = readJson(join(repo, PLAN));
  assert.equal(plan.schemaVersion, 1);
  assert.equal(plan.spec.path, SPEC);
  assert.deepEqual(
    plan.tickets.map(({ id, seams }) => [id, seams]),
    [
      ["01-one", SEAMS],
      ["02-two", "Test through the CLI."],
      ["03-three", SEAMS],
    ],
  );
  assert.deepEqual(plan.reviewers, ["internal"]);
  assert.equal(plan.reviewerBudget, 30);
  assert.deepEqual(plan.checkpoints, { kind: "merges", every: 2 });
  assert.deepEqual(plan.checks, ["npm test"]);

  // No implementer ran: no commit, no run state, no ledger, only the plan and the answers file.
  assert.equal(git(repo, "rev-parse", "HEAD"), headBefore);
  assert.deepEqual(readdirSync(join(repo, ".scratch/greeting/reviews"), { recursive: true }), ["spec", "spec/run-plan.json"]);
});

test("ticket files are left byte for byte as they were", () => {
  const repo = repoWith();
  const before = Object.keys(feature()).map((file) => [file, read(repo, file)]);
  planOk(repo);
  for (const [file, text] of before) assert.equal(read(repo, file), text);
  assert.equal(git(repo, "status", "--porcelain", "--", ".scratch/greeting/issues"), "");
});

test("a ready ticket with neither seams nor a block is refused", () => {
  const repo = repoWith();
  const found = refused(repo, answers({ tickets: answers().tickets.slice(0, 2) }));
  assert.match(found, /03-three has neither confirmed seams nor a recorded block/);
});

test("a ticket cannot have both seams and a block, or neither", () => {
  const repo = repoWith();
  const both = answers().tickets.map((t) => (t.ticket === "01-one" ? { ...t, blocked: "open question" } : t));
  assert.match(refused(repo, answers({ tickets: both })), /01-one needs either seams or a block, and not both/);
});

test("an open decision recorded as blocking its ticket needs no seams for it", () => {
  const repo = repoWith();
  const tickets = answers().tickets.map((t) =>
    t.ticket === "03-three" ? { ticket: "03-three", blocked: "Which store holds the greetings?" } : t,
  );
  const decisions = [{ summary: "Greeting store", outcome: "blocking", ticket: "03-three" }];
  planOk(repo, answers({ tickets, decisions }));
  const plan = readJson(join(repo, PLAN));
  const three = plan.tickets.find(({ id }) => id === "03-three");
  assert.equal(three.blocked, "Which store holds the greetings?");
  assert.equal(three.seams, undefined);
  assert.deepEqual(plan.decisions, decisions);
});

test("a blocking decision must name a ticket the plan blocks", () => {
  const repo = repoWith();
  const decisions = [{ summary: "Greeting store", outcome: "blocking", ticket: "03-three" }];
  assert.match(refused(repo, answers({ decisions })), /decision "Greeting store" is open, so it must name a ticket that the answers record as blocked/);
});

test("a settled decision is written to the spec or an ADR, with the developer's words", () => {
  const repo = repoWith({ ...feature(), ".agents/adr/0001-store.md": "# Store\n\nUse a file.\n" });
  const statement = "Yes, use a file store, and write that into the ADR.";
  const decisions = [{ summary: "Greeting store", outcome: "settled", writtenTo: ".agents/adr/0001-store.md", statement }];
  planOk(repo, answers({ decisions }));
  assert.deepEqual(readJson(join(repo, PLAN)).decisions, decisions);
});

test("a settled decision written anywhere else, or nowhere, is refused", () => {
  const repo = repoWith();
  const settled = (extra) => answers({ decisions: [{ summary: "Greeting store", outcome: "settled", statement: "Yes.", ...extra }] });
  assert.match(refused(repo, settled({})), /needs writtenTo/);
  assert.match(refused(repo, settled({ writtenTo: "notes.md" })), /neither this spec nor an ADR/);
  assert.match(refused(repo, settled({ writtenTo: ".agents/adr/0009-missing.md" })), /does not exist/);
  assert.match(refused(repo, settled({ writtenTo: SPEC, statement: undefined })), /needs writtenTo/);
});

test("a ticket that needs the user is recorded blocked by its status", () => {
  const repo = repoWith(feature({ [path("03-three")]: ticket("03", { status: "needs-info" }) }));
  planOk(repo, answers({ tickets: answers().tickets.slice(0, 2) }));
  const three = readJson(join(repo, PLAN)).tickets.find(({ id }) => id === "03-three");
  assert.equal(three.blocked, "status is needs-info");
  const fresh = repoWith(feature({ [path("03-three")]: ticket("03", { status: "needs-info" }) }));
  assert.match(refused(fresh, answers()), /03-three is needs-info, not ready-for-agent/);
});

test("a ticket that is resolved is not planned", () => {
  const repo = repoWith(feature({ [path("01-one")]: ticket("01", { status: "resolved", box: "x" }) }));
  assert.match(refused(repo, answers()), /01-one is resolved: nothing is left to plan for it/);
  planOk(repo, answers({ tickets: answers().tickets.slice(1) }));
});

test("only a reviewer the config authorises can be authorised for the run", () => {
  const repo = repoWith(feature(), external());
  assert.match(refused(repo, answers({ reviewers: ["mock", "codex-exec"] })), /codex-exec is not in authorizedAdapters/);
  assert.match(refused(repo, answers({ reviewers: ["internal"] })), /the configured reviewer \(mock\) is not among the reviewers authorised/);
  planOk(repo, answers({ reviewers: ["mock"] }));
  assert.deepEqual(readJson(join(repo, PLAN)).configuredReviewer, { mode: "external-cli", model: "reviewer-model-1", adapter: "mock" });
});

test("checkpoint frequency carries the number its kind needs", () => {
  const repo = repoWith();
  assert.match(refused(repo, answers({ checkpoints: { kind: "merges" } })), /need "every"/);
  assert.match(refused(repo, answers({ checkpoints: { kind: "dependants", every: 2 } })), /need "threshold"/);
  planOk(repo, answers({ checkpoints: { kind: "end" } }));
});

test("answers that carry a credential are refused and nothing is written", () => {
  const repo = repoWith();
  const key = `sk-ant-${"a1b2c3d4e5".repeat(4)}`;
  const tickets = answers().tickets.map((t) => (t.ticket === "01-one" ? { ...t, seams: `Use ${key}` } : t));
  refused(repo, answers({ tickets }), "report-secret");
});

test("a dependency cycle stops plan-write before anything is written", () => {
  const repo = repoWith(feature({ [path("01-one")]: ticket("01", { blockedBy: "02" }) }));
  refused(repo, answers(), "dependency-cycle");
});

// ---- a plan that no longer matches ----

const planned = () => {
  const repo = repoWith();
  planOk(repo);
  return repo;
};
const check = (repo) => cli(repo, "plan-check", "--spec", SPEC);

test("an unchanged plan passes its hash check", () => {
  const repo = planned();
  const { status, json } = check(repo);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.equal(json.tickets.find(({ id }) => id === "01-one").seams, SEAMS);
});

test("a run with no plan is told to pre-flight", () => {
  blocked(check(repoWith()), "plan-missing");
});

test("a plan whose spec changed is refused", () => {
  const repo = planned();
  write(repo, SPEC, `${read(repo, SPEC)}\nA new requirement.\n`);
  const result = check(repo);
  blocked(result, "plan-stale");
  assert.deepEqual(result.json.details, [`the spec ${SPEC} changed since pre-flight`]);
});

test("a plan whose ticket changed is refused, and pre-flight then writes a plan that passes", () => {
  const repo = planned();
  write(repo, path("02-two"), read(repo, path("02-two")).replace("Criterion of 02", "A different criterion"));
  const result = check(repo);
  blocked(result, "plan-stale");
  assert.deepEqual(result.json.details, ["02-two changed since pre-flight"]);
  planOk(repo);
  assert.equal(check(repo).status, 0);
});

test("a ticket added or removed since pre-flight stales the plan", () => {
  const repo = planned();
  write(repo, path("04-four"), ticket("04"));
  const added = check(repo);
  blocked(added, "plan-stale");
  assert.deepEqual(added.json.details, ["04-four was added since pre-flight"]);
  rmSync(join(repo, path("04-four")));
  rmSync(join(repo, path("03-three")));
  const removed = check(repo);
  blocked(removed, "plan-stale");
  assert.deepEqual(removed.json.details, ["03-three was removed since pre-flight"]);
});

test("the run's own writes to a ticket, its status and its ticks, do not stale the plan", () => {
  const repo = planned();
  write(repo, path("01-one"), ticket("01", { status: "resolved", box: "x" }));
  assert.equal(check(repo).status, 0);
});

test("a status the developer changed since pre-flight stales the plan, whatever the ticket says", () => {
  for (const status of ["needs-info", "wontfix", "ready-for-human"]) {
    const repo = planned();
    write(repo, path("03-three"), ticket("03", { status }));
    const result = check(repo);
    blocked(result, "plan-stale");
    assert.deepEqual(result.json.details, [`03-three is ${status} now, and was ready-for-agent at pre-flight`]);
  }
});

test("a ticket that was blocked by its status at pre-flight and is ready now has no seams, so the plan is stale", () => {
  const repo = repoWith(feature({ [path("03-three")]: ticket("03", { status: "needs-info" }) }));
  planOk(repo, answers({ tickets: answers().tickets.slice(0, 2) }));
  write(repo, path("03-three"), ticket("03"));
  blocked(check(repo), "plan-stale");
});

test("a new blocker line is a change to the ticket", () => {
  const repo = planned();
  write(repo, path("03-three"), ticket("03", { blockedBy: "02" }));
  blocked(check(repo), "plan-stale");
});

test("a plan made for another reviewer is refused", () => {
  const repo = planned();
  write(repo, "docs/agents/review-config.json", `${JSON.stringify(internal({ model: "other-model" }))}\n`);
  const result = check(repo);
  blocked(result, "plan-stale");
  assert.deepEqual(result.json.details, ["the configured reviewer changed since pre-flight"]);
});

test("a plan that is not a plan this CLI wrote is refused", () => {
  const repo = planned();
  write(repo, PLAN, "{}\n");
  blocked(check(repo), "plan-invalid");
});

test("a cycle added since pre-flight is refused by the check too", () => {
  const repo = planned();
  write(repo, path("01-one"), ticket("01", { blockedBy: "02" }));
  blocked(check(repo), "dependency-cycle");
});

// ---- the same pre-flight for one ticket, as implement-reviewed runs it ----

const one = (repo, name) => cli(repo, "preflight", "--ticket", path(name));

test("a ticket whose blockers are all resolved passes the single-ticket pre-flight", () => {
  const repo = repoWith(feature({ [path("01-one")]: ticket("01", { status: "resolved", box: "x" }) }));
  const { status, json } = one(repo, "02-two");
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.deepEqual(json.blockers, [{ id: "01-one", status: "resolved" }]);
  assert.deepEqual(json.reviewer, { mode: "internal", model: "reviewer-model-1" });
});

test("a ticket with an unresolved blocker is blocked, naming it", () => {
  const repo = repoWith();
  const result = one(repo, "02-two");
  blocked(result, "blocker-not-resolved");
  assert.deepEqual(result.json.details, ["01-one is ready-for-agent"]);
});

test("a cycle behind the ticket is refused, and one beside it is not", () => {
  const cyclic = feature({
    [path("01-one")]: ticket("01", { blockedBy: "02" }),
    [path("02-two")]: ticket("02", { blockedBy: "01" }),
  });
  const repo = repoWith(cyclic);
  blocked(one(repo, "02-two"), "dependency-cycle");
  assert.equal(one(repo, "03-three").status, 0);
});

test("a blocker that is no ticket is refused for the single ticket too", () => {
  const repo = repoWith(feature({ [path("03-three")]: ticket("03", { blockedBy: "09" }) }));
  blocked(one(repo, "03-three"), "missing-dependency");
});

test("a reviewer the config does not authorise is refused before any work", () => {
  const repo = repoWith(feature(), external({ adapter: "codex-exec" }));
  const result = one(repo, "03-three");
  blocked(result, "reviewer-unauthorised");
  assert.deepEqual(result.json.details, ["codex-exec"]);
});

test("pre-flight takes a spec or a ticket, and not neither", () => {
  const repo = repoWith();
  const { status, json } = cli(repo, "preflight");
  assert.equal(status, 2);
  assert.match(json.message, /--spec or --ticket/);
});
