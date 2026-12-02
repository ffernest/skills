// The run state of `implement-reviewed`: where one ticket's implementation
// began, the seams and checks the user agreed, and which phase an interrupted
// run is in. The state is a sidecar report beside the ticket's review reports,
// so any session can pick up from it. The phase is a pure function of that
// state, git, the ticket and the gate ledger, so a resume neither repeats work
// that is committed nor skips work that is owed.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withLock, writeAtomically } from "./files.mjs";
import { awaiting, roundsLeft } from "./gate.mjs";
import { commitsSince, gitDirectory, isAncestor, pinHead, repositoryRoot, uncommittedPaths } from "./git.mjs";
import { resolves } from "./gate-outcome.mjs";
import { readLedger } from "./ledger.mjs";
import { Blocked } from "./outcome.mjs";
import { jsonText } from "./run.mjs";
import { schemaErrors } from "./schema.mjs";
import { assertNoSecrets } from "./secrets.mjs";
import { STATUS, locateTicket, readTicket, statusLine } from "./ticket.mjs";

const statePath = (repo, located) => join(repo, located.featureDir, "reviews", located.id, "implement.json");

function where(ticket) {
  const repo = repositoryRoot(process.cwd());
  return { repo, located: locateTicket(repo, ticket, process.cwd()) };
}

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

/** A run that the gate resolved and a later reopen took the ticket out of. */
const finished = (ledger, ticketStatus) =>
  Boolean(ledger?.closed && resolves(ledger.closed.outcome) && ticketStatus !== STATUS.resolved);

function phaseOf({ head, commits, uncommitted, ledger, ticketStatus }) {
  const rounds = ledger?.rounds.length ?? 0;
  const owed = (ledger?.findings ?? []).map((f) => ({ key: f.key, awaiting: awaiting(f) })).filter((f) => f.awaiting);
  const left = ledger ? roundsLeft(ledger) : null;
  const reviewed = ledger?.rounds.at(-1)?.targetSha === head;

  if (ticketStatus === STATUS.resolved && ledger?.closed && resolves(ledger.closed.outcome)) {
    return { phase: "done", owed, next: "Nothing to do. Report the run." };
  }
  if (uncommitted.length > 0) {
    return {
      phase: "uncommitted",
      owed,
      next: "An earlier session left work uncommitted. Check it against the ticket, finish it and commit it. Do not start it again.",
    };
  }
  if (owed.length > 0) {
    return { phase: "remediate", owed, next: "Resolve the findings that await an answer or a fix." };
  }
  if (rounds === 0) {
    return commits.length === 0
      ? { phase: "implement", owed, next: "Inspect the code against each criterion and implement only what is missing." }
      : { phase: "review", owed, next: "Run the first review round on the commits above." };
  }
  if (!reviewed && left > 0) {
    return { phase: "review", owed, next: "HEAD moved since the last round. Run the next review round." };
  }
  return { phase: "close", owed, next: "Close the gate. A standing finding is the user's to settle." };
}

/** What a run is, for `implement-begin` and `implement-status` alike. */
function view({ repo, located, state, ticketStatus }) {
  const head = pinHead(repo).targetSha;
  const ledger = readLedger(repo, located);
  const commits = commitsSince(repo, state.baseSha);
  const uncommitted = implementationPaths(repo, located);
  const { phase, owed, next } = phaseOf({ head, commits, uncommitted, ledger, ticketStatus });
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
    rounds: ledger?.rounds.length ?? 0,
    roundsLeft: ledger ? roundsLeft(ledger) : null,
    awaiting: owed,
    closed: ledger?.closed ?? null,
    phase,
    next,
  };
}

export function implementStatus({ ticket }) {
  const { repo, located } = where(ticket);
  const ticketStatus = statusLine(readTicket(join(repo, located.path))).status;
  const state = readState(repo, located);
  const ledger = readLedger(repo, located);
  if (!state || finished(ledger, ticketStatus)) {
    return {
      ticket: located.path,
      ticketStatus,
      begun: false,
      phase: "not-begun",
      next: "Agree the test seams and the checks with the user, then implement-begin.",
    };
  }
  return view({ repo, located, state, ticketStatus });
}

export function implementBegin({ ticket, seams, check = [] }) {
  const { repo, located } = where(ticket);
  const ticketStatus = statusLine(readTicket(join(repo, located.path))).status;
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
    if (state && !finished(ledger, ticketStatus)) {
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
    const next = {
      schemaVersion: 1,
      ticket: located.path,
      branch,
      baseSha: targetSha,
      seams,
      checks: check,
      startedAt: new Date().toISOString(),
      previousRuns: [
        ...(state?.previousRuns ?? []),
        ...(state ? [{ baseSha: state.baseSha, endedBy: ledger.closed.outcome }] : []),
      ],
    };
    mkdirSync(dirname(statePath(repo, located)), { recursive: true });
    writeAtomically(statePath(repo, located), jsonText(next));
    return { resumed: false, ...view({ repo, located, state: next, ticketStatus }) };
  });
}
