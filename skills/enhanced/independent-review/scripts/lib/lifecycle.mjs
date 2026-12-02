// The native ticket lifecycle: reading a ticket's status and checkboxes, and
// turning a recorded audit into the only changes reopen mode may make. It can
// untick a box and take a ticket out of `resolved`. Nothing here ticks a box or
// sets `resolved`.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unverifiedIds } from "./audit-report.mjs";
import { withLock, writeAtomically } from "./files.mjs";
import { gitDirectory, pinHead, repositoryRoot } from "./git.mjs";
import { freshBudget } from "./ledger.mjs";
import { Blocked } from "./outcome.mjs";
import { recordedReport } from "./record.mjs";
import { openReview, openRun, sha256 } from "./run.mjs";
import {
  STATUS,
  criteriaItems,
  locateTicket,
  readTicket,
  rewriteTicket,
  statusLine,
} from "./ticket.mjs";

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

export const distinct = (values) => [...new Set(values)];

/**
 * The status the audit leaves the ticket in, and which criteria it disproved.
 * An unclear requirement goes back to the user, whatever stage the ticket is at.
 * A defect alone reopens only `resolved`, since every other status already says
 * the ticket is not done.
 */
export function decide(before, criteria) {
  // Closed as not planned, so there is nothing to reopen or correct.
  if (before === STATUS.wontfix) return { after: before, failed: [], questions: [] };

  const failed = distinct(criteria.filter((c) => c.result === "FAIL").map((c) => c.id));
  const questions = criteria
    .filter((c) => c.ambiguity !== null)
    .map(({ id, ambiguity }) => ({ id, question: ambiguity }));
  let after = before;
  if (questions.length > 0) {
    after = STATUS.needsInfo;
  } else if (failed.length > 0 && before === STATUS.resolved) {
    after = STATUS.readyForAgent;
  }
  return { after, failed, questions };
}

/** What happened to a pinned document, given its bytes now, or null for none. */
export function documentChange(path, pinned, bytes) {
  if (pinned === null) return bytes === null ? [] : [`${path} was added`];
  if (bytes === null) return [`${path} was removed`];
  return sha256(bytes) === pinned.sha256 ? [] : [`${path} changed`];
}

/**
 * The audit judged one pinned state: a branch at a SHA, and the bytes of the
 * ticket and spec. Nothing is changed once any of them has moved on.
 */
function requireFresh(repository, request, { specPath }, ticketSource) {
  const moved = [];
  const { branch, targetSha } = pinHead(repository);
  if (branch !== request.branch || targetSha !== request.targetSha) {
    moved.push(
      `HEAD is ${targetSha} on ${branch}, but the audit pinned ` +
        `${request.targetSha} on ${request.branch}`,
    );
  }
  const spec = join(repository, specPath);
  moved.push(
    ...documentChange(request.ticket.path, request.ticket, ticketSource),
    ...documentChange(specPath, request.spec, existsSync(spec) ? readFileSync(spec) : null),
  );
  if (moved.length > 0) {
    throw new Blocked(
      "stale-audit",
      "The code or requirements moved after the audit, so its results are void. " +
        "No ticket was changed. Audit again.",
      moved,
    );
  }
}

/**
 * The only way a ticket is written. `change` turns its text into the new text.
 * One ticket write happens at a time in a working tree, and under that lock the
 * pins of every request are checked immediately before the write. `beforeWrite`
 * runs once the change is known and before the write. Resolves with whether the
 * ticket changed.
 */
function changeTicket(repository, requests, ticket, change, beforeWrite = async () => {}) {
  const lock = join(gitDirectory(repository), "enhanced-tracker.lock");
  return withLock(lock, "tracker-locked", async () => {
    const file = join(repository, ticket.path);
    const source = readTicket(file);
    for (const request of requests) requireFresh(repository, request, ticket, source);
    const next = change(source);
    if (next !== source) {
      // First, so a refusal leaves the ticket as it was and a rerun does it again.
      await beforeWrite();
      writeAtomically(file, next);
    }
    return next !== source;
  });
}

export async function reopen({ "run-dir": runDir }) {
  const run = openRun(runDir);
  // All of a run's reviews are applied together, so none is left to act later.
  const reviews = run.reviewIds.map((reviewId) => openReview(run, reviewId));
  if (reviews.some(({ request }) => request.operation !== "acceptance-audit")) {
    throw new Blocked(
      "wrong-operation",
      "This run is not an acceptance audit. Reopen applies an audit and nothing else.",
    );
  }
  // One list, so a FAIL or an ambiguity from any reviewer counts.
  const criteria = reviews.flatMap((review) => recordedReport(review).criteria);
  const { repository } = run;
  const requests = reviews.map(({ request }) => request);
  const ticket = locateTicket(repository, requests[0].ticket.path, repository);

  let applied;
  const changed = await changeTicket(repository, requests, ticket, (source) => {
    const before = statusLine(source).status;
    const { after, failed, questions } = decide(before, criteria);
    const unticked = criteriaItems(source)
      .filter(({ id, ticked }) => ticked && failed.includes(id))
      .map(({ id }) => id);
    applied = { status: { before, after }, unticked, questions };
    return rewriteTicket(source, { status: after, untick: unticked });
  }, async () => {
    // Taken out of `resolved` for a defect: the repair that follows has a new budget.
    if (applied.status.before === STATUS.resolved && applied.status.after === STATUS.readyForAgent) {
      await freshBudget(repository, ticket);
    }
  });
  return {
    ticket: ticket.path,
    ...applied,
    verificationBlocked: distinct(unverifiedIds(criteria)),
    changed,
  };
}
