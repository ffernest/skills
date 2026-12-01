// Seam: the helper CLI, run as a process against fixture repositories, for the
// commands that read and change a ticket. Every fixture is a throwaway
// repository. Reviews use internal mode: the test writes the reviewer's report,
// then `record` accepts it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "../../skills/enhanced/independent-review/scripts/cli.mjs");

const temps = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "reopen-cli-test-")));
  temps.push(dir);
  return dir;
}

/** Run directories land here, so they are removed with everything else. */
const scratch = tempDir();

const ENV = {
  PATH: process.env.PATH,
  HOME: scratch,
  TMPDIR: scratch,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function git(repo, ...args) {
  const result = spawnSync("git", args, { cwd: repo, env: ENV, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

const TICKET = ".scratch/greeting/issues/01-greet.md";

// The local ticket template of upstream `to-tickets`, as a resolved ticket.
const RESOLVED = `# 01: Greet by name

**What to build:** Calling greet with a name returns a greeting for that name.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] greet("Ada") returns "Hello, Ada"
- [x] greet with no name returns "Hello, stranger"
- [x] greet trims the name
`;

function fixtureRepo(ticket = RESOLVED) {
  const repo = tempDir();
  write(repo, "src/greet.mjs", "export const greet = (name) => `Hello, ${name}`;\n");
  write(
    repo,
    "docs/adr/0001-greeting.md",
    "# Greeting\n\nStatus: accepted\n\nThe user approved dropping the stranger greeting.\n",
  );
  write(
    repo,
    "docs/agents/review-config.json",
    JSON.stringify({ version: 1, reviewer: { mode: "internal", model: "reviewer-model-1" } }),
  );
  write(repo, TICKET, ticket);
  git(repo, "init", "--quiet", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "squashed history");
  return repo;
}

function cli(repo, ...args) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: repo,
    env: ENV,
    encoding: "utf8",
  });
  let json;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    assert.fail(`not JSON on stdout (exit ${result.status}): ${result.stdout}${result.stderr}`);
  }
  return { status: result.status, json };
}

function ok(repo, ...args) {
  const { status, json } = cli(repo, ...args);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.equal(json.ok, true);
  return json;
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

/**
 * Prepares a run and writes a reviewer's report whose criteria come out as
 * `results`, in order. Each FAIL gets the finding it needs.
 */
function reviewed(repo, results) {
  const run = ok(repo, "prepare", "--ticket", TICKET);
  const criteria = results.map((result, index) => ({ id: `AC${index + 1}`, ...result }));
  const findings = criteria
    .filter((c) => c.result === "FAIL")
    .map((c, index) => ({
      id: `AUD-00${index + 1}`,
      criterionId: c.id,
      severity: "major",
      blocking: true,
      location: "src/greet.mjs:1",
      citation: c.id,
      evidence: "greet() returns Hello, undefined.",
      remedy: "Default the name to stranger.",
      disposition: "OPEN",
    }));
  writeFileSync(
    run.reportPath,
    JSON.stringify({
      schemaVersion: 1,
      runId: run.runId,
      reviewId: run.reviewId,
      operation: "acceptance-audit",
      axis: "acceptance",
      targetSha: run.targetSha,
      selfReportedModel: null,
      criteria,
      findings,
      limitations: [],
      errors: [],
    }),
  );
  return run;
}

/** The `record` command line for a review that came out as `results`. */
const recording = (repo, results) => ["record", "--run-dir", reviewed(repo, results).runDir];

function audited(repo, results) {
  const run = reviewed(repo, results);
  return { ...run, ...ok(repo, "record", "--run-dir", run.runDir) };
}

const ticketBytes = (repo) => readFileSync(join(repo, TICKET));

/** The ticket with each `[from, to]` replaced, every `from` occurring exactly once. */
function edited(source, ...replacements) {
  return replacements.reduce((text, [from, to]) => {
    assert.equal(text.split(from).length, 2, `the fixture has not exactly one ${from}`);
    return text.replace(from, () => to);
  }, source);
}

test("a FAIL reopens a resolved ticket and unticks only that criterion (T14)", () => {
  const repo = fixtureRepo();
  const run = audited(repo, [PASS, FAIL, PASS]);
  const head = git(repo, "rev-parse", "HEAD");
  assert.deepEqual(ticketBytes(repo), Buffer.from(RESOLVED), "recording changes no ticket");

  const json = ok(repo, "reopen", "--run-dir", run.runDir);
  assert.deepEqual(json.status, { before: "resolved", after: "ready-for-agent" });
  assert.deepEqual(json.unticked, ["AC2"]);
  assert.equal(json.changed, true);

  const expected = edited(
    RESOLVED,
    ["**Status:** resolved", "**Status:** ready-for-agent"],
    ["- [x] greet with no name", "- [ ] greet with no name"],
  );
  assert.deepEqual(ticketBytes(repo), Buffer.from(expected));
  assert.equal(git(repo, "rev-parse", "HEAD"), head);
  assert.equal(git(repo, "status", "--porcelain", "--", "src", "docs"), "");
});

function reopened(ticket, results) {
  const repo = fixtureRepo(ticket);
  const run = audited(repo, results);
  const json = ok(repo, "reopen", "--run-dir", run.runDir);
  return { repo, run, json, bytes: ticketBytes(repo) };
}

test("a ticket with no defects keeps its resolved status, byte for byte", () => {
  const { json, bytes } = reopened(RESOLVED, [PASS, PASS, PASS]);
  assert.deepEqual(json.status, { before: "resolved", after: "resolved" });
  assert.deepEqual(json.unticked, []);
  assert.equal(json.changed, false);
  assert.deepEqual(bytes, Buffer.from(RESOLVED));
});

/** RESOLVED with `status`, and with the second criterion not yet ticked. */
const openTicket = (status) =>
  edited(
    RESOLVED,
    ["**Status:** resolved", `**Status:** ${status}`],
    ["- [x] greet with no name", "- [ ] greet with no name"],
  );

for (const status of ["ready-for-agent", "needs-info", "needs-triage", "ready-for-human", "claimed"]) {
  test(`an open (${status}) ticket that passes every criterion is not closed or ticked`, () => {
    const ticket = openTicket(status);
    const { json, bytes } = reopened(ticket, [PASS, PASS, PASS]);
    assert.deepEqual(json.status, { before: status, after: status });
    assert.deepEqual(bytes, Buffer.from(ticket));
  });

  test(`an open (${status}) ticket with a FAIL keeps its status and loses that tick`, () => {
    const ticket = openTicket(status);
    const { json, bytes } = reopened(ticket, [FAIL, FAIL, PASS]);
    assert.deepEqual(json.status, { before: status, after: status });
    // AC2 was already unticked, so only AC1 changes.
    assert.deepEqual(json.unticked, ["AC1"]);
    const expected = edited(ticket, ['- [x] greet("Ada")', '- [ ] greet("Ada")']);
    assert.deepEqual(bytes, Buffer.from(expected));
  });
}

test("a wontfix ticket is left alone, whatever the audit found", () => {
  const ticket = openTicket("wontfix");
  const { json, bytes } = reopened(ticket, [FAIL, FAIL, PASS]);
  assert.deepEqual(json.status, { before: "wontfix", after: "wontfix" });
  assert.deepEqual(json.unticked, []);
  assert.deepEqual(bytes, Buffer.from(ticket));
});

const QUESTION = "Does trimming cover tabs and newlines, or spaces only?";
const AMBIGUOUS = {
  ...UNVERIFIED,
  tests: [],
  evidence: "The requirement can be read two ways.",
  limitations: ["the requirement is ambiguous"],
  ambiguity: QUESTION,
};

test("an ambiguous requirement sets a resolved ticket to needs-info and unticks nothing", () => {
  const { json, bytes } = reopened(RESOLVED, [PASS, PASS, AMBIGUOUS]);
  assert.deepEqual(json.status, { before: "resolved", after: "needs-info" });
  assert.deepEqual(json.unticked, []);
  assert.deepEqual(json.questions, [{ id: "AC3", question: QUESTION }]);
  const expected = edited(RESOLVED, ["**Status:** resolved", "**Status:** needs-info"]);
  assert.deepEqual(bytes, Buffer.from(expected));
});

test("a FAIL beside an ambiguity is unticked, and the ticket waits on needs-info", () => {
  const { json, bytes } = reopened(RESOLVED, [PASS, FAIL, AMBIGUOUS]);
  assert.deepEqual(json.status, { before: "resolved", after: "needs-info" });
  const expected = edited(
    RESOLVED,
    ["**Status:** resolved", "**Status:** needs-info"],
    ["- [x] greet with no name", "- [ ] greet with no name"],
  );
  assert.deepEqual(bytes, Buffer.from(expected));
});

test("an ambiguity takes a ready-for-agent ticket out of the agents' queue", () => {
  const { json } = reopened(openTicket("ready-for-agent"), [PASS, PASS, AMBIGUOUS]);
  assert.deepEqual(json.status, { before: "ready-for-agent", after: "needs-info" });
});

for (const status of ["needs-triage", "ready-for-human", "claimed", "wontfix"]) {
  test(`an ambiguity leaves a ${status} ticket's status alone`, () => {
    const ticket = openTicket(status);
    const { json, bytes } = reopened(ticket, [PASS, PASS, AMBIGUOUS]);
    assert.deepEqual(json.status, { before: status, after: status });
    assert.deepEqual(bytes, Buffer.from(ticket));
  });
}

test("unverified criteria alone keep a resolved ticket and block verification (T12)", () => {
  const { run, json, bytes } = reopened(RESOLVED, [PASS, UNVERIFIED, PASS]);
  assert.deepEqual(json.status, { before: "resolved", after: "resolved" });
  assert.deepEqual(json.unticked, []);
  assert.deepEqual(bytes, Buffer.from(RESOLVED));

  assert.deepEqual(json.verificationBlocked, ["AC2"]);
  assert.deepEqual(JSON.parse(readFileSync(run.reportJson, "utf8")).verificationBlocked, ["AC2"]);
  assert.match(readFileSync(run.reportMarkdown, "utf8"), /^Verification: blocked for AC2\./m);
});

test("a report with nothing unverified does not say verification is blocked", () => {
  const { run, json } = reopened(RESOLVED, [PASS, PASS, PASS]);
  assert.deepEqual(json.verificationBlocked, []);
  assert.doesNotMatch(readFileSync(run.reportMarkdown, "utf8"), /Verification: blocked/);
});

test("the report shows the question an ambiguous requirement raises", () => {
  const { run } = reopened(RESOLVED, [PASS, PASS, AMBIGUOUS]);
  assert.ok(readFileSync(run.reportMarkdown, "utf8").includes(`- Ambiguity: ${QUESTION}`));
});

test("a requirement replaced by a cited, approved decision does not reopen (T11)", () => {
  const superseded = {
    ...PASS,
    result: "SUPERSEDED",
    codeLocations: [],
    evidence: "The ADR drops the stranger greeting.",
    supersededBy: {
      document: "docs/adr/0001-greeting.md",
      quote: "The user approved dropping the stranger greeting.",
      approval: "ADR 0001 has status accepted and records the user's approval.",
    },
  };
  const { json, bytes } = reopened(RESOLVED, [PASS, superseded, PASS]);
  assert.deepEqual(json.status, { before: "resolved", after: "resolved" });
  assert.deepEqual(json.unticked, []);
  assert.deepEqual(json.verificationBlocked, []);
  assert.deepEqual(bytes, Buffer.from(RESOLVED));
});

for (const result of ["PASS", "FAIL"]) {
  test(`a report that calls an ambiguous requirement ${result} is rejected`, () => {
    const repo = fixtureRepo();
    const base = result === "PASS" ? PASS : FAIL;
    const { status, json } = cli(repo, ...recording(repo, [PASS, PASS, { ...base, ambiguity: QUESTION }]));
    assert.equal(status, 3, JSON.stringify(json));
    assert.equal(json.reason, "report-rules");
    assert.match(json.details.join("\n"), /AC3: only UNVERIFIED may carry an ambiguity/);
  });
}

for (const [form, label] of [
  ["plain", "Status:"],
  ["bold", "**Status:**"],
]) {
  const inForm = (status) => edited(RESOLVED, ["**Status:** resolved", `${label} ${status}`]);

  test(`ticket-status reads a ${form} status line and each checkbox, changing nothing`, () => {
    const ticket = edited(inForm("resolved"), ["- [x] greet trims", "- [ ] greet trims"]);
    const repo = fixtureRepo(ticket);
    const json = ok(repo, "ticket-status", "--ticket", TICKET);
    assert.equal(json.ticket, TICKET);
    assert.equal(json.status, "resolved");
    assert.equal(json.statusForm, form);
    assert.deepEqual(json.criteria, [
      { id: "AC1", text: 'greet("Ada") returns "Hello, Ada"', ticked: true },
      { id: "AC2", text: 'greet with no name returns "Hello, stranger"', ticked: true },
      { id: "AC3", text: "greet trims the name", ticked: false },
    ]);
    assert.deepEqual(ticketBytes(repo), Buffer.from(ticket));
  });

  test(`reopen writes ready-for-agent to a ${form} status line and keeps its form`, () => {
    const { json, bytes } = reopened(inForm("resolved"), [PASS, FAIL, PASS]);
    assert.equal(json.status.after, "ready-for-agent");
    const expected = edited(inForm("ready-for-agent"), [
      "- [x] greet with no name",
      "- [ ] greet with no name",
    ]);
    assert.deepEqual(bytes, Buffer.from(expected));
  });

  test(`reopen writes needs-info to a ${form} status line and keeps its form`, () => {
    const { json, bytes } = reopened(inForm("resolved"), [PASS, AMBIGUOUS, PASS]);
    assert.equal(json.status.after, "needs-info");
    assert.deepEqual(bytes, Buffer.from(inForm("needs-info")));
  });
}

// Everything an editor might normalise, and look-alikes that must not be touched.
// Written out by hand, line by line with each line's own ending.
const AWKWARD = [
  "﻿# 01: Grüße – greet\r\n",
  "\r\n",
  "Status:   resolved  \r\n",
  "\n",
  "```markdown\r\n",
  "Status: needs-triage\r\n",
  "- [x] an example, not a criterion\r\n",
  "```\r\n",
  "\r\n",
  "## Notes\n",
  "\n",
  "- [x] a build note, outside the criteria section\n",
  "\n",
  "## Acceptance criteria\r\n",
  "\r\n",
  "1) [X] first,\r\n",
  "   wrapped [x] onto a second line \t\r\n",
  "  * [X] second\n",
  "+ [x] third   \r\n",
  "\r\n",
  "## Comments\r\n",
  "\r\n",
  "Status: resolved\r\n",
  "- [x] second",
];

test("every other byte of the ticket survives a reopen", () => {
  const { json, bytes } = reopened(AWKWARD.join(""), [PASS, FAIL, PASS]);
  assert.deepEqual(json.status, { before: "resolved", after: "ready-for-agent" });
  assert.deepEqual(json.unticked, ["AC2"]);
  const expected = AWKWARD.with(2, "Status:   ready-for-agent  \r\n").with(17, "  * [ ] second\n");
  assert.deepEqual(bytes, Buffer.from(expected.join("")));
});

function blockedBy(result, reason) {
  assert.equal(result.status, 3, JSON.stringify(result.json, null, 2));
  assert.equal(result.json.outcome, "BLOCKED");
  assert.equal(result.json.reason, reason, result.json.message);
}

const STATUS = "**Status:** resolved";

for (const [name, ticket] of [
  ["no status line", edited(RESOLVED, [`${STATUS}\n`, ""])],
  ["two status lines", edited(RESOLVED, [STATUS, `${STATUS}\nStatus: ready-for-agent`])],
  ["a status outside the tracker's words", edited(RESOLVED, [STATUS, "**Status:** done"])],
  ["a status with a note after it", edited(RESOLVED, [STATUS, `${STATUS} (see below)`])],
  ["an empty status", edited(RESOLVED, [STATUS, "**Status:**"])],
]) {
  test(`a ticket with ${name} is neither read nor changed`, () => {
    const repo = fixtureRepo(ticket);
    blockedBy(cli(repo, "ticket-status", "--ticket", TICKET), "status-line");
    const run = audited(repo, [PASS, FAIL, PASS]);
    blockedBy(cli(repo, "reopen", "--run-dir", run.runDir), "status-line");
    assert.deepEqual(ticketBytes(repo), Buffer.from(ticket));
  });
}

test("a ticket that is not valid UTF-8 is not rewritten", () => {
  const repo = fixtureRepo();
  const latin1 = Buffer.from(`${RESOLVED}\nCafé\n`, "latin1");
  writeFileSync(join(repo, TICKET), latin1);
  git(repo, "commit", "--quiet", "-am", "latin-1 ticket");
  const run = audited(repo, [PASS, FAIL, PASS]);
  blockedBy(cli(repo, "reopen", "--run-dir", run.runDir), "ticket-encoding");
  assert.deepEqual(ticketBytes(repo), latin1);
});

test("reopen needs a recorded audit: a reviewer's reply on disk is not enough", () => {
  const repo = fixtureRepo();
  const run = reviewed(repo, [PASS, FAIL, PASS]);
  blockedBy(cli(repo, "reopen", "--run-dir", run.runDir), "report-missing");
  assert.deepEqual(ticketBytes(repo), Buffer.from(RESOLVED));
});

test("a record whose report no longer passes the rules changes nothing", () => {
  const repo = fixtureRepo();
  const run = audited(repo, [PASS, PASS, PASS]);
  const record = JSON.parse(readFileSync(run.reportJson, "utf8"));
  // A FAIL that no finding backs.
  record.report.criteria[1].result = "FAIL";
  writeFileSync(run.reportJson, JSON.stringify(record));
  blockedBy(cli(repo, "reopen", "--run-dir", run.runDir), "report-rules");
  assert.deepEqual(ticketBytes(repo), Buffer.from(RESOLVED));
});

// Criterion IDs are positions, so a moved or reworded criterion would otherwise
// send a FAIL to a box the reviewer never judged.
for (const [name, change] of [
  [
    "gained a criterion above the others",
    ['- [x] greet("Ada")', '- [x] greet is exported\n- [x] greet("Ada")'],
  ],
  ["had a criterion reworded", ["greet with no name", "greet with an empty name"]],
]) {
  test(`a ticket that ${name} since the audit is not changed`, () => {
    const repo = fixtureRepo();
    const run = audited(repo, [PASS, FAIL, PASS]);
    const moved = edited(RESOLVED, change);
    writeFileSync(join(repo, TICKET), moved);
    blockedBy(cli(repo, "reopen", "--run-dir", run.runDir), "criteria-changed");
    assert.deepEqual(ticketBytes(repo), Buffer.from(moved));
  });
}

test("reopening from the same audit twice changes nothing the second time", () => {
  const { repo, run, bytes } = reopened(RESOLVED, [PASS, FAIL, PASS]);
  const again = ok(repo, "reopen", "--run-dir", run.runDir);
  assert.equal(again.changed, false);
  assert.deepEqual(ticketBytes(repo), bytes);
});

test("a built bundle reads and reopens a ticket without node_modules", () => {
  const bundle = join(tempDir(), "bundle");
  const build = spawnSync(process.execPath, [join(here, "build-bundle.mjs"), "--out", bundle], {
    encoding: "utf8",
  });
  assert.equal(build.status, 0, build.stderr);
  const installed = join(bundle, "skills/enhanced/independent-review/scripts/cli.mjs");

  const repo = fixtureRepo();
  const run = audited(repo, [PASS, FAIL, PASS]);
  for (const args of [
    ["reopen", "--run-dir", run.runDir],
    ["ticket-status", "--ticket", TICKET],
  ]) {
    const result = spawnSync(process.execPath, [installed, ...args], {
      cwd: repo,
      env: ENV,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
});
