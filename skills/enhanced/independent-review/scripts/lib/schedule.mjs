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
// Git is only read here. The orchestrator creates the worktree and does the merge.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { withLock, writeAtomically } from "./files.mjs";
import { resolves } from "./gate-outcome.mjs";
import { gitDirectory, headOf, isAncestor, pinHead, resolveCommit, uncommittedPaths } from "./git.mjs";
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
const now = () => new Date().toISOString();

const STATE = Object.freeze({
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
});
// What pauses a ticket's dependants.
const STOPPED = new Set([STATE.blocked, STATE.unverified]);

const emptySchedule = ({ located }, branch) => ({
  schemaVersion: 1,
  spec: located.path,
  branch,
  tickets: [],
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
  return schedule;
}

const recordOf = (schedule, id) => schedule.tickets.find(({ ticket }) => ticket === id);

/** The ticket's record, made when it has none yet. */
function recordFor(schedule, id) {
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

/** What each ticket is doing, and so which may start. Reads the ledgers; changes nothing. */
function derive({ repo, tickets, plan, schedule }) {
  const planned = new Map(plan.tickets.map((ticket) => [ticket.id, ticket]));
  const graph = new Map(tickets.map(({ id, blockedBy }) => [id, blockedBy]));
  const states = new Map();

  const own = (ticket) => {
    const { id, status, path } = ticket;
    const before = planned.get(id);
    if (before.status === STATUS.resolved) return { state: STATE.passed };
    if (before.status === STATUS.wontfix) return { state: STATE.blocked, why: "it is wontfix, so only the developer says what its dependants do" };
    const record = recordOf(schedule, id);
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
        return { state: STATE.passed, gate, finalHead: closed.finalHead };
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
    if (mine.state !== STATE.candidate) continue;
    const waitingFor = blockedBy.filter((blocker) => states.get(blocker).state !== STATE.passed);
    const pausedBy = [...blockersBehind(graph, id)].filter((behind) => STOPPED.has(states.get(behind).state));
    if (waitingFor.length === 0) states.set(id, { state: STATE.ready });
    else if (pausedBy.length > 0) states.set(id, { state: STATE.paused, pausedBy, waitingFor });
    else states.set(id, { state: STATE.pending, waitingFor });
  }
  return states;
}

/** The lane: the ticket whose merge or gate holds the integration branch, if any. */
function laneOf(states) {
  const holders = [...states].filter(([, { state }]) => state === STATE.merging || state === STATE.gating);
  return holders.map(([ticket, s]) => ({
    ticket,
    phase: s.state === STATE.merging ? "merge" : "gate",
    before: s.merge ? s.merge.before : s.gate.base,
    ...(s.gate ? { after: s.gate.mergedHead } : {}),
  }));
}

function context(spec) {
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

const view = (ctx) => {
  const states = derive(ctx);
  const named = (state) => ctx.tickets.filter(({ id }) => states.get(id).state === state).map(({ id }) => id);
  const lane = laneOf(states);
  return {
    states,
    lane,
    summary: {
      spec: ctx.located.path,
      branch: ctx.branch,
      head: ctx.head,
      schedule: schedulePath(ctx.located.featureDir),
      lane: lane.length === 0 ? null : lane.length === 1 ? lane[0] : lane,
      tickets: ctx.tickets.map(({ id, blockedBy }) => ({ ticket: id, blockedBy, ...states.get(id) })),
      frontier: named(STATE.ready),
      implementing: named(STATE.implementing),
      merging: named(STATE.merging),
      gating: named(STATE.gating),
      passed: named(STATE.passed),
      pending: named(STATE.pending),
      blocked: ctx.tickets
        .filter(({ id }) => STOPPED.has(states.get(id).state))
        .map(({ id }) => ({ ticket: id, state: states.get(id).state, why: states.get(id).why })),
      paused: ctx.tickets
        .filter(({ id }) => states.get(id).state === STATE.paused)
        .map(({ id }) => ({ ticket: id, pausedBy: states.get(id).pausedBy })),
      done: ctx.tickets.every(({ id }) => states.get(id).state === STATE.passed),
    },
  };
};

const refuse = (reason, message, details = []) => {
  throw new Blocked(reason, message, details);
};

/** Where the ticket is in the schedule, from an id or a path. */
function ticketOf(ctx, ticket) {
  const wanted = basename(ticket, ".md");
  const found = ctx.tickets.find(({ id, path }) => id === ticket || id === wanted || path === ticket);
  if (!found) refuse("unknown-ticket", `${ticket} is no ticket of ${ctx.located.path}.`);
  return found.id;
}

/** Changes the schedule under a lock, from the state the repository is in at that moment. */
async function change({ spec, ticket }, work) {
  const first = context(spec);
  const id = ticketOf(first, ticket);
  return withLock(join(gitDirectory(first.repo), "enhanced-schedule.lock"), "schedule-locked", () => {
    // Read again inside the lock: another command may have written since.
    const ctx = context(spec);
    const { states, lane } = view(ctx);
    const result = work({ ctx, id, mine: states.get(id), lane });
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

const whyNot = (mine) => [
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
    if ([STATE.passed, STATE.merging, STATE.gating].includes(mine.state)) {
      refuse("cannot-block", `${id} is ${mine.state}: a decision in its merge or gate goes through the gate.`, whyNot(mine));
    }
    if (STOPPED.has(mine.state)) refuse("already-blocked", `${id} is blocked already.`, whyNot(mine));
    recordFor(ctx.schedule, id).blocked = { at: now(), question };
    return {
      ticket: id,
      blocked: question,
      next: "Its transitive dependants are paused. Unrelated tickets continue. The developer settles it, then pre-flights again.",
    };
  });
}
