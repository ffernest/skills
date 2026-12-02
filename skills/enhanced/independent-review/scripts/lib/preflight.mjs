// The pre-flight of `implement-spec-reviewed`: what can be checked about a spec's
// ticket graph before any work starts. `preflight` reads the graph and refuses a
// dependency cycle or a missing blocker, and changes nothing. The run plan the
// developer's answers go into is lib/run-plan.mjs.
import { join } from "node:path";
import { distinct } from "./lifecycle.mjs";
import { repositoryRoot } from "./git.mjs";
import { loadConfig } from "./config.mjs";
import { Blocked, UsageError } from "./outcome.mjs";
import { sha256 } from "./run.mjs";
import { blockersBehind, locateSpec, numberOf, ticketPaths } from "./spec.mjs";
import {
  STATUS,
  acceptanceCriteria,
  blockedByNumbers,
  locateTicket,
  readTicket,
  rewriteTicket,
  statusLine,
} from "./ticket.mjs";

/**
 * A hash of what a ticket requires. A run writes exactly two things into a
 * ticket, its status value and its checkboxes, so both are left out: a run that
 * resolved a ticket has not changed what the plan was made against.
 */
export function requirementsHash(source) {
  const unticked = acceptanceCriteria(source).map(({ id }) => id);
  return sha256(rewriteTicket(source, { status: STATUS.readyForAgent, untick: unticked }));
}

/** Every ticket file of the spec's feature, with its blockers as ticket ids. */
export function loadFeature(repo, spec, cwd = process.cwd()) {
  const located = locateSpec(repo, spec);
  const tickets = ticketPaths(repo, located.featureDir).map((file) => {
    const { path, id } = locateTicket(repo, join(repo, file), cwd);
    const source = readTicket(join(repo, path));
    return {
      id,
      path,
      number: numberOf(id),
      source,
      status: statusLine(source).status,
      blockerNumbers: blockedByNumbers(source),
    };
  });
  return { located, tickets: withBlockers(tickets) };
}

function withBlockers(tickets) {
  const byNumber = new Map();
  for (const ticket of tickets) byNumber.set(ticket.number, [...(byNumber.get(ticket.number) ?? []), ticket.id]);
  return tickets.map((ticket) => ({
    ...ticket,
    blockedBy: distinct(ticket.blockerNumbers.flatMap((number) => byNumber.get(number) ?? [])),
  }));
}

/** Refuses a graph that cannot be scheduled: a number two tickets share, a blocker that is no ticket, a cycle. */
export function assertGraph(tickets) {
  const numbers = new Set(tickets.map(({ number }) => number));
  const shared = distinct(tickets.filter((t) => tickets.some((o) => o !== t && o.number === t.number)).map(({ id }) => id));
  if (shared.length > 0) {
    throw new Blocked("duplicate-ticket-number", "Two tickets carry the same number, so a blocker cannot name one of them.", shared);
  }
  const missing = tickets.flatMap(({ id, blockerNumbers }) =>
    distinct(blockerNumbers.filter((number) => !numbers.has(number))).map(
      (number) => `${id} waits for ${String(number).padStart(2, "0")}, which is no ticket of this feature`,
    ),
  );
  if (missing.length > 0) {
    throw new Blocked("missing-dependency", "A ticket waits for a ticket that does not exist.", missing);
  }
  const blockers = new Map(tickets.map(({ id, blockedBy }) => [id, blockedBy]));
  const cyclic = tickets.map(({ id }) => id).filter((id) => blockersBehind(blockers, id).has(id));
  if (cyclic.length > 0) {
    throw new Blocked("dependency-cycle", "These tickets wait for each other, so no order can start them.", cyclic);
  }
}

const closed = new Set([STATUS.resolved, STATUS.wontfix]);

/** What the developer owes a ticket before an unattended run: seams, or a block, or nothing. */
export const needsSeams = ({ status }) => status === STATUS.readyForAgent;
export const isClosed = ({ status }) => closed.has(status);

/** The adapters a run may send code to: the host's own subagent, and what the config authorises. */
export const authorisable = (config) => new Set(["internal", ...(config.authorizedAdapters ?? [])]);

/** The name a reviewer config goes by in a run plan's list of authorised reviewers. */
export const reviewerName = ({ mode, adapter }) => (mode === "internal" ? "internal" : adapter);

/** Refuses a configured reviewer that the config itself does not let receive code. */
function assertReviewerAuthorised(config) {
  const name = reviewerName(config.reviewer);
  if (!authorisable(config).has(name)) {
    throw new Blocked(
      "reviewer-unauthorised",
      "The configured reviewer is not in authorizedAdapters of the reviewer config, so no code may be sent to it.",
      [name],
    );
  }
}

/** The ticket and every ticket it waits for, directly or through others. */
function withBlockersBehind(tickets, id) {
  const graph = new Map(tickets.map((t) => [t.id, t.blockedBy]));
  const behind = blockersBehind(graph, id);
  return tickets.filter((t) => t.id === id || behind.has(t.id));
}

/** One ticket, as `implement-reviewed` needs it settled before it writes any code. */
function preflightTicket({ ticket }) {
  const repo = repositoryRoot(process.cwd());
  const located = locateTicket(repo, ticket, process.cwd());
  const { tickets } = loadFeature(repo, located.specPath);
  const self = tickets.find(({ id }) => id === located.id);
  const relevant = withBlockersBehind(tickets, self.id);
  assertGraph(relevant);
  const blockers = self.blockedBy.map((id) => ({ id, status: tickets.find((t) => t.id === id).status }));
  const open = blockers.filter(({ status }) => status !== STATUS.resolved);
  if (open.length > 0) {
    throw new Blocked(
      "blocker-not-resolved",
      "A ticket is implemented only after every ticket it waits for is resolved.",
      open.map(({ id, status }) => `${id} is ${status}`),
    );
  }
  const config = loadConfig(repo);
  assertReviewerAuthorised(config);
  const { mode, model, adapter } = config.reviewer;
  return {
    ticket: located.path,
    status: self.status,
    blockers,
    reviewer: { mode, model, ...(adapter ? { adapter } : {}) },
  };
}

/** The whole spec: its ticket graph, refused when it cannot be scheduled. Changes nothing. */
function preflightSpec({ spec }) {
  const repo = repositoryRoot(process.cwd());
  const { located, tickets } = loadFeature(repo, spec);
  assertGraph(tickets);
  return {
    spec: located.path,
    tickets: tickets.map(({ id, path, status, blockedBy, source }) => ({
      id,
      path,
      status,
      blockedBy,
      criteria: acceptanceCriteria(source).length,
      sha256: requirementsHash(source),
    })),
  };
}

export function preflight({ spec, ticket }) {
  if ((spec === undefined) === (ticket === undefined)) {
    throw new UsageError("preflight needs --spec or --ticket, and not both");
  }
  return spec === undefined ? preflightTicket({ ticket }) : preflightSpec({ spec });
}
