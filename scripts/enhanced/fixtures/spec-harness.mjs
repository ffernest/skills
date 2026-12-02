// Fixtures shared by the spec-wide CLI tests: a four-ticket spec in a fixture
// repository, canned reviewer reports, and a driver that audits the whole spec.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureRepo, internal, ok, replyFor, report } from "./review-harness.mjs";

export const SPEC = ".scratch/greeting/spec.md";
export const SPEC_TEXT = `# Spec: Greeting

Status: ready-for-agent

## Requirements

Greeting people by name is the heart of the product.
Shouting a greeting turns it into capital letters.
Every greeting can be counted for the monthly report.
`;

export const ISSUES = ".scratch/greeting/issues";
export const path = (id) => `${ISSUES}/${id}.md`;

export const ticket = (number, title, { blockedBy = "None (can start immediately)", status = "resolved", criteria }) =>
  `# ${number}: ${title}

**What to build:** ${title} works end to end.

**Blocked by:** ${blockedBy}

**Status:** ${status}

${criteria.map((text) => `- [${status === "resolved" ? "x" : " "}] ${text}`).join("\n")}
`;

export const TICKETS = {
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

export function specRepo(overrides = {}) {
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

export const PASS = {
  result: "PASS",
  codeLocations: [{ path: "src/greet.mjs", line: 1 }],
  tests: [],
  evidence: "greet builds the greeting from its argument.",
  limitations: [],
  supersededBy: null,
  ambiguity: null,
};
export const FAIL = { ...PASS, result: "FAIL", evidence: "greet() returns Hello, undefined." };
export const UNVERIFIED = {
  ...PASS,
  result: "UNVERIFIED",
  codeLocations: [],
  tests: [{ command: "node --test", outcome: "not-run", detail: "node is not installed" }],
  evidence: "The test suite could not start.",
  limitations: ["node is not installed"],
};

export const ALL_PASS = {
  "01-greet": [PASS, PASS],
  "02-shout": [PASS],
  "03-excite": [PASS],
  "04-count": [PASS],
};

export const REQUIREMENT = "Shouting a greeting turns it into capital letters.";

/** The spec-wide reviewer's report, covering what the spec asks and holding `gaps`. */
export const specReport = (gaps = []) => ({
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

export const GAP = {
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

export const UNCOVERED = {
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
export function ticketReport(run, review, results, extraFindings = []) {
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
export function audited(repo, results = ALL_PASS, { gaps = [], extra = {}, args = [] } = {}) {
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

export const bytes = (repo, id) => readFileSync(join(repo, path(id)));
export const unchanged = (repo, id) => assert.deepEqual(bytes(repo, id), Buffer.from(TICKETS[id]), id);
export const ticketFiles = (repo) => readdirSync(join(repo, ISSUES)).sort();

/** `TICKETS[id]` with each `[from, to]` replaced, every `from` occurring exactly once. */
export function edited(id, ...replacements) {
  return replacements.reduce((text, [from, to]) => {
    assert.equal(text.split(from).length, 2, `${id} has not exactly one ${from}`);
    return text.replace(from, () => to);
  }, TICKETS[id]);
}
