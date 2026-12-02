// A ticket's gate ledger: every finding the reviews raised with where it stands
// in its lifecycle, the rounds spent, and the approvals the user gave. Only the
// CLI writes it. It sits in the reviews area, so it is committed with the reports
// it describes. A receipt kept in the git directory notices a hand edit.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { withLock, writeAtomically } from "./files.mjs";
import { gitDirectory } from "./git.mjs";
import { Blocked } from "./outcome.mjs";
import { jsonText, sha256 } from "./run.mjs";
import { schemaErrors } from "./schema.mjs";

export const STATE = Object.freeze({
  open: "OPEN",
  accepted: "ACCEPTED",
  fixed: "FIXED_PENDING_VERIFICATION",
  verified: "VERIFIED",
  disputed: "DISPUTED",
  waived: "WAIVED",
  deferred: "DEFERRED",
  tracked: "TRACKED",
  retracted: "RETRACTED",
});

/** Findings still standing: a reviewer may be asked about them. */
export const STANDING = [STATE.open, STATE.accepted, STATE.fixed, STATE.disputed, STATE.deferred];
/** Findings the user approved to stay as they are. */
export const EXCEPTIONS = [STATE.waived, STATE.tracked];

export const DEFAULT_ROUND_BUDGET = 3;

export const ledgerPath = (repo, located) =>
  join(repo, located.featureDir, "reviews", located.id, "gate.json");

const feature = (located) => basename(located.featureDir);

/** Where the CLI keeps the hash of the ledger it last wrote. */
const receiptPath = (repo, located) =>
  join(gitDirectory(repo), "enhanced-gate", `${feature(located)}-${located.id}.sha256`);

export const lockPath = (repo, located) =>
  join(gitDirectory(repo), `enhanced-gate-${feature(located)}-${located.id}.lock`);

export function newLedger(located, roundBudget) {
  return {
    schemaVersion: 1,
    ticket: located.path,
    roundBudget,
    extraRounds: 0,
    rounds: [],
    findings: [],
    approvals: [],
    closed: null,
  };
}

/** The ledger on disk, or null when the ticket has none. */
export function readLedger(repo, located) {
  const path = ledgerPath(repo, located);
  if (!existsSync(path)) {
    // A ledger this clone wrote and that is gone was deleted, which would reset the rounds.
    if (existsSync(receiptPath(repo, located))) {
      throw new Blocked(
        "ledger-untrusted",
        `${path} is missing, but this CLI wrote it before. Deleting it would reset the review ` +
          "rounds, so no gate decision rests on a new one. Restore it, or the user deletes the receipt.",
        [receiptPath(repo, located)],
      );
    }
    return null;
  }
  const text = readFileSync(path, "utf8");
  const damaged = (details) =>
    new Blocked("ledger-invalid", `${path} is not a gate ledger this CLI wrote.`, details);
  let ledger;
  try {
    ledger = JSON.parse(text);
  } catch (error) {
    throw damaged([error.message]);
  }
  const errors = schemaErrors("gate-ledger", ledger);
  if (errors.length > 0) throw damaged(errors);
  if (ledger.ticket !== located.path) throw damaged([`it is the ledger of ${ledger.ticket}`]);
  const receipt = receiptPath(repo, located);
  // A clone that never wrote the ledger has no receipt and trusts what it was given.
  if (existsSync(receipt) && readFileSync(receipt, "utf8") !== sha256(text)) {
    throw new Blocked(
      "ledger-untrusted",
      `${path} is not the ledger this CLI last wrote, so no gate decision rests on it. ` +
        "If the user changed it on purpose, deleting the receipt makes this clone trust the file.",
      [receipt],
    );
  }
  return ledger;
}

export function writeLedger(repo, located, ledger) {
  const path = ledgerPath(repo, located);
  const text = jsonText(ledger);
  mkdirSync(dirname(path), { recursive: true });
  mkdirSync(dirname(receiptPath(repo, located)), { recursive: true });
  writeAtomically(path, text);
  writeAtomically(receiptPath(repo, located), sha256(text));
}

export const findingByKey = (ledger, key) => ledger.findings.find((f) => f.key === key);

/** A finding a review of this kind is asked about again, in the shape a request carries. */
export function previousFindings(ledger, { operation, axis }) {
  if (!ledger) return [];
  return ledger.findings
    .filter((f) => f.operation === operation && f.axis === axis && STANDING.includes(f.state))
    .map(({ key, id, state, criterionId, location, citation, evidence, remedy, fixCommit, note }) => ({
      key,
      id,
      state,
      criterionId,
      location,
      citation,
      evidence,
      remedy,
      fixCommit,
      note,
    }));
}

export const roundsAllowed = (ledger) => ledger.roundBudget + ledger.extraRounds;

/** The rounds of the current budget: those taken since the ticket was last reopened. */
export const roundsSpent = (ledger) => ledger.rounds.length - (ledger.budgetFrom ?? 0);

/**
 * A ticket reopened from `resolved` starts a new budget. Its earlier rounds and
 * findings stay on record, but they no longer count against the budget, and an
 * extension the user approved for the earlier run does not carry over.
 */
export function freshBudget(repo, located) {
  return withLock(lockPath(repo, located), "gate-locked", () => {
    const ledger = readLedger(repo, located);
    if (!ledger) return false;
    ledger.budgetFrom = ledger.rounds.length;
    ledger.extraRounds = 0;
    writeLedger(repo, located, ledger);
    return true;
  });
}

export function moveFinding(finding, state, by, detail = "") {
  finding.history.push({ state, at: new Date().toISOString(), by, detail });
  finding.state = state;
}
