// What makes a reviewer's audit report acceptable, and how an audit record is
// rendered. A reply is untrusted data: it is parsed and checked, never run. The
// record's JSON is canonical and its Markdown is generated from it for people.
import { posix } from "node:path";
import { REVIEWS_AREA } from "./git.mjs";
import { Blocked } from "./outcome.mjs";
import { schemaErrors } from "./schema.mjs";
import { stillFailing, verificationErrors } from "./verification.mjs";

export const RESULTS = ["PASS", "FAIL", "UNVERIFIED", "SUPERSEDED"];

export function countResults(criteria) {
  return Object.fromEntries(
    RESULTS.map((result) => [result, criteria.filter((c) => c.result === result).length]),
  );
}

/**
 * The criteria nobody could judge. While there are any, the audit cannot certify
 * the ticket, and none of them counts as a defect.
 */
export const unverifiedIds = (criteria) =>
  criteria.filter((c) => c.result === "UNVERIFIED").map((c) => c.id);

export function reject(reason, details) {
  if (details.length > 0) throw new Blocked(reason, "The reviewer's report was rejected.", details);
}

/**
 * The report in `reply`, if it answers `request` and keeps every rule. `pinned`
 * reads what the audit judged: `code(path)` gives a file's bytes and
 * `document(path)` the text a decision may be quoted from, or null.
 */
export function acceptReport(request, reply, pinned) {
  let report;
  try {
    report = JSON.parse(reply);
  } catch (error) {
    reject("report-not-json", [`the reply is not JSON: ${error.message}`]);
  }
  reject("report-schema", schemaErrors("audit-report", report));
  reject(
    "report-scope",
    ["runId", "reviewId", "targetSha"]
      .filter((field) => report[field] !== request[field])
      .map((field) => `${field} is ${report[field]}, but the request's is ${request[field]}`),
  );
  reject("report-rules", [
    ...coverageErrors(request.criteria, report.criteria),
    ...findingErrors(request.criteria, report),
    ...verificationErrors(request, report, (id) => report.criteria.find((c) => c.id === id)?.result),
    ...report.criteria.flatMap((criterion) =>
      [
        ...locationErrors(criterion.codeLocations, pinned.code),
        ...resultErrors(request, report, criterion, pinned.document),
      ].map((error) => `${criterion.id}: ${error}`),
    ),
  ]);
  return report;
}

/** Every requested criterion has exactly one result, and nothing else has any. */
function coverageErrors(requested, reported) {
  const times = (list, id) => list.filter((item) => item.id === id).length;
  const missingOrRepeated = requested.flatMap(({ id }) => {
    if (times(reported, id) === 1) return [];
    return [`${id} has ${times(reported, id) === 0 ? "no result" : "more than one result"}`];
  });
  const invented = reported
    .filter(({ id }) => times(requested, id) === 0)
    .map(({ id }) => `${id} is not a criterion of this ticket`);
  return [...missingOrRepeated, ...invented];
}

function findingErrors(requested, report) {
  const errors = [];
  const seen = new Set();
  for (const { id, criterionId, blocking } of report.findings) {
    if (seen.has(id)) errors.push(`${id} is used more than once`);
    seen.add(id);
    if (criterionId === null) continue;
    if (!requested.some((c) => c.id === criterionId)) {
      errors.push(`${id} names ${criterionId}, which is not a criterion of this ticket`);
    }
    const result = report.criteria.find((c) => c.id === criterionId)?.result;
    if (blocking && result && result !== "FAIL") {
      errors.push(`${id} is blocking but ${criterionId} is ${result}`);
    }
  }
  return errors;
}

/** A repository-relative path with no ".", ".." or doubled separator in it. */
const isPlainPath = (path) => posix.normalize(path) === path && !/^(\/|\.\.\/)/.test(path);

const NEWLINE = 0x0a;

/** The lines in a file, counting a last one that has no newline. */
function lineCount(bytes) {
  const ended = bytes.reduce((count, byte) => count + (byte === NEWLINE), 0);
  return bytes.length > 0 && bytes.at(-1) !== NEWLINE ? ended + 1 : ended;
}

// A citation is evidence only if it points at something. Missing behaviour is
// cited where the reviewer looked for it.
export function* locationErrors(locations, readCode) {
  for (const { path, line } of locations) {
    if (!isPlainPath(path)) {
      yield `${path} is not a plain repository-relative path`;
      continue;
    }
    const bytes = readCode(path);
    if (bytes === null) yield `${path} is not a file at the target SHA`;
    else if (line !== null && line > lineCount(bytes)) yield `${path} has no line ${line}`;
  }
}

/** What each result has to show for itself. */
function* resultErrors(request, report, criterion, readDocument) {
  const { id, result, codeLocations, tests, limitations, supersededBy, ambiguity } = criterion;
  if (ambiguity !== null && result !== "UNVERIFIED") {
    yield "only UNVERIFIED may carry an ambiguity, since an unclear requirement cannot be judged";
  }
  if (result === "PASS") {
    if (codeLocations.length === 0 || tests.some((t) => t.outcome !== "passed")) {
      yield "PASS needs a code location, and every listed test to have passed. " +
        "When a test could not run, the result is UNVERIFIED.";
    }
  }
  if (result === "FAIL") {
    // A NOT_FIXED verdict is the finding, so a criterion is not accused twice.
    if (!report.findings.some((f) => f.criterionId === id) && !stillFailing(request, report, id)) {
      yield "FAIL needs a finding, or a NOT_FIXED verdict on an earlier one";
    }
    if (codeLocations.length === 0 && !tests.some((t) => t.outcome === "failed")) {
      yield "FAIL needs a code location or a failing test. A test that could not run shows " +
        "no defect, so that result is UNVERIFIED.";
    }
  }
  if (result === "UNVERIFIED" && limitations.length === 0) {
    yield "UNVERIFIED needs a limitation saying what stopped verification";
  }
  if (result !== "SUPERSEDED") {
    if (supersededBy) yield "only SUPERSEDED may cite a superseding decision";
  } else if (!supersededBy) {
    yield "SUPERSEDED needs a cited decision";
  } else {
    yield* citationErrors(request, supersededBy, readDocument);
  }
}

const squash = (text) => text.replace(/\s+/g, " ").trim();

const ADR_PATH = /(^|\/)adr\/(.*\/)?[^/]+\.md$/;

// A decision committed to the spec or an ADR stands, and the helper cannot see
// who wrote it, so approval is no field here. What can be checked is that the
// decision exists and says what is quoted, where requirement-changing decisions
// are written: the spec or an ADR.
function* citationErrors(request, { document, quote }, readDocument) {
  if (!isPlainPath(document)) {
    yield `${document} is not a plain repository-relative path`;
  } else if (REVIEWS_AREA.test(document)) {
    yield `${document} is a review report, which approves nothing`;
  } else if (document === request.ticket.path) {
    yield "the audited ticket cannot supersede itself";
  } else if (document !== request.spec?.path && !ADR_PATH.test(document)) {
    yield `${document} is neither the audited spec nor an ADR (a .md file under an adr/ ` +
      "directory). Nothing else can supersede a requirement.";
  } else {
    const text = readDocument(document);
    if (text === null) yield `${document} is not committed at the target SHA`;
    else if (!squash(text).includes(squash(quote))) yield `${document} does not contain the quote`;
  }
}

/** Reviewer text is untrusted: keep it on one line and inert as HTML. */
export function inline(text) {
  return String(text).replace(/\s+/g, " ").trim().replaceAll("<", "&lt;");
}

export function list(label, items) {
  if (items.length === 0) return [`- ${label}: none`];
  return [`- ${label}:`, ...items.map((item) => `  - ${inline(item)}`)];
}

export const documentLine = ({ path, sha256, matchesTargetSha }) =>
  `${inline(path)} (sha256 ${sha256}${matchesTargetSha ? "" : ", differs from the target SHA"})`;

export const location = ({ path, line }) => (line === null ? path : `${path}:${line}`);

export const servedLine = (model) =>
  model ? `${inline(model)} (from the host's usage data)` : "not reported by the host";

/** The verdicts on earlier findings, when the report has any. */
export function renderVerifications({ verifications = [] }) {
  if (verifications.length === 0) return [];
  return [
    "",
    "## Verifications of earlier findings",
    ...verifications.flatMap((v) => ["", `- ${inline(v.key)}: ${v.verdict}. ${inline(v.evidence)}`]),
  ];
}

export function renderMarkdown(record) {
  const { reviewer, report } = record;
  const counts = countResults(report.criteria);
  const lines = [
    `# Acceptance audit ${record.reviewId}`,
    "",
    `- Run: ${record.runId}`,
    `- Ticket: ${documentLine(record.ticket)}`,
    `- Spec: ${record.spec ? documentLine(record.spec) : "none"}`,
    `- Branch: ${inline(record.branch)}`,
    `- Target SHA: ${record.targetSha}`,
    `- Reviewer: ${reviewer.mode}${reviewer.adapter ? ` (${reviewer.adapter})` : ""}`,
    `- Requested model: ${inline(reviewer.requestedModel)}`,
    `- Self-reported model: ${reviewer.selfReportedModel ? inline(reviewer.selfReportedModel) : "none"}`,
    `- Served model: ${servedLine(reviewer.servedModel)}`,
    `- Model evidence: ${reviewer.modelEvidence}`,
    `- Reviewer attempt: ${record.attempt} (discarded: ${record.discardedAttempts.join(", ") || "none"})`,
    `- Requested at: ${record.requestedAt}`,
    `- Recorded at: ${record.recordedAt}`,
    ...list("Uncommitted changes left out of the audit", record.excludedChanges),
    "",
    `Results: ${RESULTS.map((result) => `${counts[result]} ${result}`).join(", ")}`,
  ];
  if (record.verificationBlocked.length > 0) {
    lines.push(
      "",
      `Verification: blocked for ${record.verificationBlocked.join(", ")}. An unverified ` +
        "criterion is neither met nor failed, so this audit cannot certify the ticket.",
    );
  }

  for (const { id, text } of record.criteria) {
    const found = report.criteria.find((c) => c.id === id);
    const findings = report.findings.filter((f) => f.criterionId === id).map((f) => f.id);
    lines.push(
      "",
      `## ${id}: ${found.result}`,
      "",
      `> ${inline(text)}`,
      "",
      ...list("Code", found.codeLocations.map(location)),
      ...list(
        "Tests",
        found.tests.map((t) => `${t.command} (${t.outcome}) ${t.detail}`),
      ),
      `- Evidence: ${inline(found.evidence)}`,
      ...list("Limitations", found.limitations),
      `- Findings: ${findings.join(", ") || "none"}`,
    );
    if (found.ambiguity !== null) lines.push(`- Ambiguity: ${inline(found.ambiguity)}`);
    if (found.supersededBy) {
      const { document, quote } = found.supersededBy;
      lines.push(`- Superseded by: ${inline(document)}: "${inline(quote)}"`);
    }
  }

  lines.push("", "## Findings");
  if (report.findings.length === 0) lines.push("", "None.");
  for (const f of report.findings) {
    lines.push(
      "",
      `### ${f.id}: ${f.severity}, ${f.blocking ? "blocking" : "not blocking"}, ${f.disposition}`,
      "",
      `- Criterion: ${f.criterionId ? inline(f.criterionId) : "none"}`,
      `- Location: ${inline(f.location)}`,
      `- Cites: ${inline(f.citation)}`,
      `- Evidence: ${inline(f.evidence)}`,
      `- Suggested remedy: ${inline(f.remedy)}`,
    );
  }

  lines.push(...renderVerifications(report));
  lines.push("", "## Audit notes", "", ...list("Limitations", report.limitations));
  lines.push(...list("Errors", report.errors), "");
  return lines.join("\n");
}
