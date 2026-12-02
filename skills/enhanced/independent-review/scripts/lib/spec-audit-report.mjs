// What makes a reviewer's spec audit report acceptable, and how its record is
// rendered. The spec-wide reviewer judges what the per-ticket audits cannot: the
// requirements no ticket covers, and how the tickets work together. Its reply is
// untrusted data: parsed and checked, never run.
import { documentLine, inline, list, location, locationErrors, reject, servedLine } from "./audit-report.mjs";
import { schemaErrors } from "./schema.mjs";

const squash = (text) => text.replace(/\s+/g, " ").trim();

export function countGaps(gaps) {
  return {
    gaps: gaps.length,
    blocking: gaps.filter((gap) => gap.blocking).length,
    uncovered: gaps.filter((gap) => gap.kind === "uncovered-requirement").length,
  };
}

/**
 * The report in `reply`, if it answers `request` and keeps every rule. `pinned`
 * reads what the audit judged, as for an acceptance audit.
 */
export function acceptSpecReport(request, reply, pinned) {
  let report;
  try {
    report = JSON.parse(reply);
  } catch (error) {
    reject("report-not-json", [`the reply is not JSON: ${error.message}`]);
  }
  reject("report-schema", schemaErrors("spec-audit-report", report));
  reject(
    "report-scope",
    ["runId", "reviewId", "targetSha"]
      .filter((field) => report[field] !== request[field])
      .map((field) => `${field} is ${report[field]}, but the request's is ${request[field]}`),
  );
  const spec = pinned.document(request.spec.path);
  reject("report-rules", [
    ...(spec === null ? ["the spec could not be read as the audit pinned it"] : []),
    ...coverageErrors(request, report, spec ?? ""),
    ...gapErrors(request, report, spec ?? "", pinned.code),
  ]);
  return report;
}

const inSpec = (spec, quote) => squash(spec).includes(squash(quote));

/** The tickets a report may name: those audited, and those an integration checkpoint did not audit yet. */
const knownTickets = (request) => [...request.tickets, ...(request.notDue ?? [])].map((t) => t.id);

function coverageErrors(request, { coverage, gaps }, spec) {
  const known = knownTickets(request);
  return coverage.flatMap(({ requirement, tickets, status }) => {
    const label = `coverage "${squash(requirement).slice(0, 40)}"`;
    const errors = [];
    if (!inSpec(spec, requirement)) errors.push(`${label}: the requirement is not in the spec`);
    for (const id of tickets.filter((id) => !known.includes(id))) {
      errors.push(`${label}: ${id} is not a ticket of this spec`);
    }
    if (status === "COVERED" && tickets.length === 0) errors.push(`${label}: COVERED names no ticket`);
    if (status === "UNCOVERED") {
      if (tickets.length > 0) errors.push(`${label}: UNCOVERED names tickets`);
      const reported = gaps.some(
        (gap) => gap.kind === "uncovered-requirement" && squash(gap.requirement) === squash(requirement),
      );
      if (!reported) errors.push(`${label}: UNCOVERED needs a gap of kind uncovered-requirement for it`);
    }
    return errors;
  });
}

function gapErrors(request, { gaps }, spec, readCode) {
  const known = knownTickets(request);
  const seen = new Set();
  return gaps.flatMap((gap) => {
    const errors = [];
    const say = (message) => errors.push(`${gap.id}: ${message}`);
    if (seen.has(gap.id)) say("is used more than once");
    seen.add(gap.id);
    for (const id of gap.tickets.filter((id) => !known.includes(id))) {
      say(`${id} is not a ticket of this spec`);
    }
    if (gap.locations.length === 0) say("needs a location: where the behaviour is, or was looked for");
    for (const error of locationErrors(gap.locations, readCode)) say(error);

    if (gap.kind === "uncovered-requirement") {
      if (gap.tickets.length > 0) say("an uncovered requirement is covered by no ticket");
      if (!inSpec(spec, gap.requirement)) say("the requirement is not in the spec");
      if (!gap.blocking) say("an uncovered requirement is missing behaviour, so it blocks");
      if (gap.proposedTicket === null) say("an uncovered requirement needs a proposed ticket");
    }
    const proposal = gap.proposedTicket;
    if (proposal) {
      if (proposal.criteria.length === 0) say("the proposed ticket needs acceptance criteria");
      for (const id of proposal.blockedBy.filter((id) => !known.includes(id))) {
        say(`the proposed ticket is blocked by ${id}, which is not a ticket of this spec`);
      }
    }
    return errors;
  });
}

export function renderSpecMarkdown(record) {
  const { reviewer, report } = record;
  const lines = [
    `# Spec audit ${record.reviewId}`,
    "",
    `- Run: ${record.runId}`,
    `- Spec: ${documentLine(record.spec)}`,
    `- Tickets: ${record.tickets.map((t) => inline(t.id)).join(", ")}`,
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
    "## Coverage",
  ];
  if (report.coverage.length === 0) lines.push("", "None listed.");
  for (const c of report.coverage) {
    lines.push("", `- ${c.status}: "${inline(c.requirement)}" (tickets: ${c.tickets.join(", ") || "none"})`);
  }

  lines.push("", "## Gaps");
  if (report.gaps.length === 0) lines.push("", "None.");
  for (const gap of report.gaps) {
    lines.push(
      "",
      `### ${gap.id}: ${gap.kind}, ${gap.severity}, ${gap.blocking ? "blocking" : "not blocking"}`,
      "",
      `- Requirement: ${inline(gap.requirement)}`,
      `- Tickets: ${gap.tickets.join(", ") || "none"}`,
      ...list("Locations", gap.locations.map(location)),
      `- Evidence: ${inline(gap.evidence)}`,
      `- Suggested remedy: ${inline(gap.remedy)}`,
    );
    if (gap.proposedTicket) {
      const { title, whatToBuild, blockedBy, criteria } = gap.proposedTicket;
      lines.push(
        `- Proposed ticket: ${inline(title)}. ${inline(whatToBuild)}`,
        `  - Blocked by: ${blockedBy.join(", ") || "none"}`,
        ...criteria.map((criterion) => `  - [ ] ${inline(criterion)}`),
      );
    }
  }

  lines.push("", "## Checks");
  if (report.checks.length === 0) lines.push("", "None.");
  for (const check of report.checks) {
    lines.push("", `- ${inline(check.command)} (${check.outcome}) ${inline(check.detail)}`);
  }
  lines.push("", "## Audit notes", "", ...list("Limitations", report.limitations));
  lines.push(...list("Errors", report.errors), "");
  return lines.join("\n");
}
