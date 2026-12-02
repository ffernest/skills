// The gated scheduling of `implement-spec-reviewed`: which tickets may start, and
// the one lane through which work reaches the integration branch. The schedule
// is a sidecar report, written only by this CLI, beside the run plan. What a
// ticket is doing is derived, never stored: from the plan, the schedule's
// records, the tickets and each ticket's gate ledger, so a stale record cannot
// disagree with the repository.
//
// The rules the commands enforce:
//   - A ticket is on the frontier only when every ticket it waits for has passed
//     its gate: the ledger's last close resolved it, and its status says so.
//     A ticket resolved before pre-flight counts as passed. A ticket resolved
//     any other way is `unverified` and pauses what waits for it.
//   - One lane carries merges, remediation and the tracker writes of a gate. A
//     merge opens it (`schedule-merge-begin`) and the ticket's gate close
//     releases it. The gate pins the integration HEAD, so a second merge during
//     a gate would make its reviews stale. Implementers in their worktrees are
//     not in the lane, and keep working while a gate runs.
//   - A ticket whose gate ended BLOCKED or FAILED, or that met a decision mid-run,
//     is blocked. Only its transitive dependants are paused.
//   - An integration checkpoint audits the resolved tickets together. A ticket it
//     disproves is `reopened`: it stops what waits for it, whether directly or
//     through others, until its repair passes the same gate, in the same lane.
//     See checkpoint.mjs for the commands that record a checkpoint, begin a
//     repair, close the spec and list the worktrees that may be removed.
// Git is only read here. The orchestrator creates the worktree and does the merge.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { withLock, writeAtomically } from "./files.mjs";
import { resolves } from "./gate-outcome.mjs";
import { changedFiles, gitDirectory, headOf, isAncestor, pinHead, resolveCommit, uncommittedPaths } from "./git.mjs";
import { readLedger } from "./ledger.mjs";
import { Blocked } from "./outcome.mjs";
import { validPlan } from "./run-plan.mjs";
import { jsonText } from "./run.mjs";
import { schemaErrors } from "./schema.mjs";
import { assertNoSecrets } from "./secrets.mjs";
import { blockersBehind } from "./spec.mjs";
import { STATUS, locateTicket } from "./ticket.mjs";

const schedulePath = (featureDir) => join(featureDir, "reviews", "spec", "schedule.json");
const time = (iso) => Date.parse(iso);
export const now = () => new Date().toISOString();

export const STATE = Object.freeze({
  candidate: "candidate",
  passed: "passed",
  ready: "ready",
  pending: "pending",
  paused: "paused",
  implementing: "implementing",
  merging: "merging",
  gating: "gating",
  blocked: "blocked",
  unverified: "unverified",
  reopened: "reopened",
  repairing: "repairing",
});
// What pauses a ticket's dependants.
const STOPPED = new Set([STATE.blocked, STATE.unverified, STATE.reopened]);
// What holds the lane, and the name of the phase it is in.
const LANE_PHASE = { [STATE.merging]: "merge", [STATE.gating]: "gate", [STATE.repairing]: "repair" };

const emptySchedule = ({ located }, branch) => ({
  schemaVersion: 1,
  spec: located.path,
  branch,
  tickets: [],
  checkpoints: [],
  final: null,
});

function readSchedule(repo, located) {
  const file = join(repo, schedulePath(located.featureDir));
  if (!existsSync(file)) return null;
  const damaged = (details) => new Blocked("schedule-invalid", `${file} is not a schedule this CLI wrote.`, details);
  let schedule;
  try {
    schedule = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw damaged([error.message]);
  }
  const errors = schemaErrors("schedule", schedule);
  if (errors.length > 0) throw damaged(errors);
  if (schedule.spec !== located.path) throw damaged([`it is the schedule of ${schedule.spec}`]);
  // A schedule written before checkpoints existed has none.
  schedule.checkpoints ??= [];
  schedule.final ??= null;
  return schedule;
}

const recordOf = (schedule, id) => schedule.tickets.find(({ ticket }) => ticket === id);

/** The ticket's record, made when it has none yet. */
export function recordFor(schedule, id) {
  let record = recordOf(schedule, id);
  if (!record) {
    record = { ticket: id, started: null, merge: null, blocked: null };
    schedule.tickets.push(record);
  }
  return record;
}

/**
 * Why a gate that resolved the ticket did not review what it was meant to, or
 * null. The rounds taken since the merge must have reviewed the merged diff from
 * the HEAD recorded before it: the first with a change review when that diff is
 * not empty, and every change review from that base, so no other ticket's work
 * stands in for this one's.
 */
function misreviewed(ledger, merge) {
  const rounds = ledger.rounds.filter((round) => time(round.ingestedAt) >= time(merge.endedAt));
  if (rounds.length === 0) return "its gate took no review round after the merge";
  const wrong = rounds.find(({ change }) => change && change.baseSha !== merge.before);
  if (wrong) return `its round ${wrong.round} reviewed from ${wrong.change.baseSha}, not from ${merge.before}, where its merge began`;
  if (merge.before !== merge.after && !rounds[0].change) {
    return "its first round after the merge has no change review of the merged diff";
  }
  return null;
}

/**
 * The same for the gate of a repair, which begins at the HEAD it recorded and has
 * no merge: it took a round, and every change review is from that HEAD. A repair
 * that moved the code needs no check of its own here, since a round is refused
 * a HEAD that moved without a change review (`gate-round`).
 */
function misrepaired(ledger, repair) {
  const rounds = ledger.rounds.filter((round) => time(round.ingestedAt) >= time(repair.beganAt));
  if (rounds.length === 0) return "its gate took no review round after the repair began";
  const wrong = rounds.find(({ change }) => change && change.baseSha !== repair.before);
  if (wrong) return `its round ${wrong.round} reviewed from ${wrong.change.baseSha}, not from ${repair.before}, where its repair began`;
  return null;
}

/** What each ticket is doing, and so which may start. Reads the ledgers; changes nothing. */
function derive({ repo, tickets, plan, schedule }) {
  const planned = new Map(plan.tickets.map((ticket) => [ticket.id, ticket]));
  const graph = new Map(tickets.map(({ id, blockedBy }) => [id, blockedBy]));
  const states = new Map();

  const own = (ticket) => {
    const { id, status, path } = ticket;
    const before = planned.get(id);
    const record = recordOf(schedule, id);
    if (record?.reopened && !(record.merge?.endedAt && time(record.reopened.at) < time(record.merge.endedAt))) {
      return afterReopen({ repo, ticket, record, before });
    }
    if (before.status === STATUS.resolved) return { state: STATE.passed };
    if (before.status === STATUS.wontfix) return { state: STATE.blocked, why: "it is wontfix, so only the developer says what its dependants do" };
    const merge = record?.merge ?? null;
    const gate = merge?.endedAt
      ? { base: merge.before, mergedHead: merge.after }
      : undefined;
    const ledger = merge?.endedAt ? readLedger(repo, locateTicket(repo, join(repo, path), repo)) : null;
    const closed = ledger?.closed && time(ledger.closed.at) >= time(merge.endedAt) ? ledger.closed : null;

    if (status === STATUS.resolved) {
      if (closed && resolves(closed.outcome)) {
        const why = misreviewed(ledger, merge);
        if (why) return { state: STATE.unverified, why: `the gate resolved it, but ${why}`, gate };
        return { state: STATE.passed, gate, finalHead: closed.finalHead, passedAt: closed.at, outcome: closed.outcome };
      }
      return { state: STATE.unverified, why: "it is resolved, but not by a gate this run took: no ticket may be built on it" };
    }
    if (merge && !merge.endedAt) return { state: STATE.merging, merge: { before: merge.before, tip: merge.tip } };
    if (merge) {
      if (!closed) return { state: STATE.gating, gate };
      const why = resolves(closed.outcome)
        ? `its gate said ${closed.outcome}, but the ticket is ${status}`
        : `its gate ended ${closed.outcome}`;
      return { state: STATE.blocked, why, gate };
    }
    // A pre-flight made after a block was recorded is the developer's answer to it.
    if (record?.blocked && time(record.blocked.at) >= time(plan.createdAt)) {
      return { state: STATE.blocked, why: `a decision surfaced mid-run: ${record.blocked.question}` };
    }
    if (before.blocked !== undefined) return { state: STATE.blocked, why: before.blocked };
    if (status !== STATUS.readyForAgent) return { state: STATE.blocked, why: `status is ${status}` };
    if (record?.started) return { state: STATE.implementing, started: record.started };
    return { state: STATE.candidate };
  };
  for (const ticket of tickets) states.set(ticket.id, own(ticket));

  for (const { id, blockedBy } of tickets) {
    const mine = states.get(id);
    if (mine.state !== STATE.candidate && mine.state !== STATE.implementing) continue;
    // Every ticket behind this one, not only those it names: a ticket that was
    // reopened since pauses what waits for it through others, too.
    const behind = [...blockersBehind(graph, id)];
    const unpassed = behind.filter((other) => states.get(other).state !== STATE.passed);
    const stopped = unpassed.filter((other) => STOPPED.has(states.get(other).state));
    const direct = blockedBy.filter((blocker) => states.get(blocker).state !== STATE.passed);
    const waitingFor = direct.length > 0 ? direct : unpassed;
    if (mine.state === STATE.implementing) {
      // An implementer's work waits to be merged while something behind it is not passed.
      if (unpassed.length > 0) {
        states.set(id, { state: STATE.paused, pausedBy: stopped.length > 0 ? stopped : unpassed, waitingFor, started: mine.started, inProgress: true });
      }
    } else if (unpassed.length === 0) states.set(id, { state: STATE.ready });
    else if (stopped.length > 0) states.set(id, { state: STATE.paused, pausedBy: stopped, waitingFor });
    else states.set(id, { state: STATE.pending, waitingFor });
  }
  return states;
}

/**
 * A ticket a checkpoint's audit disproved, and where its repair has got. The
 * repair is a gate of the ticket's own, begun by `schedule-repair-begin` at the
 * HEAD it records, and it holds the lane until it closes.
 */
function afterReopen({ repo, ticket, record, before }) {
  const { status, path } = ticket;
  const { reopened, repair: begun } = record;
  const repair = begun && time(begun.beganAt) >= time(reopened.at) ? begun : null;
  const failed = reopened.failed.length > 0 ? reopened.failed.join(", ") : "a question";
  if (!repair) {
    if (status === STATUS.resolved) {
      return { state: STATE.reopened, applied: false, failed: reopened.failed, why: `a checkpoint found it failing (${failed}), but it is still resolved: the reopen is not applied yet` };
    }
    if (status !== STATUS.readyForAgent) return { state: STATE.blocked, why: `a checkpoint found it failing, and it is ${status} now` };
    if (before.seams === undefined) {
      return { state: STATE.blocked, why: "a checkpoint found it failing, and the plan has no confirmed seams for its repair" };
    }
    return { state: STATE.reopened, applied: true, failed: reopened.failed, why: `a checkpoint found it failing: ${failed}` };
  }
  const ledger = readLedger(repo, locateTicket(repo, join(repo, path), repo));
  const closed = ledger?.closed && time(ledger.closed.at) >= time(repair.beganAt) ? ledger.closed : null;
  if (status === STATUS.resolved) {
    if (closed && resolves(closed.outcome)) {
      const why = misrepaired(ledger, repair);
      if (why) return { state: STATE.unverified, why: `the repair's gate resolved it, but ${why}`, repair };
      return { state: STATE.passed, repair, finalHead: closed.finalHead, passedAt: closed.at, outcome: closed.outcome };
    }
    return { state: STATE.unverified, why: "it is resolved, but not by the gate of its repair: no ticket may be built on it", repair };
  }
  if (!closed) return { state: STATE.repairing, repair };
  const why = resolves(closed.outcome)
    ? `its repair's gate said ${closed.outcome}, but the ticket is ${status}`
    : `its repair's gate ended ${closed.outcome}`;
  return { state: STATE.blocked, why, repair };
}

/** The lane: the ticket whose merge or gate holds the integration branch, if any. */
function laneOf(states) {
  const holders = [...states].filter(([, { state }]) => state in LANE_PHASE);
  return holders.map(([ticket, s]) => ({
    ticket,
    phase: LANE_PHASE[s.state],
    before: s.merge?.before ?? s.gate?.base ?? s.repair.before,
    ...(s.gate ? { after: s.gate.mergedHead } : {}),
  }));
}

export function context(spec) {
  const found = validPlan(spec);
  const { repo, located } = found;
  const schedule = readSchedule(repo, located);
  const { branch, targetSha } = pinHead(repo);
  if (schedule && schedule.branch !== branch) {
    throw new Blocked(
      "branch-changed",
      `This schedule was begun on ${schedule.branch}, and ${branch} is checked out.`,
    );
  }
  return { ...found, schedule: schedule ?? emptySchedule(found, branch), branch, head: targetSha };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Every ticket that waits for `id`, directly or through others. */
const dependantsOf = (tickets, id) => {
  const graph = new Map(tickets.map((t) => [t.id, t.blockedBy]));
  return tickets.filter((t) => blockersBehind(graph, t.id).has(id)).map((t) => t.id);
};

/**
 * Whether an integration checkpoint is due, from the plan's frequency and the
 * gates passed since the last one. It is never due once every ticket passed (the
 * final spec gate takes over), nor while a ticket waits for its repair.
 */
function checkpointOf(ctx, states, done) {
  const { kind, every, threshold } = ctx.plan.checkpoints;
  const last = ctx.schedule.checkpoints.at(-1) ?? null;
  const passedSince = ctx.tickets
    .map(({ id }) => ({ id, ...states.get(id) }))
    .filter((s) => s.state === STATE.passed && s.passedAt && (!last || time(s.passedAt) > time(last.at)))
    .sort((a, b) => time(a.passedAt) - time(b.passedAt))
    .map(({ id }) => id);
  const repairing = ctx.tickets.some(({ id }) => [STATE.reopened, STATE.repairing].includes(states.get(id).state));
  let reason = null;
  if (kind === "merges" && passedSince.length >= every) {
    reason = `${plural(passedSince.length, "ticket", "tickets")} passed their gates since the last checkpoint (every ${every})`;
  } else if (kind === "dependants") {
    const many = passedSince.find((id) => dependantsOf(ctx.tickets, id).length >= threshold);
    if (many) reason = `${many} has ${plural(dependantsOf(ctx.tickets, many).length, "dependant", "dependants")} (threshold ${threshold}) and passed its gate`;
  }
  const due = reason !== null && !done && !repairing;
  return {
    kind,
    ...(every === undefined ? {} : { every }),
    ...(threshold === undefined ? {} : { threshold }),
    due,
    reason: due ? reason : null,
    passedSince,
    last: last && { at: last.at, runId: last.runId, targetSha: last.targetSha },
  };
}

/** Whether HEAD is `sha` or only report files were committed after it: reports are committed beside the tickets and judge nothing. */
const sameCode = (repo, sha, head) => sha === head || (isAncestor(repo, sha, head) && changedFiles(repo, sha, head).length === 0);

/** Where the final spec gate stands: it is due once every ticket passed its own gate, and stays so until it passes on this HEAD. */
function finalOf(ctx, done) {
  const { final } = ctx.schedule;
  if (!done) return { state: "not-due", why: "a ticket has not passed its own gate" };
  if (!final) return { state: "due" };
  if (!sameCode(ctx.repo, final.targetSha, ctx.head)) return { state: "due", why: `HEAD moved since the final gate judged ${final.targetSha}` };
  if (resolves(final.outcome)) return { state: "passed", outcome: final.outcome, runId: final.runId, targetSha: final.targetSha };
  return { state: "blocked", outcome: final.outcome, runId: final.runId, reasons: final.reasons };
}

/** What to do next about one ticket, in the words a run's summary uses. */
function nextOf(state) {
  switch (state.state) {
    case STATE.ready:
      return "Start a fresh implementer for it (schedule-start).";
    case STATE.implementing:
      return "Wait for its implementer, then merge it when the lane is free. A reply of BLOCKED goes to schedule-block.";
    case STATE.merging:
      return "Finish the merge, then close it with schedule-merge-end.";
    case STATE.gating:
      return "Run its gate on the merged HEAD, from the ledger it has.";
    case STATE.repairing:
      return "Run its repair's gate from the ledger it has (review-and-resolve), then commit the ticket by name.";
    case STATE.pending:
      return `Wait for ${state.waitingFor.join(", ")} to pass their gates.`;
    case STATE.paused:
      return `Wait: ${state.pausedBy.join(", ")} is stopped. Settle that ticket first.`;
    case STATE.reopened:
      return state.applied
        ? "Commit its reopen by name, then begin its repair (schedule-repair-begin)."
        : "Apply the reopen with reopen-spec on the checkpoint's audit, then commit the ticket by name.";
    case STATE.unverified:
      return "Audit it again (review-resolve), or have it gated by implement-reviewed. Nothing waits on it until then.";
    case STATE.blocked:
      return "The developer settles what stopped it (a question, a waiver, a deferral, more rounds), then pre-flights again or runs implement-reviewed on it.";
    default:
      return null;
  }
}

export const view = (ctx) => {
  const states = derive(ctx);
  const named = (state) => ctx.tickets.filter(({ id }) => states.get(id).state === state).map(({ id }) => id);
  const lane = laneOf(states);
  const done = ctx.tickets.every(({ id }) => states.get(id).state === STATE.passed);
  const final = finalOf(ctx, done);
  const entry = ({ id, blockedBy }) => ({ ticket: id, blockedBy, ...states.get(id), next: nextOf(states.get(id)) });
  const tickets = ctx.tickets.map(entry);
  return {
    states,
    lane,
    summary: {
      spec: ctx.located.path,
      branch: ctx.branch,
      head: ctx.head,
      schedule: schedulePath(ctx.located.featureDir),
      lane: lane.length === 0 ? null : lane.length === 1 ? lane[0] : lane,
      tickets,
      frontier: named(STATE.ready),
      implementing: named(STATE.implementing),
      merging: named(STATE.merging),
      gating: named(STATE.gating),
      repairing: named(STATE.repairing),
      passed: named(STATE.passed),
      pending: named(STATE.pending),
      blocked: ctx.tickets
        .filter(({ id }) => STOPPED.has(states.get(id).state))
        .map(({ id }) => ({ ticket: id, state: states.get(id).state, why: states.get(id).why })),
      paused: ctx.tickets
        .filter(({ id }) => states.get(id).state === STATE.paused)
        .map(({ id }) => ({ ticket: id, pausedBy: states.get(id).pausedBy })),
      done,
      checkpoint: checkpointOf(ctx, states, done),
      final,
      complete: done && final.state === "passed",
      // The summary a run ends with, complete or not: each ticket once, with what to do next.
      report: {
        gated: tickets
          .filter((t) => t.state === STATE.passed)
          .map(({ ticket, finalHead, outcome }) => ({ ticket, ...(outcome ? { outcome, finalHead } : { outcome: "resolved before pre-flight" }) })),
        blocked: tickets
          .filter((t) => STOPPED.has(t.state))
          .map(({ ticket, state, why, next }) => ({ ticket, state, why, next })),
        pending: tickets
          .filter((t) => !STOPPED.has(t.state) && t.state !== STATE.passed)
          .map(({ ticket, state, next, pausedBy, waitingFor }) => ({ ticket, state, next, ...(pausedBy ? { pausedBy } : {}), ...(waitingFor ? { waitingFor } : {}) })),
      },
    },
  };
};

export const refuse = (reason, message, details = []) => {
  throw new Blocked(reason, message, details);
};

/** Where the ticket is in the schedule, from an id or a path. */
function ticketOf(ctx, ticket) {
  const wanted = basename(ticket, ".md");
  const found = ctx.tickets.find(({ id, path }) => id === ticket || id === wanted || path === ticket);
  if (!found) refuse("unknown-ticket", `${ticket} is no ticket of ${ctx.located.path}.`);
  return found.id;
}

/** Changes the schedule under a lock, from the state the repository is in at that moment. A change that is no ticket's has none. */
export async function change({ spec, ticket }, work) {
  const first = context(spec);
  const id = ticket === undefined ? null : ticketOf(first, ticket);
  return withLock(join(gitDirectory(first.repo), "enhanced-schedule.lock"), "schedule-locked", () => {
    // Read again inside the lock: another command may have written since.
    const ctx = context(spec);
    const { states, lane } = view(ctx);
    const result = work({ ctx, id, mine: id === null ? null : states.get(id), lane, states });
    const file = join(ctx.repo, schedulePath(ctx.located.featureDir));
    mkdirSync(dirname(file), { recursive: true });
    writeAtomically(file, jsonText(ctx.schedule));
    return result;
  });
}

export function scheduleStatus({ spec }) {
  const ctx = context(spec);
  return view(ctx).summary;
}

const featureName = (located) => basename(located.featureDir);

/** Where a worktree may go: a new directory outside the repository, which git then owns. */
function assertWorktreeDirectory(repo, worktree) {
  const absolute = resolve(process.cwd(), worktree);
  const inside = relative(repo, absolute);
  if (inside === "" || (!inside.startsWith("..") && !isAbsolute(inside))) {
    refuse("worktree-inside-repository", `${worktree} is inside the repository. Use a directory outside it.`);
  }
  if (existsSync(absolute)) refuse("worktree-exists", `${absolute} exists already.`);
  return absolute;
}

const refExists = (repo, ref) => {
  try {
    resolveCommit(repo, ref);
    return true;
  } catch {
    return false;
  }
};

export const whyNot = (mine) => [
  `state: ${mine.state}`,
  ...(mine.why ? [mine.why] : []),
  ...(mine.waitingFor ? [`waits for ${mine.waitingFor.join(", ")}`] : []),
  ...(mine.pausedBy ? [`paused by ${mine.pausedBy.join(", ")}`] : []),
];

export function scheduleStart({ spec, ticket, worktree }) {
  return change({ spec, ticket }, ({ ctx, id, mine }) => {
    // A start whose worktree was never made (the git command failed) may be made again.
    const unmade =
      mine.state === STATE.implementing &&
      headOf(mine.started.worktree) === "unreadable" &&
      !refExists(ctx.repo, `refs/heads/${mine.started.branch}`);
    if (mine.state !== STATE.ready && !unmade) {
      refuse("not-on-frontier", `${id} may not start: a ticket enters the frontier only when every ticket it waits for passed its gate.`, whyNot(mine));
    }
    const path = assertWorktreeDirectory(ctx.repo, worktree);
    const branch = `enhanced/${featureName(ctx.located)}/${id}`;
    if (refExists(ctx.repo, `refs/heads/${branch}`)) {
      refuse("branch-exists", `The branch ${branch} exists already. Delete it if it is not this ticket's work.`);
    }
    const started = { at: now(), baseSha: ctx.head, branch, worktree: path };
    recordFor(ctx.schedule, id).started = started;
    return {
      ticket: id,
      ...started,
      seams: ctx.plan.tickets.find((t) => t.id === id).seams,
      create: `git worktree add -b ${branch} ${path} ${ctx.head}`,
      next: "Run `create` from the integration worktree, then start a fresh implementer in the new worktree.",
    };
  });
}

/** The worktree of a started ticket, checked to be its own branch with all its work committed. */
function assertWorktreeReady(repo, started) {
  const head = headOf(started.worktree);
  if (head === "unreadable") refuse("worktree-missing", `There is no worktree at ${started.worktree}.`);
  const [ref, tip] = head.split(" ");
  if (ref !== `refs/heads/${started.branch}`) {
    refuse("worktree-branch", `${started.worktree} is on ${ref}, not ${started.branch}.`);
  }
  const dirty = uncommittedPaths(started.worktree);
  if (dirty.length > 0) refuse("worktree-dirty", "The implementer left uncommitted work, which a merge would lose.", dirty);
  if (!isAncestor(repo, started.baseSha, tip)) {
    refuse("base-not-ancestor", `${started.branch} no longer holds ${started.baseSha}, where it began.`);
  }
  return tip;
}

export function scheduleMergeBegin({ spec, ticket }) {
  return change({ spec, ticket }, ({ ctx, id, mine, lane }) => {
    if (mine.state !== STATE.implementing) {
      refuse("not-implementing", `${id} is not an implementation to merge.`, whyNot(mine));
    }
    if (lane.length > 0) {
      refuse(
        "lane-busy",
        "Merges, remediation and tracker writes go one at a time, and the lane is held. Wait for its gate to close.",
        lane.map((l) => `${l.ticket} is in its ${l.phase}`),
      );
    }
    const dirty = uncommittedPaths(ctx.repo);
    if (dirty.length > 0) {
      refuse("dirty-tree", "Commit the earlier tracker writes, or set the changes aside: a merge needs a clean tree.", dirty);
    }
    const tip = assertWorktreeReady(ctx.repo, mine.started);
    recordFor(ctx.schedule, id).merge = { beganAt: now(), before: ctx.head, tip };
    return { ticket: id, branch: mine.started.branch, before: ctx.head, tip, next: "Merge the branch into this one, then run schedule-merge-end. To give up, abort the merge and run it with --abort." };
  });
}

export function scheduleMergeEnd({ spec, ticket, abort = false }) {
  return change({ spec, ticket }, ({ ctx, id, mine }) => {
    if (mine.state !== STATE.merging) refuse("not-merging", `${id} has no merge in progress.`, whyNot(mine));
    const { before, tip } = mine.merge;
    const record = recordFor(ctx.schedule, id);
    if (abort) {
      if (ctx.head !== before || uncommittedPaths(ctx.repo).length > 0) {
        refuse("merge-in-tree", `Abort the merge first: HEAD must be ${before} again, with a clean tree.`);
      }
      record.merge = null;
      return { ticket: id, aborted: true, next: "The lane is free. Block the ticket with a question, or merge it again." };
    }
    if (!isAncestor(ctx.repo, before, ctx.head)) {
      refuse("not-a-descendant", `HEAD ${ctx.head} does not descend from ${before}, where the merge began.`);
    }
    if (!isAncestor(ctx.repo, tip, ctx.head)) {
      refuse("not-merged", `The ticket's work ${tip} is not in HEAD ${ctx.head}. Merge it first.`);
    }
    const dirty = uncommittedPaths(ctx.repo);
    if (dirty.length > 0) refuse("dirty-tree", "The gate reviews the committed HEAD. Commit or set aside these changes.", dirty);
    Object.assign(record.merge, { endedAt: now(), after: ctx.head });
    return {
      ticket: id,
      before,
      after: ctx.head,
      emptyDiff: before === ctx.head,
      gate: { base: before, mergedHead: ctx.head },
      next: "Run the ticket's gate on this HEAD, with `before` as the base of its change review.",
    };
  });
}

export function scheduleBlock({ spec, ticket, question }) {
  return change({ spec, ticket }, ({ ctx, id, mine }) => {
    assertNoSecrets(question);
    if ([STATE.passed, STATE.merging, STATE.gating, STATE.repairing].includes(mine.state)) {
      refuse("cannot-block", `${id} is ${mine.state}: a decision in its merge or gate goes through the gate.`, whyNot(mine));
    }
    if (STOPPED.has(mine.state)) refuse("already-blocked", `${id} is stopped already.`, whyNot(mine));
    recordFor(ctx.schedule, id).blocked = { at: now(), question };
    return {
      ticket: id,
      blocked: question,
      next: "Its transitive dependants are paused. Unrelated tickets continue. The developer settles it, then pre-flights again.",
    };
  });
}
