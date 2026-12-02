// The bounded review loop and its completion gate. The ledger of a ticket holds
// the rounds spent and every finding's place in its lifecycle. These commands
// are the only way a finding changes state, and the only way a ticket becomes
// `resolved`:
//
//   gate-round        takes in the recorded reviews of one round, applies the
//                     reviewers' verdicts and adds their new findings
//   gate-disposition  the implementer's answer to a finding
//   gate-approve      the user's waiver, deferral or round extension
//   gate-status       read only
//   gate-close        runs the mandatory checks, decides the outcome, and only
//                     on COMPLETE or COMPLETE_WITH_WARNINGS resolves the ticket
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "./config.mjs";
import { withLock, writeAtomically } from "./files.mjs";
import { gitDirectory, isAncestor, pinHead, repositoryRoot, resolveCommit, uncommittedPaths } from "./git.mjs";
import { OUTCOME, decide, resolves } from "./gate-outcome.mjs";
import {
  STATE,
  STANDING,
  EXCEPTIONS,
  DEFAULT_ROUND_BUDGET,
  findingByKey,
  lockPath,
  moveFinding,
  newLedger,
  previousFindings,
  readLedger,
  roundsAllowed,
  roundsSpent,
  writeLedger,
} from "./ledger.mjs";
import { Blocked, UsageError } from "./outcome.mjs";
import { runProcess } from "./process.mjs";
import { recordedReport } from "./record.mjs";
import { jsonText, openReview, openRun, sha256 } from "./run.mjs";
import { SECRET_REASON, assertNoSecrets } from "./secrets.mjs";
import { criteriaItems, locateTicket, readTicket, rewriteTicket, statusLine } from "./ticket.mjs";

const now = () => new Date().toISOString();
const CHECK_TIMEOUT_MS = 30 * 60 * 1000;
const OUTPUT_TAIL = 2000;

export function where(ticket) {
  const repo = repositoryRoot(process.cwd());
  return { repo, located: locateTicket(repo, ticket, process.cwd()) };
}

/** Runs `work` on the ticket's ledger under its lock. A refusal saves nothing. */
function withLedger({ ticket, create = false }, work) {
  const { repo, located } = where(ticket);
  return withLock(lockPath(repo, located), "gate-locked", async () => {
    let ledger = readLedger(repo, located);
    if (!ledger) {
      if (!create) {
        throw new Blocked("no-ledger", `${located.path} has no recorded review round yet.`);
      }
      ledger = newLedger(located, loadConfig(repo).roundBudget ?? DEFAULT_ROUND_BUDGET);
    }
    const result = await work({ repo, located, ledger });
    writeLedger(repo, located, ledger);
    return result;
  });
}

const summaryOf = (f) => ({
  key: f.key,
  id: f.id,
  state: f.state,
  blocking: f.blocking,
  severity: f.severity,
  location: f.location,
});

/**
 * What the implementer still owes a finding: an answer to a reviewer's new or
 * returned finding, or the fix of an accepted one.
 */
export function awaiting(finding) {
  if (finding.state === STATE.accepted) return "fix";
  const last = finding.history.at(-1);
  return finding.state === STATE.open && last.by === "reviewer" ? "disposition" : null;
}

export const roundsLeft = (ledger) => Math.max(0, roundsAllowed(ledger) - roundsSpent(ledger));

/** A review run whose every review is recorded, with each report read back and checked. */
function recordedRun(repo, runDir, operation, reviewCount) {
  const run = openRun(runDir);
  if (run.repository !== repo) {
    throw new Blocked("wrong-repository", `${runDir} was prepared in another repository.`);
  }
  const reviews = run.reviewIds.map((reviewId) => openReview(run, reviewId));
  if (reviews.some(({ request }) => request.operation !== operation)) {
    throw new Blocked("wrong-operation", `${runDir} is not a ${operation} run.`);
  }
  if (reviews.length !== reviewCount) {
    throw new Blocked(
      "wrong-review-count",
      `A round takes a run of ${reviewCount} ${operation} review${reviewCount === 1 ? "" : "s"}, ` +
        `and ${runDir} has ${reviews.length}.`,
    );
  }
  return {
    runId: reviews[0].request.runId,
    reviews: reviews.map((review) => ({ review, report: recordedReport(review) })),
  };
}

const locationText = (location) =>
  typeof location === "string" ? location : location.line ? `${location.path}:${location.line}` : location.path;

const signature = (list) =>
  list
    .map((p) => `${p.key}|${p.state}|${p.fixCommit}`)
    .sort()
    .join("\n");

export function gateRound({ ticket, audit, change }) {
  return withLedger({ ticket, create: true }, ({ repo, located, ledger }) => {
    const { branch, targetSha } = pinHead(repo);
    const auditRun = recordedRun(repo, audit, "acceptance-audit", 1);
    const changeRun = change ? recordedRun(repo, change, "change-review", 2) : null;
    const entries = [...auditRun.reviews, ...(changeRun?.reviews ?? [])];

    for (const { review } of entries) {
      const { request } = review;
      if (request.ticket.path !== located.path) {
        throw new Blocked("wrong-ticket", `${request.reviewId} reviewed ${request.ticket.path}.`);
      }
      if (request.targetSha !== targetSha || request.branch !== branch) {
        throw new Blocked(
          "head-moved",
          "HEAD is not what this round reviewed, so its verdicts say nothing about it.",
          [`HEAD is ${targetSha} on ${branch}`, `${request.reviewId} reviewed ${request.targetSha} on ${request.branch}`],
        );
      }
      const expected = previousFindings(ledger, request);
      if (signature(expected) !== signature(request.previousFindings ?? [])) {
        throw new Blocked(
          "ledger-moved",
          "The ledger changed after this review was prepared, so it did not rule on every " +
            "standing finding. Prepare the review again.",
        );
      }
    }
    const askedOfChange = ["standards", "spec"].some(
      (axis) => previousFindings(ledger, { operation: "change-review", axis }).length > 0,
    );
    if (askedOfChange && !changeRun) {
      throw new Blocked(
        "change-review-missing",
        "Change review findings stand, and only a change review can rule on them. Pass --change.",
      );
    }
    const previous = ledger.rounds.at(-1);
    // Code changed since the last review is a remediation diff, which only a change review judges.
    // Only a round of the current budget counts: a reopen starts a new one, and the audit-first
    // repair it prescribes has no change diff, however far HEAD moved since the old budget.
    const lastInBudget = ledger.rounds.slice(ledger.budgetFrom ?? 0).at(-1);
    if (lastInBudget && lastInBudget.targetSha !== targetSha && !changeRun) {
      throw new Blocked(
        "change-review-missing",
        `HEAD moved on from ${lastInBudget.targetSha}, so the new commits need a change review. ` +
          "Pass --change.",
      );
    }
    const { request: auditRequest } = auditRun.reviews[0].review;
    const runIds = [auditRun.runId, changeRun?.runId].filter(Boolean);
    const taken = (r) => [r.audit.runId, r.change?.runId].some((id) => id && runIds.includes(id));
    if (ledger.rounds.some(taken)) {
      throw new Blocked("round-already-ingested", "A run of this round is already in the ledger.");
    }
    if (previous && !isAncestor(repo, previous.targetSha, targetSha)) {
      throw new Blocked(
        "not-a-descendant",
        `HEAD ${targetSha} does not descend from the last round's ${previous.targetSha}.`,
      );
    }
    if (roundsLeft(ledger) === 0) {
      throw new Blocked(
        "round-budget-exhausted",
        `All ${roundsAllowed(ledger)} review rounds are spent. Only the user can approve another.`,
      );
    }
    // The requirements as they are now must still be what the audit judged.
    const ticketText = readTicket(join(repo, located.path));
    const criteriaSha256 = sha256(JSON.stringify(auditRequest.criteria));
    const current = criteriaItems(ticketText).map(({ id, text }) => ({ id, text }));
    const specFile = join(repo, located.specPath);
    const specSha256 = existsSync(specFile) ? sha256(readFileSync(specFile)) : null;
    if (
      sha256(JSON.stringify(current)) !== criteriaSha256 ||
      specSha256 !== (auditRequest.spec?.sha256 ?? null)
    ) {
      throw new Blocked("stale-audit", "The ticket's criteria or the spec changed after the audit.");
    }

    const round = ledger.rounds.length + 1;
    const applied = { verified: [], notFixed: [], retracted: [] };
    for (const { review, report } of entries) {
      for (const { key, verdict, evidence } of report.verifications ?? []) {
        const finding = findingByKey(ledger, key);
        if (verdict === "VERIFIED") {
          moveFinding(finding, STATE.verified, "reviewer", evidence);
          applied.verified.push(key);
        } else if (verdict === "RETRACTED") {
          moveFinding(finding, STATE.retracted, "reviewer", evidence);
          applied.retracted.push(key);
        } else {
          // Still wrong: back to the implementer, with the fix on record.
          if (finding.state === STATE.fixed) finding.fixCommit = null;
          moveFinding(finding, STATE.open, "reviewer", `not fixed: ${evidence}`);
          applied.notFixed.push(key);
        }
      }
      for (const f of report.findings) {
        ledger.findings.push({
          key: `${round}.${f.id}`,
          id: f.id,
          operation: review.request.operation,
          axis: review.request.axis,
          round,
          reviewedSha: targetSha,
          state: STATE.open,
          severity: f.severity,
          blocking: f.blocking,
          criterionId: f.criterionId ?? null,
          location: locationText(f.location),
          citation: f.citation,
          evidence: f.evidence,
          remedy: f.remedy,
          fixCommit: null,
          note: null,
          history: [{ state: STATE.open, at: now(), by: "reviewer", detail: `round ${round}` }],
        });
      }
    }
    const auditReport = auditRun.reviews[0].report;
    ledger.rounds.push({
      round,
      branch,
      targetSha,
      criteriaSha256,
      specSha256,
      audit: {
        runId: auditRun.runId,
        reviewId: auditRequest.reviewId,
        criteria: auditReport.criteria.map(({ id, result }) => ({ id, result })),
        ambiguities: auditReport.criteria
          .filter((c) => c.ambiguity !== null)
          .map((c) => `${c.id}: ${c.ambiguity}`),
      },
      change: changeRun
        ? { runId: changeRun.runId, baseSha: changeRun.reviews[0].review.request.baseSha }
        : null,
      ingestedAt: now(),
    });
    ledger.closed = null;

    return {
      round,
      roundsAllowed: roundsAllowed(ledger),
      roundsLeft: roundsLeft(ledger),
      targetSha,
      ...applied,
      newFindings: ledger.findings.filter((f) => f.round === round).map(summaryOf),
      standing: ledger.findings.filter((f) => STANDING.includes(f.state)).map(summaryOf),
    };
  });
}

// Where each of the implementer's answers may start, and where it leads.
const DISPOSITIONS = {
  accepted: { from: [STATE.open, STATE.disputed, STATE.deferred], to: STATE.accepted },
  fixed: { from: [STATE.accepted], to: STATE.fixed },
  disputed: { from: [STATE.open], to: STATE.disputed, needs: "evidence" },
  deferred: { from: [STATE.open], to: STATE.deferred, needs: "follow-up" },
  escalated: { from: [STATE.open], to: STATE.open, needs: "question" },
};

function requireWords(options, name, why) {
  const value = options[name]?.trim();
  if (!value) throw new UsageError(`${why} needs --${name}`);
  return value;
}

export function gateDisposition({ ticket, finding: key, as, ...options }) {
  if (!Object.hasOwn(DISPOSITIONS, as ?? "")) {
    throw new UsageError(`--as is one of: ${Object.keys(DISPOSITIONS).join(", ")}`);
  }
  const rule = DISPOSITIONS[as];
  return withLedger({ ticket }, ({ repo, ledger }) => {
    const finding = findingByKey(ledger, key);
    if (!finding) throw new Blocked("unknown-finding", `The ledger has no finding ${key}.`);
    if (!rule.from.includes(finding.state)) {
      throw new Blocked(
        "illegal-transition",
        `${key} is ${finding.state}, and "${as}" applies only to ${rule.from.join(" or ")}.`,
      );
    }
    let note = rule.needs ? requireWords(options, rule.needs, as) : null;
    let detail = note ?? "";
    if (as === "fixed") {
      const sha = resolveCommit(repo, requireWords(options, "commit", as));
      const { targetSha: head } = pinHead(repo);
      // The fix answers the latest review, so a fix already judged cannot be offered again.
      const reviewed = ledger.rounds.at(-1).targetSha;
      if (sha === reviewed || !isAncestor(repo, reviewed, sha) || !isAncestor(repo, sha, head)) {
        throw new Blocked(
          "fix-not-after-review",
          `${sha} is not a commit made after ${reviewed}, the latest review, and on this branch, ` +
            "so it cannot be the fix for a finding that review left standing.",
        );
      }
      finding.fixCommit = sha;
      detail = sha;
      note = finding.note;
    }
    if (as === "accepted") note = finding.note;
    if (note !== null) assertNoSecrets(note);
    finding.note = note;
    moveFinding(finding, rule.to, "implementer", `${as}${detail ? `: ${detail}` : ""}`);
    return summaryOf(finding);
  });
}

const APPROVAL_KINDS = ["waiver", "deferral", "extension"];

/**
 * Records what the user approved, in their own words. Only the user approves a
 * waiver, a deferral or another round. The CLI cannot see who runs it, so the
 * words are kept as evidence, and only a user-invoked skill is told to ask.
 */
export function gateApprove({ ticket, kind, finding: key, statement, "follow-up": followUp, rounds }) {
  if (!APPROVAL_KINDS.includes(kind ?? "")) {
    throw new UsageError(`--kind is one of: ${APPROVAL_KINDS.join(", ")}`);
  }
  const words = requireWords({ statement }, "statement", "an approval, which quotes the user's own words,");
  assertNoSecrets(words);
  return withLedger({ ticket }, ({ ledger }) => {
    const approval = { kind, finding: null, statement: words, followUp: null, rounds: null, approvedAt: now() };
    if (kind === "extension") {
      if (!/^[1-3]$/.test(rounds ?? "")) throw new UsageError("an extension needs --rounds, 1 to 3");
      approval.rounds = Number(rounds);
      ledger.extraRounds += approval.rounds;
    } else {
      if (!key) throw new UsageError(`a ${kind} needs --finding`);
      const finding = findingByKey(ledger, key);
      if (!finding) throw new Blocked("unknown-finding", `The ledger has no finding ${key}.`);
      const from = kind === "waiver" ? STATE.disputed : STATE.deferred;
      if (finding.state !== from) {
        throw new Blocked(
          "illegal-transition",
          `A ${kind} applies to a ${from} finding, and ${key} is ${finding.state}.`,
        );
      }
      if (finding.blocking) {
        throw new Blocked(
          "blocking-not-waivable",
          `${key} blocks, and a blocking finding is neither waived nor deferred. Have the ` +
            "reviewer retract it with evidence in a new round, or change the requirement in the " +
            "spec or an ADR and audit again.",
        );
      }
      approval.finding = key;
      if (kind === "deferral") {
        approval.followUp = requireWords({ "follow-up": followUp }, "follow-up", "a deferral");
        assertNoSecrets(approval.followUp);
      }
      finding.note = approval.followUp ?? finding.note;
      moveFinding(finding, kind === "waiver" ? STATE.waived : STATE.tracked, "user", words);
    }
    ledger.approvals.push(approval);
    return { approval, roundsAllowed: roundsAllowed(ledger), roundsLeft: roundsLeft(ledger) };
  });
}

export function gateStatus({ ticket }) {
  const { repo, located } = where(ticket);
  const ledger = readLedger(repo, located);
  if (!ledger) {
    const budget = loadConfig(repo).roundBudget ?? DEFAULT_ROUND_BUDGET;
    return { ticket: located.path, rounds: 0, roundsTotal: 0, roundsAllowed: budget, roundsLeft: budget, findings: [], approvals: [], closed: null };
  }
  return {
    ticket: located.path,
    rounds: roundsSpent(ledger),
    roundsTotal: ledger.rounds.length,
    roundsAllowed: roundsAllowed(ledger),
    roundsLeft: roundsLeft(ledger),
    lastTargetSha: ledger.rounds.at(-1)?.targetSha ?? null,
    findings: ledger.findings.map((f) => ({
      ...summaryOf(f),
      criterionId: f.criterionId,
      citation: f.citation,
      evidence: f.evidence,
      remedy: f.remedy,
      fixCommit: f.fixCommit,
      note: f.note,
      awaiting: awaiting(f),
    })),
    approvals: ledger.approvals,
    closed: ledger.closed,
  };
}

/** One mandatory check, run by the CLI itself so its verdict is not a claim. */
export async function runCheck(repo, command) {
  const result = await runProcess(["sh", "-c", command], { cwd: repo, timeoutMs: CHECK_TIMEOUT_MS });
  const tail = (result.stdout + result.stderr).trim().slice(-OUTPUT_TAIL);
  let status = result.status === 0 ? "passed" : "failed";
  if (result.error || result.timedOut || result.overflowed || result.signal) status = "unrunnable";
  const output = (() => {
    try {
      assertNoSecrets(tail);
      return tail;
    } catch (error) {
      if (error.reason === SECRET_REASON) return "(output withheld: it held a credential)";
      throw error;
    }
  })();
  return { command, status, exitCode: result.status, output };
}

const FRESH_REASON = "stale-audit";

/** What of the audited requirements changed since the latest round. */
function movedRequirements(repo, located, round, ticketText) {
  const moved = [];
  const current = criteriaItems(ticketText).map(({ id, text }) => ({ id, text }));
  if (sha256(JSON.stringify(current)) !== round.criteriaSha256) moved.push(`${located.path}: its criteria changed`);
  const specFile = join(repo, located.specPath);
  const specSha256 = existsSync(specFile) ? sha256(readFileSync(specFile)) : null;
  if (specSha256 !== round.specSha256) moved.push(`${located.specPath} changed`);
  return moved;
}

/** Sets the ticket to resolved and ticks what the last audit found PASS, under the tracker lock. */
function resolveTicket(repo, located, round) {
  const file = join(repo, located.path);
  const passed = round.audit.criteria.filter((c) => c.result === "PASS").map((c) => c.id);
  return withLock(join(gitDirectory(repo), "enhanced-tracker.lock"), "tracker-locked", () => {
    const source = readTicket(file);
    // Under the lock, with the criteria and spec as the last audit judged them.
    const moved = movedRequirements(repo, located, round, source);
    if (moved.length > 0) {
      throw new Blocked(FRESH_REASON, "The requirements moved while closing. No ticket was changed.", moved);
    }
    // Last look, under the lock and before the write: only the user closes a ticket as not planned.
    if (statusLine(source).status === "wontfix") {
      throw new Blocked("ticket-wontfix", "The ticket was closed as not planned while closing. No ticket was changed.");
    }
    const ticked = criteriaItems(source)
      .filter((c) => !c.ticked && passed.includes(c.id))
      .map((c) => c.id);
    const next = rewriteTicket(source, { status: "resolved", tick: passed });
    if (next !== source) writeAtomically(file, next);
    return { after: "resolved", ticked };
  });
}

/** The run summary: outcome, rounds, unresolved IDs, approved exceptions, gates, final HEAD, ticket state, next action. */
function buildSummary({ ledger, located, outcome, reasons, nextAction, facts, ticketState, head }) {
  return {
    schemaVersion: 1,
    ticket: located.path,
    outcome,
    reasons,
    rounds: {
      used: roundsSpent(ledger),
      allowed: roundsAllowed(ledger),
      left: roundsLeft(ledger),
      list: ledger.rounds.map((r) => ({
        round: r.round,
        targetSha: r.targetSha,
        auditRunId: r.audit.runId,
        changeRunId: r.change?.runId ?? null,
      })),
    },
    unresolved: ledger.findings.filter((f) => STANDING.includes(f.state)).map(summaryOf),
    approvedExceptions: ledger.findings
      .filter((f) => EXCEPTIONS.includes(f.state))
      .map((f) => ({ ...summaryOf(f), followUp: f.state === STATE.tracked ? f.note : null })),
    approvals: ledger.approvals,
    gates: facts.checks.results,
    finalHead: head,
    ticketState,
    nextAction,
    closedAt: now(),
  };
}

export function gateClose({ ticket, check = [] }) {
  return withLedger({ ticket }, async ({ repo, located, ledger }) => {
    const config = loadConfig(repo);
    const ticketFile = join(repo, located.path);
    const latestRound = ledger.rounds.at(-1) ?? null;
    // What the reviewed code, requirements and ticket status are right now. Read again after the checks.
    const treeNow = () => ({
      ticketStatus: statusLine(readTicket(ticketFile)).status,
      head: pinHead(repo).targetSha,
      dirty: uncommittedPaths(repo).filter((p) => p !== located.path && p !== located.specPath),
      stale: latestRound ? movedRequirements(repo, located, latestRound, readTicket(ticketFile)) : [],
    });
    const { head: reviewedHead, dirty, stale, ticketStatus } = treeNow();
    const commands = [...new Set([...(config.qualityGates ?? []), ...check])];

    const facts = {
      latest: latestRound && { targetSha: latestRound.targetSha, ...latestRound.audit },
      head: reviewedHead,
      dirty,
      stale,
      ticketStatus,
      findings: ledger.findings,
      roundsLeft: roundsLeft(ledger),
      checks: { requested: commands.length, results: [] },
    };
    // The checks need a tree that is the reviewed code, and work nothing else blocks.
    if (decide(facts).reasons.length === 0) {
      for (const command of commands) facts.checks.results.push(await runCheck(repo, command));
      // A check is a command: it can edit source, commit, or touch the ticket. The verdict
      // must be about the tree that was reviewed, so decide again over the tree as it is now.
      Object.assign(facts, treeNow());
    }
    const head = facts.head;
    const { outcome, reasons, nextAction } = decide(facts);

    const ticketState = { path: located.path, before: facts.ticketStatus, after: facts.ticketStatus, ticked: [] };
    if (resolves(outcome)) Object.assign(ticketState, await resolveTicket(repo, located, latestRound));

    const summary = buildSummary({ ledger, located, outcome, reasons, nextAction, facts, ticketState, head });
    const directory = dirname(join(repo, located.featureDir, "reviews", located.id, "gate.json"));
    writeAtomically(join(directory, "summary.json"), jsonText(summary));
    writeAtomically(join(directory, "summary.md"), renderSummary(summary));
    ledger.closed = { outcome, at: summary.closedAt, finalHead: head };
    return {
      outcome,
      reasons,
      nextAction,
      rounds: summary.rounds.used,
      roundsLeft: summary.rounds.left,
      unresolved: summary.unresolved.map((f) => f.key),
      approvedExceptions: summary.approvedExceptions.map((f) => f.key),
      gates: facts.checks.results.map(({ command, status, exitCode }) => ({ command, status, exitCode })),
      finalHead: head,
      ticket: ticketState,
      summaryJson: join(directory, "summary.json"),
      summaryMarkdown: join(directory, "summary.md"),
    };
  });
}

export const oneLine = (text) => String(text).replace(/\s+/g, " ").trim().replaceAll("<", "&lt;");

function renderSummary(s) {
  const bullets = (items, show) => (items.length === 0 ? ["- none"] : items.map((i) => `- ${show(i)}`));
  return [
    `# Review gate: ${s.outcome}`,
    "",
    `- Ticket: ${oneLine(s.ticket)} (${s.ticketState.before} to ${s.ticketState.after})`,
    `- Final HEAD: ${s.finalHead}`,
    `- Rounds: ${s.rounds.used} of ${s.rounds.allowed}`,
    `- Next action: ${oneLine(s.nextAction)}`,
    "",
    "## Reasons",
    ...bullets(s.reasons, (r) => `${r.reason}: ${oneLine(r.message)} ${r.details.map(oneLine).join("; ")}`),
    "",
    "## Unresolved findings",
    ...bullets(s.unresolved, (f) => `${f.key} ${f.state}${f.blocking ? ", blocking" : ""} at ${oneLine(f.location)}`),
    "",
    "## Approved exceptions",
    ...bullets(s.approvedExceptions, (f) => `${f.key} ${f.state}${f.followUp ? `, follow-up ${oneLine(f.followUp)}` : ""}`),
    "",
    "## Approvals",
    ...bullets(s.approvals, (a) => `${a.kind}${a.finding ? ` ${a.finding}` : ""}: "${oneLine(a.statement)}"`),
    "",
    "## Quality gates",
    ...bullets(s.gates, (g) => `${oneLine(g.command)}: ${g.status}`),
    "",
  ].join("\n");
}
