// The native ticket lifecycle: reading a ticket's status and checkboxes, and
// turning a recorded audit into the only changes reopen mode may make. It can
// untick a box and take a ticket out of `resolved`. Nothing here ticks a box or
// sets `resolved`.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acceptReport, unverifiedIds } from "./audit-report.mjs";
import { decisionReader, openRun } from "./commands.mjs";
import { repositoryRoot } from "./git.mjs";
import { Blocked } from "./outcome.mjs";
import { criteriaItems, locateTicket, readTicket, rewriteTicket, statusLine } from "./ticket.mjs";

export function ticketStatus({ ticket }) {
  const repo = repositoryRoot(process.cwd());
  const { path } = locateTicket(repo, ticket, process.cwd());
  const source = readTicket(join(repo, path));
  const { status, form } = statusLine(source);
  return {
    ticket: path,
    status,
    statusForm: form,
    criteria: criteriaItems(source).map(({ id, text, ticked }) => ({ id, text, ticked })),
  };
}

/** The run's recorded report, checked again before it may change anything. */
function recordedReport({ repository, request, reportJson }) {
  if (!existsSync(reportJson)) {
    throw new Blocked("report-missing", `No audit is recorded at ${reportJson}.`);
  }
  const { report } = JSON.parse(readFileSync(reportJson, "utf8"));
  return acceptReport(request, JSON.stringify(report), decisionReader(repository, request));
}

/**
 * The status the audit leaves the ticket in, and which criteria it disproved.
 * An unclear requirement goes back to the user: from `resolved`, and from the
 * queue an agent would pick it up from. A defect alone reopens only `resolved`,
 * since every other status already says the ticket is not done.
 */
function decide(before, criteria) {
  // Closed as not planned, so there is nothing to reopen or correct.
  if (before === "wontfix") return { after: before, failed: [], questions: [] };

  const failed = criteria.filter((c) => c.result === "FAIL").map((c) => c.id);
  const questions = criteria
    .filter((c) => c.ambiguity !== null)
    .map(({ id, ambiguity }) => ({ id, question: ambiguity }));
  let after = before;
  if (questions.length > 0 && ["resolved", "ready-for-agent"].includes(before)) {
    after = "needs-info";
  } else if (failed.length > 0 && before === "resolved") {
    after = "ready-for-agent";
  }
  return { after, failed, questions };
}

/** Criterion IDs are positions, so they hold only while the criteria do. */
function requireAuditedCriteria(source, audited) {
  const current = criteriaItems(source);
  const same =
    current.length === audited.length &&
    audited.every(({ id, text }, i) => current[i].id === id && current[i].text === text);
  if (!same) {
    throw new Blocked(
      "criteria-changed",
      "The ticket's acceptance criteria changed after the audit. Audit it again.",
    );
  }
}

export function reopen({ "run-dir": runDir }) {
  const run = openRun(runDir);
  const report = recordedReport(run);
  const { repository, request } = run;
  const { path } = locateTicket(repository, request.ticket.path, repository);
  const file = join(repository, path);

  const source = readTicket(file);
  const before = statusLine(source).status;
  requireAuditedCriteria(source, request.criteria);
  const { after, failed, questions } = decide(before, report.criteria);
  const unticked = criteriaItems(source)
    .filter(({ id, ticked }) => ticked && failed.includes(id))
    .map(({ id }) => id);

  const next = rewriteTicket(source, { status: after, untick: unticked });
  if (next !== source) writeFileSync(file, next);
  return {
    ticket: path,
    status: { before, after },
    unticked,
    questions,
    verificationBlocked: unverifiedIds(report.criteria),
    changed: next !== source,
  };
}
