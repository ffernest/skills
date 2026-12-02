// Seam: the helper CLI, run as a process against fixture repositories, for the
// spec-wide commands: auditing every ticket of a spec on one pinned HEAD, plus a
// spec-wide audit, then reading the result, reopening what it disproved and
// creating a remediation ticket only with the user's approval. Reviews use
// internal mode: the test writes each reviewer's report, then `record` accepts it.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  blocked,
  cli,
  fixtureRepo,
  git,
  internal,
  ok,
  read,
  readJson,
  replyFor,
  report,
  write,
} from "./fixtures/review-harness.mjs";

const SPEC = ".scratch/greeting/spec.md";
const SPEC_TEXT = `# Spec: Greeting

Status: ready-for-agent

## Requirements

Greeting people by name is the heart of the product.
Shouting a greeting turns it into capital letters.
Every greeting can be counted for the monthly report.
`;

const ISSUES = ".scratch/greeting/issues";
const path = (id) => `${ISSUES}/${id}.md`;

const ticket = (number, title, { blockedBy = "None (can start immediately)", status = "resolved", criteria }) =>
  `# ${number}: ${title}

**What to build:** ${title} works end to end.

**Blocked by:** ${blockedBy}

**Status:** ${status}

${criteria.map((text) => `- [${status === "resolved" ? "x" : " "}] ${text}`).join("\n")}
`;

const TICKETS = {
  "01-greet": ticket("01", "Greet by name", {
    criteria: ['greet("Ada") returns "Hello, Ada"', 'greet with no name returns "Hello, stranger"'],
  }),
  "02-shout": ticket("02", "Shout a greeting", {
    blockedBy: "01 (Greet by name)",
    criteria: ['shout("Ada") returns "HELLO, ADA"'],
  }),
  "03-excite": ticket("03", "Excite a greeting", {
    blockedBy: "02 (Shout a greeting)",
    criteria: ["excite adds an exclamation mark"],
  }),
  "04-count": ticket("04", "Count greetings", {
    criteria: ["every greeting is counted"],
  }),
};

function specRepo(overrides = {}) {
  return fixtureRepo({
    config: internal(),
    message: "squashed history",
    files: {
      [SPEC]: SPEC_TEXT,
      ...Object.fromEntries(Object.entries(TICKETS).map(([id, text]) => [path(id), text])),
      ...overrides,
    },
  });
}

const PASS = {
  result: "PASS",
  codeLocations: [{ path: "src/greet.mjs", line: 1 }],
  tests: [],
  evidence: "greet builds the greeting from its argument.",
  limitations: [],
  supersededBy: null,
  ambiguity: null,
};
const FAIL = { ...PASS, result: "FAIL", evidence: "greet() returns Hello, undefined." };
const UNVERIFIED = {
  ...PASS,
  result: "UNVERIFIED",
  codeLocations: [],
  tests: [{ command: "node --test", outcome: "not-run", detail: "node is not installed" }],
  evidence: "The test suite could not start.",
  limitations: ["node is not installed"],
};

const ALL_PASS = {
  "01-greet": [PASS, PASS],
  "02-shout": [PASS],
  "03-excite": [PASS],
  "04-count": [PASS],
};

const REQUIREMENT = "Shouting a greeting turns it into capital letters.";

/** The spec-wide reviewer's report, covering what the spec asks and holding `gaps`. */
const specReport = (gaps = []) => ({
  schemaVersion: 1,
  runId: "$RUN_ID",
  reviewId: "$REVIEW_ID",
  operation: "spec-audit",
  axis: "spec-wide",
  targetSha: "$TARGET_SHA",
  selfReportedModel: null,
  coverage: [
    {
      requirement: "Greeting people by name is the heart of the product.",
      tickets: ["01-greet"],
      status: "COVERED",
    },
    { requirement: REQUIREMENT, tickets: ["02-shout"], status: "COVERED" },
  ],
  gaps,
  checks: [{ command: "node --test", outcome: "passed", detail: "greet and shout agree" }],
  limitations: [],
  errors: [],
});

const GAP = {
  id: "GAP-001",
  kind: "end-to-end",
  requirement: REQUIREMENT,
  tickets: ["01-greet", "02-shout"],
  severity: "major",
  blocking: true,
  locations: [{ path: "src/greet.mjs", line: 1 }],
  evidence: "shout(greet()) throws, so no greeting can be shouted end to end.",
  remedy: "Make shout accept what greet returns.",
  proposedTicket: null,
};

const UNCOVERED = {
  id: "GAP-002",
  kind: "uncovered-requirement",
  requirement: "Every greeting can be counted for the monthly report.",
  tickets: [],
  severity: "major",
  blocking: true,
  locations: [{ path: "src/greet.mjs", line: 1 }],
  evidence: "Nothing reports how many greetings were made.",
  remedy: "Count each greeting and report the total monthly.",
  proposedTicket: {
    title: "Report the monthly greeting count",
    whatToBuild: "The monthly report states how many greetings were made.",
    blockedBy: ["01-greet"],
    criteria: ["the monthly report lists the greeting count", "a month with no greetings reports zero"],
  },
};

/** One ticket's report: its criteria come out as `results`, each FAIL with the finding it needs. */
function ticketReport(run, review, results, extraFindings = []) {
  const criteria = results.map((result, index) => ({ id: `AC${index + 1}`, ...result }));
  const findings = [
    ...criteria
      .filter((c) => c.result === "FAIL")
      .map((c) => ({
        id: "AUD-001",
        criterionId: c.id,
        severity: "major",
        blocking: true,
        location: "src/greet.mjs:1",
        citation: c.id,
        evidence: "greet() returns Hello, undefined.",
        remedy: "Default the name to stranger.",
        disposition: "OPEN",
      })),
    ...extraFindings,
  ];
  return report({ selfReportedModel: null, criteria, findings });
}

/**
 * Prepares a spec run and records every review. `results` gives each ticket's
 * criteria, `gaps` the spec-wide reviewer's gaps, `extra` findings by ticket.
 */
function audited(repo, results = ALL_PASS, { gaps = [], extra = {}, args = [] } = {}) {
  const run = ok(repo, "prepare-spec", "--spec", SPEC, ...args);
  for (const review of run.reviews) {
    const ids = { runId: run.runId, reviewId: review.reviewId, targetSha: run.targetSha };
    const body =
      review.reviewId === "SPEC-AUDIT"
        ? specReport(gaps)
        : ticketReport(run, review, results[review.ticket], extra[review.ticket]);
    writeFileSync(review.reportPath, replyFor(ids, body));
    ok(repo, "record", "--run-dir", run.runDir, "--review", review.reviewId);
  }
  return run;
}

const bytes = (repo, id) => readFileSync(join(repo, path(id)));
const unchanged = (repo, id) => assert.deepEqual(bytes(repo, id), Buffer.from(TICKETS[id]), id);
const ticketFiles = (repo) => readdirSync(join(repo, ISSUES)).sort();

/** `TICKETS[id]` with each `[from, to]` replaced, every `from` occurring exactly once. */
function edited(id, ...replacements) {
  return replacements.reduce((text, [from, to]) => {
    assert.equal(text.split(from).length, 2, `${id} has not exactly one ${from}`);
    return text.replace(from, () => to);
  }, TICKETS[id]);
}

test("prepare-spec pins one HEAD for an audit of every ticket plus a spec-wide audit", () => {
  const repo = specRepo();
  const head = git(repo, "rev-parse", "HEAD");
  const run = ok(repo, "prepare-spec", "--spec", SPEC);

  assert.equal(run.targetSha, head);
  assert.deepEqual(
    run.reviews.map(({ reviewId, ticket }) => [reviewId, ticket]),
    [
      ["AUDIT-001", "01-greet"],
      ["AUDIT-002", "02-shout"],
      ["AUDIT-003", "03-excite"],
      ["AUDIT-004", "04-count"],
      ["SPEC-AUDIT", undefined],
    ],
  );
  const requests = run.reviews.map((review) => readJson(review.requestPath));
  assert.deepEqual(new Set(requests.map((r) => r.targetSha)), new Set([head]));
  assert.deepEqual(
    requests.slice(0, 4).map((r) => [r.operation, r.ticket.path, r.criteria.length]),
    [
      ["acceptance-audit", path("01-greet"), 2],
      ["acceptance-audit", path("02-shout"), 1],
      ["acceptance-audit", path("03-excite"), 1],
      ["acceptance-audit", path("04-count"), 1],
    ],
  );
  const wide = requests[4];
  assert.equal(wide.operation, "spec-audit");
  assert.equal(wide.spec.path, SPEC);
  assert.deepEqual(
    wide.tickets.map((t) => t.path),
    ["01-greet", "02-shout", "03-excite", "04-count"].map(path),
  );
  assert.equal(new Set(run.reviews.map((r) => r.snapshotPath)).size, 5, "a snapshot each");
});

test("prepare-spec leaves out a wontfix ticket and says so", () => {
  const repo = specRepo({ [path("04-count")]: edited("04-count", ["**Status:** resolved", "**Status:** wontfix"]) });
  const run = ok(repo, "prepare-spec", "--spec", SPEC);
  assert.deepEqual(
    run.reviews.map((r) => r.reviewId),
    ["AUDIT-001", "AUDIT-002", "AUDIT-003", "SPEC-AUDIT"],
  );
  assert.deepEqual(run.skipped, ["04-count"]);
});

test("prepare-spec refuses a dirty tree, and --isolate audits the committed HEAD", () => {
  const repo = specRepo();
  write(repo, "src/greet.mjs", "export const greet = () => 'draft';\n");
  const refused = cli(repo, "prepare-spec", "--spec", SPEC);
  blocked(refused, "dirty-tree");
  assert.deepEqual(refused.json.details, ["src/greet.mjs"]);

  const run = ok(repo, "prepare-spec", "--spec", SPEC, "--isolate");
  assert.deepEqual(run.excludedChanges, ["src/greet.mjs"]);
  assert.equal(read(repo, "src/greet.mjs"), "export const greet = () => 'draft';\n");
});

test("prepare-spec refuses a spec with no ticket, and a ticket with no criteria", () => {
  const empty = fixtureRepo({ config: internal(), files: { [SPEC]: SPEC_TEXT, ".scratch/greeting/issues/01-greet.md": null } });
  blocked(cli(empty, "prepare-spec", "--spec", SPEC), "no-tickets");

  const bare = specRepo({ [path("02-shout")]: "# 02: Shout\n\n**Status:** resolved\n" });
  const refused = cli(bare, "prepare-spec", "--spec", SPEC);
  blocked(refused, "no-criteria");
  assert.match(refused.json.message, /02-shout/);
});

test("audit mode changes no ticket and no code, and reports the audit (T10)", () => {
  const repo = specRepo();
  const head = git(repo, "rev-parse", "HEAD");
  const run = audited(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  const before = git(repo, "status", "--porcelain", "--", ".", ":!.scratch/greeting/reviews");
  assert.equal(before, "");

  const status = ok(repo, "spec-status", "--run-dir", run.runDir);
  assert.equal(status.changed, false);
  assert.equal(status.targetSha, head);
  assert.deepEqual(status.reopen, ["01-greet"]);
  assert.equal(status.specBlocked, true);
  for (const id of Object.keys(TICKETS)) unchanged(repo, id);
  assert.equal(git(repo, "rev-parse", "HEAD"), head);
  assert.equal(git(repo, "status", "--porcelain", "--", ".", ":!.scratch/greeting/reviews"), "");
});

test("ticket A broken by later ticket B is reopened, and B is not unless its own criteria fail (T10)", () => {
  const repo = specRepo();
  const run = audited(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
  const json = ok(repo, "reopen-spec", "--run-dir", run.runDir);

  assert.deepEqual(json.reopened, ["01-greet"]);
  assert.equal(json.changed, true);
  const a = json.tickets.find((t) => t.ticket === "01-greet");
  assert.deepEqual(a.status, { before: "resolved", after: "ready-for-agent" });
  assert.deepEqual(a.unticked, ["AC2"]);
  assert.equal(
    bytes(repo, "01-greet").toString(),
    edited(
      "01-greet",
      ["**Status:** resolved", "**Status:** ready-for-agent"],
      ['- [x] greet with no name returns "Hello, stranger"', '- [ ] greet with no name returns "Hello, stranger"'],
    ),
  );
  for (const id of ["02-shout", "03-excite", "04-count"]) unchanged(repo, id);
});

test("a ticket whose own criteria fail is reopened too", () => {
  const repo = specRepo();
  const run = audited(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL], "02-shout": [FAIL] });
  const json = ok(repo, "reopen-spec", "--run-dir", run.runDir);
  assert.deepEqual(json.reopened, ["01-greet", "02-shout"]);
  assert.match(bytes(repo, "02-shout").toString(), /\*\*Status:\*\* ready-for-agent/);
  assert.match(bytes(repo, "02-shout").toString(), /- \[ \] shout/);
  unchanged(repo, "03-excite");
  unchanged(repo, "04-count");
});

test("a reopened dependency has its transitive dependants reassessed, and unaffected work is preserved (T17)", () => {
  const repo = specRepo();
  // 01 fails. 02 and 03 depend on it, 03 through 02. 03 fails on its own account.
  const run = audited(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL], "03-excite": [FAIL] });
  const json = ok(repo, "reopen-spec", "--run-dir", run.runDir);

  assert.deepEqual(json.reopened, ["01-greet", "03-excite"]);
  assert.deepEqual(json.reassessed, [
    { ticket: "02-shout", blockedVia: ["01-greet"], outcome: "preserved" },
    { ticket: "03-excite", blockedVia: ["01-greet"], outcome: "reopened" },
  ]);
  unchanged(repo, "02-shout");
  unchanged(repo, "04-count");
});

test("nothing is reassessed when nothing is reopened", () => {
  const repo = specRepo();
  const run = audited(repo);
  const json = ok(repo, "reopen-spec", "--run-dir", run.runDir);
  assert.deepEqual(json.reopened, []);
  assert.deepEqual(json.reassessed, []);
  assert.equal(json.changed, false);
  assert.equal(json.specBlocked, false);
  assert.deepEqual(json.reasons, []);
  for (const id of Object.keys(TICKETS)) unchanged(repo, id);
});

test("an UNVERIFIED criterion keeps a resolved ticket resolved while the spec stays blocked", () => {
  const repo = specRepo();
  const run = audited(repo, { ...ALL_PASS, "04-count": [UNVERIFIED] });
  const json = ok(repo, "reopen-spec", "--run-dir", run.runDir);
  assert.deepEqual(json.reopened, []);
  assert.equal(json.specBlocked, true);
  assert.deepEqual(json.reasons, ["04-count: AC1 could not be verified"]);
  unchanged(repo, "04-count");
});

test("all tickets passing while integration fails blocks the spec, with no ticket reopened (T16)", () => {
  const repo = specRepo();
  const run = audited(repo, ALL_PASS, { gaps: [GAP] });
  const json = ok(repo, "reopen-spec", "--run-dir", run.runDir);
  assert.deepEqual(json.reopened, []);
  assert.equal(json.specBlocked, true);
  assert.deepEqual(json.reasons, ["GAP-001: shout(greet()) throws, so no greeting can be shouted end to end."]);
  assert.deepEqual(json.gaps.map((g) => [g.id, g.kind, g.blocking]), [["GAP-001", "end-to-end", true]]);
  for (const id of Object.keys(TICKETS)) unchanged(repo, id);
});

test("a requirement no ticket covers proposes a ticket that exists only once the user approves it (T16)", () => {
  const repo = specRepo();
  const run = audited(repo, ALL_PASS, { gaps: [UNCOVERED] });
  const json = ok(repo, "reopen-spec", "--run-dir", run.runDir);

  assert.equal(json.specBlocked, true);
  assert.equal(json.proposedTickets.length, 1);
  const [proposal] = json.proposedTickets;
  assert.equal(proposal.gap, "GAP-002");
  assert.equal(proposal.path, path("05-report-the-monthly-greeting-count"));
  assert.equal(
    proposal.markdown,
    `# 05: Report the monthly greeting count

**What to build:** The monthly report states how many greetings were made.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] the monthly report lists the greeting count
- [ ] a month with no greetings reports zero
`,
  );
  assert.deepEqual(ticketFiles(repo), Object.keys(TICKETS).map((id) => `${id}.md`));

  // Without the user's words nothing is created.
  const refused = cli(repo, "create-ticket", "--run-dir", run.runDir, "--gap", "GAP-002");
  assert.equal(refused.status, 2);
  assert.deepEqual(ticketFiles(repo), Object.keys(TICKETS).map((id) => `${id}.md`));

  const created = ok(
    repo,
    "create-ticket",
    "--run-dir",
    run.runDir,
    "--gap",
    "GAP-002",
    "--statement",
    "yes, add that ticket",
  );
  assert.equal(created.ticket, proposal.path);
  assert.equal(read(repo, proposal.path), proposal.markdown);
  assert.ok(ticketFiles(repo).includes("05-report-the-monthly-greeting-count.md"));

  // One approval makes one ticket.
  blocked(
    cli(repo, "create-ticket", "--run-dir", run.runDir, "--gap", "GAP-002", "--statement", "again"),
    "ticket-exists",
  );
});

const SECOND = {
  ...UNCOVERED,
  id: "GAP-003",
  requirement: "Shouting a greeting turns it into capital letters.",
  proposedTicket: {
    title: "Shout in the monthly report",
    whatToBuild: "The monthly report shouts its heading.",
    blockedBy: [],
    criteria: ["the report heading is in capital letters"],
  },
};

test("a proposed ticket is created at the path and number the user was shown, whatever the order of approval", () => {
  const repo = specRepo();
  const run = audited(repo, ALL_PASS, { gaps: [UNCOVERED, SECOND] });
  const shown = ok(repo, "spec-status", "--run-dir", run.runDir).proposedTickets;
  assert.deepEqual(
    shown.map((p) => [p.gap, p.path]),
    [
      ["GAP-002", path("05-report-the-monthly-greeting-count")],
      ["GAP-003", path("06-shout-in-the-monthly-report")],
    ],
  );

  const create = (gap) => ok(repo, "create-ticket", "--run-dir", run.runDir, "--gap", gap, "--statement", "yes");
  // The second proposal first: the first one's number is still free.
  const second = create("GAP-003");
  assert.equal(second.ticket, shown[1].path);
  assert.equal(read(repo, second.ticket), shown[1].markdown);
  const first = create("GAP-002");
  assert.equal(first.ticket, shown[0].path);
  assert.equal(read(repo, first.ticket), shown[0].markdown);

  // What was shown stays the same once some of it exists.
  assert.deepEqual(ok(repo, "spec-status", "--run-dir", run.runDir).proposedTickets.map((p) => p.path), shown.map((p) => p.path));
});

test("create-ticket refuses a number another ticket has taken since", () => {
  const repo = specRepo();
  const run = audited(repo, ALL_PASS, { gaps: [UNCOVERED] });
  write(repo, path("05-something-else"), ticket("05", "Something else", { status: "ready-for-agent", criteria: ["it works"] }));
  const refused = cli(repo, "create-ticket", "--run-dir", run.runDir, "--gap", "GAP-002", "--statement", "yes");
  blocked(refused, "number-taken");
  assert.deepEqual(ticketFiles(repo), [...Object.keys(TICKETS).map((id) => `${id}.md`), "05-something-else.md"]);
});

test("a ticket that is already open and fails is not reopened, and reassesses no dependant", () => {
  const open = ticket("02", "Shout a greeting", {
    blockedBy: "01 (Greet by name)",
    status: "ready-for-agent",
    criteria: ['shout("Ada") returns "HELLO, ADA"'],
  });
  // 01 is open and fails, so 02 and 03 depend on a ticket nothing reopened.
  const first = ticket("01", "Greet by name", {
    status: "ready-for-agent",
    criteria: ['greet("Ada") returns "Hello, Ada"', 'greet with no name returns "Hello, stranger"'],
  });
  const repo = specRepo({ [path("01-greet")]: first, [path("02-shout")]: open });
  const run = audited(repo, { ...ALL_PASS, "01-greet": [FAIL, PASS] });
  const json = ok(repo, "reopen-spec", "--run-dir", run.runDir);

  assert.deepEqual(json.reopened, []);
  assert.deepEqual(json.reassessed, []);
  assert.equal(json.changed, false);
  // It is still a defect: the spec stays blocked, and the ticket says what failed.
  assert.equal(json.specBlocked, true);
  assert.deepEqual(json.reasons, ["01-greet: AC1 failed"]);
  assert.deepEqual(json.tickets.find((t) => t.ticket === "01-greet").failed, ["AC1"]);
  assert.equal(read(repo, path("01-greet")), first);
  assert.equal(read(repo, path("02-shout")), open);
});

test("a resolved ticket with an ambiguity goes to needs-info, which is not a reopen", () => {
  const repo = specRepo();
  const ambiguous = { ...UNVERIFIED, ambiguity: "Does greet trim the name?" };
  const run = audited(repo, { ...ALL_PASS, "04-count": [ambiguous] });
  const json = ok(repo, "reopen-spec", "--run-dir", run.runDir);
  assert.deepEqual(json.tickets.find((t) => t.ticket === "04-count").status, { before: "resolved", after: "needs-info" });
  assert.deepEqual(json.reopened, []);
});

test("create-ticket refuses a gap with no proposal, and one the audit never reported", () => {
  const repo = specRepo();
  const run = audited(repo, ALL_PASS, { gaps: [GAP] });
  const args = ["create-ticket", "--run-dir", run.runDir, "--statement", "yes"];
  blocked(cli(repo, ...args, "--gap", "GAP-001"), "no-proposal");
  blocked(cli(repo, ...args, "--gap", "GAP-009"), "unknown-gap");
});

test("create-ticket refuses once HEAD or the spec moved since the audit", () => {
  const repo = specRepo();
  const run = audited(repo, ALL_PASS, { gaps: [UNCOVERED] });
  write(repo, SPEC, `${SPEC_TEXT}\nEvery greeting is logged.\n`);
  const refused = cli(repo, "create-ticket", "--run-dir", run.runDir, "--gap", "GAP-002", "--statement", "yes");
  blocked(refused, "stale-audit");
  assert.deepEqual(ticketFiles(repo), Object.keys(TICKETS).map((id) => `${id}.md`));
});

test("reopen-spec changes nothing once HEAD, a ticket or the spec moved since the audit", () => {
  for (const move of [
    (repo) => write(repo, "src/other.mjs", "export {};\n") || git(repo, "add", "-A") || git(repo, "commit", "-qm", "later"),
    (repo) => write(repo, path("04-count"), `${TICKETS["04-count"]}\nA note.\n`),
    (repo) => write(repo, SPEC, `${SPEC_TEXT}\nMore.\n`),
  ]) {
    const repo = specRepo();
    const run = audited(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] });
    move(repo);
    const refused = cli(repo, "reopen-spec", "--run-dir", run.runDir);
    blocked(refused, "stale-audit");
    unchanged(repo, "01-greet");
  }
});

test("reopen-spec refuses a run before every review of it is recorded", () => {
  const repo = specRepo();
  const run = ok(repo, "prepare-spec", "--spec", SPEC);
  blocked(cli(repo, "reopen-spec", "--run-dir", run.runDir), "report-missing");
  blocked(cli(repo, "spec-status", "--run-dir", run.runDir), "report-missing");
  unchanged(repo, "01-greet");
});

test("the existing single-ticket reopen refuses a spec run", () => {
  const repo = specRepo();
  const run = audited(repo);
  blocked(cli(repo, "reopen", "--run-dir", run.runDir), "wrong-operation");
});

test("findings that share a location are consolidated, keeping every source", () => {
  const repo = specRepo();
  const finding = (id, evidence) => ({
    id,
    criterionId: null,
    severity: "minor",
    blocking: false,
    location: "src/greet.mjs:1",
    citation: "greeting contract",
    evidence,
    remedy: "Document the default.",
    disposition: "OPEN",
  });
  const run = audited(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] }, {
    extra: {
      "01-greet": [finding("AUD-002", "The default is undocumented.")],
      "02-shout": [finding("AUD-001", "shout relies on an undocumented default.")],
    },
    gaps: [GAP],
  });
  const json = ok(repo, "spec-status", "--run-dir", run.runDir);

  const here = json.findings.find((f) => f.location === "src/greet.mjs:1");
  assert.equal(here.severity, "major");
  assert.equal(here.blocking, true);
  assert.deepEqual(
    here.sources.map((s) => s.source),
    ["01-greet AUD-001", "01-greet AUD-002", "02-shout AUD-001", "SPEC-AUDIT GAP-001"],
  );
  assert.equal(here.evidence.length, 4, "no source's evidence is dropped");
  assert.equal(json.findings.length, 1);
});

test("the consolidated result is committed beside the other reports, as JSON and Markdown", () => {
  const repo = specRepo();
  const run = audited(repo, { ...ALL_PASS, "01-greet": [PASS, FAIL] }, { gaps: [UNCOVERED] });
  const json = ok(repo, "spec-status", "--run-dir", run.runDir);
  assert.match(json.summaryJson, /\.scratch\/greeting\/reviews\/spec\/.+\/SUMMARY\.json$/);
  const summary = readJson(json.summaryJson);
  assert.deepEqual(summary.reopen, ["01-greet"]);
  const markdown = readFileSync(json.summaryMarkdown, "utf8");
  assert.match(markdown, /# Spec audit/);
  assert.match(markdown, /01-greet/);
  assert.match(markdown, /Report the monthly greeting count/);
});

test("a spec report that cites something the spec does not say is rejected", () => {
  const repo = specRepo();
  const run = ok(repo, "prepare-spec", "--spec", SPEC);
  const wide = run.reviews.find((r) => r.reviewId === "SPEC-AUDIT");
  const body = specReport();
  body.coverage[0].requirement = "A requirement the spec never makes at all.";
  const ids = { runId: run.runId, reviewId: wide.reviewId, targetSha: run.targetSha };
  writeFileSync(wide.reportPath, replyFor(ids, body));
  const refused = cli(repo, "record", "--run-dir", run.runDir, "--review", "SPEC-AUDIT");
  blocked(refused, "report-rules");
  assert.match(refused.json.details.join("\n"), /requirement is not in the spec/);
});

test("an uncovered requirement without a proposed ticket, or a ticket the spec lacks, is rejected", () => {
  const repo = specRepo();
  const bad = [
    [{ ...UNCOVERED, proposedTicket: null }, /needs a proposed ticket/],
    [{ ...GAP, tickets: ["09-nothing"] }, /09-nothing is not a ticket of this spec/],
    [{ ...GAP, locations: [{ path: "src/missing.mjs", line: 1 }] }, /src\/missing.mjs is not a file/],
  ];
  for (const [gap, message] of bad) {
    const run = ok(repo, "prepare-spec", "--spec", SPEC);
    const wide = run.reviews.find((r) => r.reviewId === "SPEC-AUDIT");
    const ids = { runId: run.runId, reviewId: "SPEC-AUDIT", targetSha: run.targetSha };
    writeFileSync(wide.reportPath, replyFor(ids, specReport([gap])));
    const refused = cli(repo, "record", "--run-dir", run.runDir, "--review", "SPEC-AUDIT");
    blocked(refused, "report-rules");
    assert.match(refused.json.details.join("\n"), message);
  }
});
