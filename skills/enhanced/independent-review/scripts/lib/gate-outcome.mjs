// The completion gate: how a run ends, decided from the ledger, the latest
// audit, the state of the repository and the mandatory checks. Pure: it reads
// only its `facts`, so the same facts always give the same outcome.
import { EXCEPTIONS, STANDING } from "./ledger.mjs";

export const OUTCOME = Object.freeze({
  complete: "COMPLETE",
  warnings: "COMPLETE_WITH_WARNINGS",
  blocked: "BLOCKED",
  failed: "FAILED",
});

const NEXT_ACTION = {
  "no-review": "Run a review round, then ingest it with gate-round.",
  "head-moved": "Review the current HEAD again: commits since the last round are unreviewed.",
  "dirty-tree": "Commit or set aside the listed changes, then close again.",
  "stale-audit": "The requirements changed after the audit. Audit again.",
  "ticket-wontfix": "The ticket is closed as not planned. Nothing here resolves it.",
  ambiguity: "Put each question to the user. The requirement is theirs to settle.",
  "criteria-failed": "Fix the failing criteria and review again, within the round budget.",
  "verification-blocked": "Make the unverified criteria verifiable, then audit again.",
  "blocking-findings": "Fix the blocking findings and review again. With no round left, ask the user.",
  "unapproved-exceptions": "Fix each finding, or ask the user to waive or defer it.",
  "no-quality-gates": "Name the mandatory checks: config qualityGates, or --check on gate-close.",
  "quality-gate-failed": "Fix what the failing check shows, then review again.",
  "quality-gate-unrunnable": "Repair the tooling so the check runs, then close again.",
};

/**
 * @param facts {
 *   rounds, latest: {targetSha, criteria: [{id, result}], ambiguities} | null,
 *   head, dirty: [paths], stale: [what moved], ticketStatus,
 *   findings: ledger findings, roundsLeft,
 *   checks: {requested, results: [{command, status, exitCode}], skipped}
 * }
 */
export function decide(facts) {
  const reasons = [];
  const block = (reason, message, details = []) => reasons.push({ reason, message, details });
  const { latest, findings } = facts;

  if (!latest) {
    block("no-review", "No review round has been recorded, so nothing is verified.");
  } else {
    if (facts.head !== latest.targetSha) {
      block(
        "head-moved",
        `HEAD is ${facts.head}, but the last round reviewed ${latest.targetSha}.`,
      );
    }
    if (facts.dirty.length > 0) {
      block("dirty-tree", "Uncommitted changes sit outside the ticket and the reports.", facts.dirty);
    }
    if (facts.stale.length > 0) {
      block("stale-audit", "The requirements moved after the last audit.", facts.stale);
    }
    if (facts.ticketStatus === "wontfix") {
      block("ticket-wontfix", "The ticket was closed as not planned.");
    }
    if (latest.ambiguities.length > 0) {
      block("ambiguity", "A criterion is unclear, so it cannot be judged.", latest.ambiguities);
    }
    const of = (result) => latest.criteria.filter((c) => c.result === result).map((c) => c.id);
    if (of("FAIL").length > 0) {
      block("criteria-failed", "A criterion fails in the latest audit.", of("FAIL"));
    }
    if (of("UNVERIFIED").length > 0) {
      block("verification-blocked", "A criterion could not be verified.", of("UNVERIFIED"));
    }
  }

  const standing = findings.filter((f) => STANDING.includes(f.state));
  const describe = (f) => `${f.key} ${f.state}`;
  const blocking = standing.filter((f) => f.blocking);
  if (blocking.length > 0) {
    block(
      "blocking-findings",
      facts.roundsLeft > 0
        ? "Blocking findings are unresolved."
        : "Blocking findings are unresolved and no review round is left.",
      blocking.map(describe),
    );
  }
  const minor = standing.filter((f) => !f.blocking);
  if (minor.length > 0) {
    block("unapproved-exceptions", "Findings stand that no one fixed, waived or deferred.", minor.map(describe));
  }

  // Checks run only for work that would otherwise be done.
  const { checks } = facts;
  if (reasons.length === 0) {
    if (checks.requested === 0) {
      block("no-quality-gates", "No mandatory check is configured or named, so none passed.");
    }
    const failed = checks.results.filter((r) => r.status === "failed");
    if (failed.length > 0) {
      block(
        "quality-gate-failed",
        "A mandatory check fails.",
        failed.map((r) => `${r.command} (exit ${r.exitCode})`),
      );
    }
  }
  const unrunnable = checks.results.filter((r) => r.status === "unrunnable");
  if (unrunnable.length > 0) {
    block(
      "quality-gate-unrunnable",
      "A mandatory check could not run to a verdict.",
      unrunnable.map((r) => r.command),
    );
  }

  let outcome = OUTCOME.complete;
  if (unrunnable.length > 0) outcome = OUTCOME.failed;
  else if (reasons.length > 0) outcome = OUTCOME.blocked;
  else if (findings.some((f) => EXCEPTIONS.includes(f.state))) outcome = OUTCOME.warnings;

  return {
    outcome,
    reasons,
    nextAction:
      outcome === OUTCOME.complete || outcome === OUTCOME.warnings
        ? "Commit the ticket and the reports. Nothing here merges."
        : NEXT_ACTION[reasons[0].reason],
  };
}

/** Only these outcomes may resolve a ticket. */
export const resolves = (outcome) => outcome === OUTCOME.complete || outcome === OUTCOME.warnings;
