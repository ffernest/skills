// What makes a reviewer's change review report acceptable, and how its record is
// rendered. Like an audit report, a reply is untrusted data: parsed and checked,
// never run. Each axis is its own review with its own report, and nothing here
// merges, orders or compares the findings of two axes.
import {
  documentLine,
  inline,
  list,
  location,
  locationErrors,
  reject,
  renderVerifications,
  servedLine,
} from "./audit-report.mjs";
import { schemaErrors } from "./schema.mjs";
import { verificationErrors } from "./verification.mjs";

// The finding kinds each axis may raise, and the prefix of that axis's IDs.
export const AXES = {
  standards: { prefix: "STD", kinds: ["standard-violation", "smell"] },
  spec: { prefix: "SPEC", kinds: ["missing", "wrong", "scope-creep"] },
};

export function countFindings(findings) {
  return { findings: findings.length, blocking: findings.filter((f) => f.blocking).length };
}

/**
 * The report in `reply`, if it answers `request` and keeps every rule. `pinned`
 * reads what was reviewed: `code(path)` gives a committed file's bytes.
 */
export function acceptChangeReport(request, reply, pinned) {
  let report;
  try {
    report = JSON.parse(reply);
  } catch (error) {
    reject("report-not-json", [`the reply is not JSON: ${error.message}`]);
  }
  reject("report-schema", schemaErrors("change-report", report));
  reject(
    "report-scope",
    ["runId", "reviewId", "axis", "targetSha", "baseSha"]
      .filter((field) => report[field] !== request[field])
      .map((field) => `${field} is ${report[field]}, but the request's is ${request[field]}`),
  );
  reject("report-rules", [
    ...findingErrors(request.axis, report.findings, pinned.code),
    ...verificationErrors(request, report),
  ]);
  return report;
}

function findingErrors(axis, findings, readCode) {
  const { prefix, kinds } = AXES[axis];
  const errors = [];
  const seen = new Set();
  for (const { id, kind, blocking, location: where } of findings) {
    if (seen.has(id)) errors.push(`${id} is used more than once`);
    seen.add(id);
    if (!id.startsWith(`${prefix}-`)) {
      errors.push(`${id} is not a ${axis} ID: this review's findings are numbered ${prefix}-001, ...`);
    }
    if (!kinds.includes(kind)) {
      errors.push(`${id} has kind ${kind}, which the ${axis} axis does not raise (${kinds.join(", ")})`);
    }
    if (kind === "smell" && blocking) {
      errors.push(`${id} is a smell, which is a judgement call and never blocks`);
    }
    errors.push(...[...locationErrors([where], readCode)].map((error) => `${id}: ${error}`));
  }
  return errors;
}

export function renderChangeMarkdown(record) {
  const { reviewer, report } = record;
  const counts = countFindings(report.findings);
  const lines = [
    `# Change review ${record.reviewId} (${record.axis})`,
    "",
    `- Run: ${record.runId}`,
    `- Ticket: ${documentLine(record.ticket)}`,
    `- Spec: ${record.spec ? documentLine(record.spec) : "none"}`,
    `- Branch: ${inline(record.branch)}`,
    `- Base SHA: ${record.baseSha}`,
    `- Merge base: ${record.mergeBase}`,
    `- Target SHA: ${record.targetSha}`,
    `- Reviewer: ${reviewer.mode}${reviewer.adapter ? ` (${reviewer.adapter})` : ""}`,
    `- Requested model: ${inline(reviewer.requestedModel)}`,
    `- Self-reported model: ${reviewer.selfReportedModel ? inline(reviewer.selfReportedModel) : "none"}`,
    `- Served model: ${servedLine(reviewer.servedModel)}`,
    `- Model evidence: ${reviewer.modelEvidence}`,
    `- Reviewer attempt: ${record.attempt} (discarded: ${record.discardedAttempts.join(", ") || "none"})`,
    `- Requested at: ${record.requestedAt}`,
    `- Recorded at: ${record.recordedAt}`,
    ...list("Uncommitted changes left out of the review", record.excludedChanges),
    ...list(
      "Files in the reviewed diff",
      record.changedFiles.map(({ status, path }) => `${status} ${path}`),
    ),
    ...list("Consulted", report.consulted),
    "",
    `Findings (${record.axis} axis only): ${counts.findings}, of which ${counts.blocking} blocking`,
  ];

  lines.push("", "## Findings");
  if (report.findings.length === 0) lines.push("", "None.");
  for (const f of report.findings) {
    lines.push(
      "",
      `### ${f.id}: ${f.kind}, ${f.severity}, ${f.blocking ? "blocking" : "not blocking"}, ${f.disposition}`,
      "",
      `- Location: ${inline(location(f.location))}`,
      `- Cites: ${inline(f.citation)}`,
      `- Evidence: ${inline(f.evidence)}`,
      `- Suggested remedy: ${inline(f.remedy)}`,
    );
  }

  lines.push(...renderVerifications(report));
  lines.push("", "## Review notes", "", ...list("Limitations", report.limitations));
  lines.push(...list("Errors", report.errors), "");
  return lines.join("\n");
}
