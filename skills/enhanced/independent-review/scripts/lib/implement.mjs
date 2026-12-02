// The run state of `implement-reviewed`: where one ticket's implementation
// began, the seams and checks the user agreed, and which phase an interrupted
// run is in. The state is a sidecar report beside the ticket's review reports,
// so any session can pick up from it. The phase is a pure function of that
// state, git, the ticket and the gate ledger, so a resume neither repeats work
// that is committed nor skips work that is owed.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withLock, writeAtomically } from "./files.mjs";
import { awaiting, roundsLeft, where } from "./gate.mjs";
import { commitsSince, gitDirectory, isAncestor, pinHead, uncommittedPaths } from "./git.mjs";
import { resolves } from "./gate-outcome.mjs";
import { readLedger } from "./ledger.mjs";
import { Blocked } from "./outcome.mjs";
import { jsonText } from "./run.mjs";
import { schemaErrors } from "./schema.mjs";
import { assertNoSecrets } from "./secrets.mjs";
import { STATUS, readTicket, statusLine } from "./ticket.mjs";

const statePath = (repo, located) => join(repo, located.featureDir, "reviews", located.id, "implement.json");

const PHASE = Object.freeze({
  notBegun: "not-begun",
  implement: "implement",
  uncommitted: "uncommitted",
  review: "review",
  remediate: "remediate",
  close: "close",
  done: "done",
});

const ticketStatusOf = (repo, located) => statusLine(readTicket(join(repo, located.path))).status;

/** The saved state, or null when none was ever begun. */
function readState(repo, located) {
  const path = statePath(repo, located);
  if (!existsSync(path)) return null;
  const damaged = (details) =>
    new Blocked("implement-state-invalid", `${path} is not a run state this CLI wrote.`, details);
  let state;
  try {
    state = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw damaged([error.message]);
  }
  const errors = schemaErrors("implement-state", state);
  if (errors.length > 0) throw damaged(errors);
  if (state.ticket !== located.path) throw damaged([`it is the run state of ${state.ticket}`]);
  return state;
}

/** The ticket and the spec change as the run goes on, and are not implementation. */
const implementationPaths = (repo, located) =>
  uncommittedPaths(repo).filter((path) => path !== located.path && path !== located.specPath);

/** The gate resolved the ticket in its last close. */
const resolvedByGate = (ledger) => Boolean(ledger?.closed && resolves(ledger.closed.outcome));

/**
 * A run the gate resolved and a later reopen took the ticket out of `resolved`.
 * A run begun after that reopen has taken no round yet, so it is not this one.
 */
const finished = (state, ledger, ticketStatus) =>
  resolvedByGate(ledger) && ticketStatus !== STATUS.resolved && ledger.rounds.length > state.roundsBefore;

/**
 * Where the run stands. Only the rounds taken since the run began count: the
 * ledger of a reopened ticket still holds an earlier run's rounds and outcome,
 * and those say nothing of this run's code.
 */
function phaseOf({ head, commits, uncommitted, ledger, roundsBefore, ticketStatus }) {
  const runRounds = ledger?.rounds.slice(roundsBefore) ?? [];
  const owed = (ledger?.findings ?? [])
    .filter((f) => f.round > roundsBefore)
    .map((f) => ({ key: f.key, awaiting: awaiting(f) }))
    .filter((f) => f.awaiting);
  const left = ledger ? roundsLeft(ledger) : null;
  const reviewed = runRounds.at(-1)?.targetSha === head;

  if (ticketStatus === STATUS.resolved && resolvedByGate(ledger)) {
    return { phase: PHASE.done, owed, next: "Nothing to do. Report the run." };
  }
  if (uncommitted.length > 0) {
    return {
      phase: PHASE.uncommitted,
      owed,
      next: "An earlier session left work uncommitted. Check it against the ticket, finish it and commit it. Do not start it again.",
    };
  }
  if (owed.length > 0) {
    return { phase: PHASE.remediate, owed, next: "Resolve the findings that await an answer or a fix." };
  }
  if (runRounds.length === 0) {
    return commits.length === 0
      ? { phase: PHASE.implement, owed, next: "Inspect the code against each criterion and implement only what is missing." }
      : {
          phase: PHASE.review,
          owed,
          next: "Commits exist, but a commit is not a finished ticket. Inspect each criterion against them, finish what is missing, then run the first review round.",
        };
  }
  if (!reviewed && left > 0) {
    return { phase: PHASE.review, owed, next: "HEAD moved since the last round. Run the next review round." };
  }
  return { phase: PHASE.close, owed, next: "Close the gate. A standing finding is the user's to settle." };
}

/** What a run is, for `implement-begin` and `implement-status` alike. */
function view({ repo, located, state, ticketStatus }) {
  const head = pinHead(repo).targetSha;
  const ledger = readLedger(repo, located);
  const commits = commitsSince(repo, state.baseSha);
  const uncommitted = implementationPaths(repo, located);
  const { phase, owed, next } = phaseOf({
    head,
    commits,
    uncommitted,
    ledger,
    roundsBefore: state.roundsBefore,
    ticketStatus,
  });
  const runRounds = (ledger?.rounds.length ?? 0) - state.roundsBefore;
  return {
    ticket: located.path,
    ticketStatus,
    begun: true,
    branch: state.branch,
    baseSha: state.baseSha,
    head,
    seams: state.seams,
    checks: state.checks,
    commits,
    uncommitted,
    rounds: runRounds,
    roundsLeft: ledger ? roundsLeft(ledger) : null,
    awaiting: owed,
    closed: runRounds > 0 || ticketStatus === STATUS.resolved ? (ledger?.closed ?? null) : null,
    phase,
    next,
  };
}

export function implementStatus({ ticket }) {
  const { repo, located } = where(ticket);
  const ticketStatus = ticketStatusOf(repo, located);
  const state = readState(repo, located);
  const ledger = readLedger(repo, located);
  if (!state || finished(state, ledger, ticketStatus)) {
    return {
      ticket: located.path,
      ticketStatus,
      begun: false,
      phase: PHASE.notBegun,
      next: "Agree the test seams and the checks with the user, then implement-begin.",
    };
  }
  return view({ repo, located, state, ticketStatus });
}

export function implementBegin({ ticket, seams, check = [] }) {
  const { repo, located } = where(ticket);
  const ticketStatus = ticketStatusOf(repo, located);
  if (ticketStatus === STATUS.resolved) {
    throw new Blocked(
      "ticket-resolved",
      `${located.path} is resolved. Auditing or repairing it is review-resolve's work, not an implementation run.`,
    );
  }
  if (ticketStatus !== STATUS.readyForAgent) {
    throw new Blocked(
      "ticket-not-ready",
      `${located.path} is ${ticketStatus}. Only a ready-for-agent ticket can be implemented. The user settles the rest.`,
    );
  }
  for (const text of [seams, ...check]) assertNoSecrets(text);
  const lock = join(gitDirectory(repo), `enhanced-implement-${located.id}.lock`);
  return withLock(lock, "implement-locked", () => {
    const { branch, targetSha } = pinHead(repo);
    const state = readState(repo, located);
    const ledger = readLedger(repo, located);
    if (state && !finished(state, ledger, ticketStatus)) {
      if (state.branch !== branch) {
        throw new Blocked("branch-changed", `This run began on ${state.branch}. Check it out again to resume.`, [branch]);
      }
      if (!isAncestor(repo, state.baseSha, targetSha)) {
        throw new Blocked(
          "base-not-ancestor",
          `${branch} no longer holds the commit this run began at, so its commits cannot be told apart.`,
          [state.baseSha],
        );
      }
      return { resumed: true, ...view({ repo, located, state, ticketStatus }) };
    }
    const dirty = implementationPaths(repo, located);
    if (dirty.length > 0) {
      throw new Blocked(
        "dirty-tree",
        "Uncommitted changes would be taken for this run's work. The user commits them or sets them aside.",
        dirty,
      );
    }
    const fresh = {
      schemaVersion: 1,
      ticket: located.path,
      branch,
      baseSha: targetSha,
      roundsBefore: ledger?.rounds.length ?? 0,
      seams,
      checks: check,
      startedAt: new Date().toISOString(),
      previousRuns: [
        ...(state?.previousRuns ?? []),
        ...(state ? [{ baseSha: state.baseSha, endedBy: ledger.closed.outcome }] : []),
      ],
    };
    mkdirSync(dirname(statePath(repo, located)), { recursive: true });
    writeAtomically(statePath(repo, located), jsonText(fresh));
    return { resumed: false, ...view({ repo, located, state: fresh, ticketStatus }) };
  });
}
