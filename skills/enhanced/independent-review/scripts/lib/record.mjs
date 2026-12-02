// A review's record, in the feature's reviews area: writing it from an accepted
// report, and reading it back before it may change anything.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { acceptReport, countResults, renderMarkdown, unverifiedIds } from "./audit-report.mjs";
import { acceptChangeReport, countFindings, renderChangeMarkdown } from "./change-report.mjs";
import { acceptSpecReport, countGaps, renderSpecMarkdown } from "./spec-audit-report.mjs";
import { writeAtomically } from "./files.mjs";
import { committedBytes } from "./git.mjs";
import { Blocked } from "./outcome.mjs";
import { jsonText, sha256 } from "./run.mjs";

/** What the audit judged, read back for checking a report's citations. */
function pinnedReader(repository, { spec, targetSha }) {
  const code = (path) => committedBytes(repository, targetSha, path);
  return {
    code,
    // What a superseding decision may be quoted from.
    document(path) {
      // The spec as the user has it, which the tracker may not commit.
      if (path === spec?.path) {
        const bytes = readFileSync(spec.copyPath);
        return sha256(bytes) === spec.sha256 ? bytes.toString("utf8") : null;
      }
      return code(path)?.toString("utf8") ?? null;
    },
  };
}

// Of a subagent's model, all that is known is what was asked for.
const NO_EVIDENCE = { servedModel: null, modelEvidence: "requested-unverified" };

/** A pinned document as the record names it: the run's copy of it is left out. */
function withoutCopyPath(document) {
  if (!document) return null;
  const { copyPath, ...kept } = document;
  return kept;
}

// What differs between the operations: how a report is checked, what the record
// adds to the facts every record carries, how it is shown and counted.
const OPERATIONS = {
  "acceptance-audit": {
    accept: acceptReport,
    render: renderMarkdown,
    count: (report) => countResults(report.criteria),
    facts: (request, report) => ({
      criteria: request.criteria,
      verificationBlocked: unverifiedIds(report.criteria),
    }),
  },
  "change-review": {
    accept: acceptChangeReport,
    render: renderChangeMarkdown,
    count: (report) => countFindings(report.findings),
    facts: ({ baseSha, mergeBase, changedFiles }) => ({ baseSha, mergeBase, changedFiles }),
  },
  "spec-audit": {
    accept: acceptSpecReport,
    render: renderSpecMarkdown,
    count: (report) => countGaps(report.gaps),
    facts: ({ tickets }) => ({ tickets: tickets.map(withoutCopyPath) }),
  },
};

/** Checks a reply, then writes its record. */
export function writeRecord(review, reply, { servedModel, modelEvidence } = NO_EVIDENCE) {
  const { repository, request, files, reportDir, reportJson, attempts } = review;
  const operation = OPERATIONS[request.operation];
  const report = operation.accept(request, reply, pinnedReader(repository, request));
  const record = {
    schemaVersion: 1,
    runId: request.runId,
    reviewId: request.reviewId,
    operation: request.operation,
    axis: request.axis,
    branch: request.branch,
    targetSha: request.targetSha,
    ticket: withoutCopyPath(request.ticket),
    spec: withoutCopyPath(request.spec),
    excludedChanges: request.excludedChanges,
    reviewer: {
      ...request.reviewer,
      selfReportedModel: report.selfReportedModel,
      servedModel,
      // Only a parser that reads the host's own usage data upgrades this.
      modelEvidence,
    },
    ...attempts.current(),
    requestedAt: request.requestedAt,
    recordedAt: new Date().toISOString(),
    ...operation.facts(request, report),
    report,
  };

  mkdirSync(reportDir, { recursive: true });
  const reportMarkdown = join(reportDir, `${request.reviewId}.md`);
  const text = jsonText(record);
  writeAtomically(reportMarkdown, operation.render(record));
  writeAtomically(files.receipt, sha256(text));
  // Last, because the JSON is what says the review is recorded.
  writeAtomically(reportJson, text);

  return {
    reportJson,
    reportMarkdown,
    branch: record.branch,
    targetSha: record.targetSha,
    reviewer: record.reviewer,
    counts: operation.count(report),
  };
}

/** A review's recorded report, checked again before it may change anything. */
export function recordedReport({ repository, request, files, reportJson }) {
  if (!existsSync(reportJson)) {
    throw new Blocked("report-missing", `No audit is recorded at ${reportJson}.`);
  }
  const text = readFileSync(reportJson, "utf8");
  const { report } = JSON.parse(text);
  const { accept } = OPERATIONS[request.operation];
  const accepted = accept(request, JSON.stringify(report), pinnedReader(repository, request));
  // The reviews area is open to anything that can write the repository, so only
  // the very bytes `run` or `record` wrote count.
  if (!existsSync(files.receipt) || readFileSync(files.receipt, "utf8") !== sha256(text)) {
    throw new Blocked(
      "record-untrusted",
      `${reportJson} is not the record this run wrote, so it changes nothing. Audit again.`,
    );
  }
  return accepted;
}
