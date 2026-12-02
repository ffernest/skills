// The integration checkpoints of `implement-spec-reviewed`, the repair of a
// ticket a checkpoint disproves, the final spec gate and the clean-up of
// worktrees. They extend the schedule (schedule.mjs), which owns the states and
// the one lane, and write only the schedule and the spec gate's own reports.
//
//   - A checkpoint is a spec audit of the integrated HEAD, taken by the
//     orchestrator with `prepare-spec --resolved-only`. `schedule-checkpoint`
//     records it, and records which tickets it disproved, before `reopen-spec`
//     applies that to the tickets. The ticket is `reopened` from then on, so it
//     stops what waits for it even while its status still says `resolved`.
//   - A repair is the ticket's own gate, begun at a recorded HEAD and holding the
//     lane until it closes, exactly as a merge's gate does.
//   - The final spec gate judges a fresh full audit of the HEAD every ticket
//     passed on, and the quality checks, and says whether the spec is complete.
//   - Clean-up names the worktrees of this run that are safely integrated. Git is
//     only read here: the orchestrator removes what it names.
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.mjs";
import { writeAtomically } from "./files.mjs";
import { OUTCOME, resolves } from "./gate-outcome.mjs";
import { oneLine, runCheck } from "./gate.mjs";
import { changedFiles, isAncestor, resolveCommit, uncommittedPaths, worktreePaths } from "./git.mjs";
import { Blocked } from "./outcome.mjs";
import { jsonText } from "./run.mjs";
import { STATE, change, context, now, recordFor, refuse, view, whyNot } from "./schedule.mjs";
import { assess, blockersBehind, openSpecRun, requireFresh, treeMovedByChecks } from "./spec.mjs";
import { auditResults } from "./spec-repair.mjs";
import { STATUS } from "./ticket.mjs";

/** The audit's run, opened, and checked to be of this spec in this repository. */
function openAudit(ctx, auditDir) {
  const open = openSpecRun(auditDir);
  if (open.repository !== ctx.repo) {
    throw new Blocked("wrong-repository", `${auditDir} was prepared in ${open.repository}, not in this repository.`);
  }
  const { request } = open.wide;
  if (request.spec.path !== ctx.located.path) {
    throw new Blocked("wrong-spec", `The audit judged ${request.spec.path}, not ${ctx.located.path}.`);
  }
  if (request.branch !== ctx.branch) {
    throw new Blocked("branch-changed", `The audit judged ${request.branch}, and ${ctx.branch} is checked out.`);
  }
  return open;
}

export function scheduleCheckpoint({ spec, audit }) {
  return change({ spec }, ({ ctx, lane }) => {
    const open = openAudit(ctx, audit);
    const { request } = open.wide;
    const known = ctx.schedule.checkpoints.find((c) => c.runId === request.runId);
    if (known) return { already: true, checkpoint: known, reopen: known.reopened, reasons: known.reasons, next: "This audit is recorded already." };
    if (lane.length > 0) {
      refuse("lane-busy", "A checkpoint judges a HEAD nothing is changing. Wait for the lane to be free.", lane.map((l) => `${l.ticket} is in its ${l.phase}`));
    }

    // Only the reopen's own tracker commit may follow the audit, which a resumed run has made. Any other
    // commit is code the audit did not judge, so a ticket that passed meanwhile would be counted as audited.
    const TICKET_FILE = /^\.scratch\/[^/]+\/issues\/[^/]+\.md$/;
    const moved = isAncestor(ctx.repo, request.targetSha, ctx.head)
      ? changedFiles(ctx.repo, request.targetSha, ctx.head).filter(({ path }) => !TICKET_FILE.test(path))
      : [{ path: "(HEAD does not descend from the audit)" }];
    if (moved.length > 0) {
      throw new Blocked("stale-audit", `The audit judged ${request.targetSha}, and ${ctx.head} holds other changes since.`, moved.map(({ path }) => path));
    }

    // Read from the tickets as the audit pinned them: reopening rewrites the ticket.
    const reopen = auditResults(open)
      .filter(({ before, after }) => before === STATUS.resolved && after !== STATUS.resolved)
      .map(({ ticket, failed }) => ({ ticket, failed }));
    const { reasons } = assess(open);
    const checkpoint = {
      at: now(),
      runId: request.runId,
      targetSha: request.targetSha,
      scope: request.notDue === undefined ? "all" : "resolved",
      reopened: reopen,
      reasons,
    };
    ctx.schedule.checkpoints.push(checkpoint);
    for (const { ticket, failed } of reopen) {
      recordFor(ctx.schedule, ticket).reopened = { at: checkpoint.at, checkpoint: request.runId, failed };
    }
    return {
      checkpoint,
      reopen,
      reasons,
      next:
        reopen.length === 0
          ? reasons.length === 0
            ? "Nothing was disproved. Carry on."
            : "No ticket was disproved, but the spec is blocked by the reasons above: the final spec gate will not pass until they are settled."
          : "Apply it with reopen-spec on this audit, commit the reopened tickets by name, then begin each repair with schedule-repair-begin, once what each waits for has passed.",
    };
  });
}

export function scheduleRepairBegin({ spec, ticket }) {
  return change({ spec, ticket }, ({ ctx, id, mine, lane, states }) => {
    if (mine.state !== STATE.reopened) refuse("not-reopened", `${id} is not a ticket a checkpoint disproved and nobody repairs yet.`, whyNot(mine));
    if (!mine.applied) refuse("not-reopened", `${id} is still resolved: apply the reopen first (reopen-spec on the checkpoint's audit).`, whyNot(mine));
    if (lane.length > 0) {
      refuse("lane-busy", "Merges, repairs and tracker writes go one at a time, and the lane is held.", lane.map((l) => `${l.ticket} is in its ${l.phase}`));
    }
    // Behind it, directly or through others: a ticket that passed may wait for one that was reopened.
    const graph = new Map(ctx.tickets.map((t) => [t.id, t.blockedBy]));
    const behind = [...blockersBehind(graph, id)].filter((other) => states.get(other).state !== STATE.passed);
    if (behind.length > 0) refuse("blocker-not-passed", `${id} waits for ${behind.join(", ")}, which has not passed its gate.`, behind);
    const dirty = uncommittedPaths(ctx.repo);
    if (dirty.length > 0) refuse("dirty-tree", "Commit the reopened tickets by name first: a repair's gate needs a clean tree.", dirty);
    recordFor(ctx.schedule, id).repair = { beganAt: now(), before: ctx.head };
    return {
      ticket: id,
      before: ctx.head,
      failed: mine.failed,
      seams: ctx.plan.tickets.find((t) => t.id === id).seams,
      checks: ctx.plan.checks,
      next: "Run the ticket's gate on this branch, with `before` as the base of its change review (a cumulative one), and commit the ticket by name when it resolves.",
    };
  });
}

const FINAL_NEXT = {
  "stale-audit": "Audit the whole spec again: the code or the requirements moved after this audit.",
  "dirty-tree": "Commit or set aside the listed changes, audit the spec again, then close again.",
  "spec-blocked": "Reopen what the audit disproved (schedule-checkpoint, then reopen-spec), or settle each reason with the developer, then audit the spec again.",
  "no-quality-gates": "Name the mandatory checks: config qualityGates, the plan's checks, or --check on schedule-final.",
  "quality-gate-failed": "Fix what the failing check shows on the integrated HEAD, then audit and close again.",
  "quality-gate-unrunnable": "Repair the tooling so the check runs, then close again.",
};

/**
 * The final spec gate. It runs only once every ticket passed its own gate, on a
 * fresh audit of every ticket and the spec as a whole at the HEAD that now
 * stands, with the mandatory checks run by the CLI itself. The spec is complete
 * only when it passes, and a later commit makes the verdict about another HEAD.
 * It approves nothing and changes no ticket.
 */
export async function scheduleFinal({ spec, audit: auditDir, check = [] }) {
  const ctx = context(spec);
  const { summary } = view(ctx);
  if (!summary.done) {
    refuse(
      "tickets-not-passed",
      "The final spec gate comes after every ticket passed its own gate.",
      summary.tickets.filter((t) => t.state !== STATE.passed).map((t) => `${t.ticket}: ${t.state}. ${t.why ?? t.next}`),
    );
  }
  const open = openAudit(ctx, auditDir);
  const { request } = open.wide;
  const audited = new Set(request.tickets.map(({ id }) => id));
  const missing = ctx.tickets.filter(({ id }) => !audited.has(id)).map(({ id }) => id);
  if (missing.length > 0 || (request.notDue ?? []).length > 0) {
    refuse("audit-not-full", "The final audit judges every ticket, not only those a checkpoint found resolved.", [...new Set([...missing, ...(request.notDue ?? []).map(({ id }) => id)])]);
  }

  const reasons = [];
  const block = (reason, message, details = []) => reasons.push({ reason, message, details });
  try {
    requireFresh(open);
  } catch (error) {
    if (!(error instanceof Blocked) || error.reason !== "stale-audit") throw error;
    block("stale-audit", error.message, error.details);
  }
  const dirty = uncommittedPaths(ctx.repo);
  if (dirty.length > 0) block("dirty-tree", "Uncommitted changes sit outside the reports.", dirty);
  const judged = assess(open);
  if (judged.specBlocked) block("spec-blocked", "The audit of the integrated HEAD finds a defect, an unverified criterion or a mandatory gap.", judged.reasons);

  const commands = [...new Set([...(loadConfig(ctx.repo).qualityGates ?? []), ...ctx.plan.checks, ...check])];
  const checks = [];
  // The checks mean something only on the tree that was audited, and when nothing else blocks.
  if (reasons.length === 0) {
    if (commands.length === 0) block("no-quality-gates", "No mandatory check is configured or named, so none passed.");
    for (const command of commands) checks.push(await runCheck(ctx.repo, command));
    reasons.push(...treeMovedByChecks(open));
    const failed = checks.filter((c) => c.status === "failed");
    if (failed.length > 0) block("quality-gate-failed", "A mandatory check fails on the integrated HEAD.", failed.map((c) => `${c.command} (exit ${c.exitCode})`));
  }
  const unrunnable = checks.filter((c) => c.status === "unrunnable");
  if (unrunnable.length > 0) block("quality-gate-unrunnable", "A mandatory check could not run to a verdict.", unrunnable.map((c) => c.command));

  const advisory = judged.gaps.filter(({ blocking }) => !blocking);
  const warned = summary.tickets.filter((t) => t.outcome === OUTCOME.warnings).map((t) => t.ticket);
  let outcome = OUTCOME.complete;
  if (unrunnable.length > 0) outcome = OUTCOME.failed;
  else if (reasons.length > 0) outcome = OUTCOME.blocked;
  else if (advisory.length > 0 || warned.length > 0) outcome = OUTCOME.warnings;

  const closed = {
    schemaVersion: 1,
    outcome,
    reasons,
    nextAction: resolves(outcome)
      ? "The spec is complete on this HEAD. Reports may be committed: that does not retire this verdict. Nothing here merges or marks a pull request ready: that is the developer's."
      : FINAL_NEXT[reasons[0]?.reason] ?? "Repair the tooling and close again.",
    spec: request.spec.path,
    audit: { runId: request.runId, branch: request.branch, targetSha: request.targetSha },
    advisory,
    ticketsWithWarnings: warned,
    gates: checks.map(({ command, status: result, exitCode }) => ({ command, status: result, exitCode })),
    closedAt: now(),
  };
  mkdirSync(open.run.reportDir, { recursive: true });
  const finalJson = join(open.run.reportDir, "FINAL.json");
  const finalMarkdown = join(open.run.reportDir, "FINAL.md");
  writeAtomically(finalJson, jsonText(closed));
  writeAtomically(finalMarkdown, renderFinal(closed));
  await change({ spec }, ({ ctx: locked }) => {
    locked.schedule.final = {
      at: closed.closedAt,
      runId: request.runId,
      targetSha: request.targetSha,
      outcome,
      reasons: reasons.map(({ reason, message }) => `${reason}: ${message}`),
    };
  });
  return { ...closed, finalJson, finalMarkdown };
}

function renderFinal(s) {
  const bullets = (items, show) => (items.length === 0 ? ["- none"] : items.map((item) => `- ${show(item)}`));
  return [
    `# Final spec gate: ${s.outcome}`,
    "",
    `- Spec: ${oneLine(s.spec)}`,
    `- Audit: ${s.audit.runId} at ${s.audit.targetSha} on ${oneLine(s.audit.branch)}`,
    `- Next action: ${oneLine(s.nextAction)}`,
    "",
    "## Reasons",
    ...bullets(s.reasons, (r) => `${r.reason}: ${oneLine(r.message)} ${r.details.map(oneLine).join("; ")}`),
    "",
    "## Advisory gaps",
    ...bullets(s.advisory, (g) => `${g.id}: ${g.kind}. ${oneLine(g.evidence)}`),
    "",
    "## Tickets that closed with warnings",
    ...bullets(s.ticketsWithWarnings, (t) => t),
    "",
    "## Quality gates",
    ...bullets(s.gates, (g) => `${oneLine(g.command)}: ${g.status}`),
    "",
  ].join("\n");
}

const samePath = (a, b) => {
  const real = (path) => (existsSync(path) ? realpathSync(path) : path);
  return real(a) === real(b);
};

/**
 * The worktrees and branches this run made, and which may go. One may only when
 * its ticket passed its own gate, the run merged it, the worktree is on its own
 * branch with nothing uncommitted, and every commit of the branch is in HEAD.
 * Anything else, a blocked ticket's work above all, is kept with the reason.
 * Read only: the orchestrator runs the commands it names, and `git branch -d`
 * refuses a branch that is not merged, which is a second check.
 */
export function scheduleCleanup({ spec }) {
  const ctx = context(spec);
  const { states } = view(ctx);
  const known = worktreePaths(ctx.repo);
  const remove = [];
  const keep = [];
  const gone = [];
  for (const record of ctx.schedule.tickets.filter((r) => r.started)) {
    const { worktree, branch } = record.started;
    const id = record.ticket;
    const tip = (() => {
      try {
        return resolveCommit(ctx.repo, `refs/heads/${branch}`);
      } catch {
        return null;
      }
    })();
    const registered = known.find((w) => samePath(w.path, worktree));
    if (!registered && tip === null) {
      gone.push({ ticket: id, worktree, branch });
      continue;
    }
    const why = [];
    const state = states.get(id).state;
    if (state !== STATE.passed) why.push(`its ticket is ${state}, so its work is kept`);
    else if (!record.merge?.endedAt) why.push("this run did not merge it");
    if (registered) {
      if (registered.branch !== `refs/heads/${branch}`) why.push(`the worktree is on ${registered.branch ?? "a detached HEAD"}, not on ${branch}`);
      const dirty = uncommittedPaths(registered.path);
      if (dirty.length > 0) why.push(`it holds uncommitted work: ${dirty.join(", ")}`);
    }
    if (tip !== null && !isAncestor(ctx.repo, tip, ctx.head)) why.push(`${branch} holds commits that ${ctx.branch} does not`);
    if (why.length > 0) {
      keep.push({ ticket: id, worktree, branch, why });
    } else {
      remove.push({
        ticket: id,
        worktree,
        branch,
        commands: [...(registered ? [`git worktree remove ${registered.path}`] : []), ...(tip === null ? [] : [`git branch -d ${branch}`])],
      });
    }
  }
  return {
    spec: ctx.located.path,
    head: ctx.head,
    remove,
    keep,
    gone,
    next: remove.length === 0 ? "Nothing is safe to remove yet." : "Run each command of `remove` from the integration worktree. Nothing in `keep` is touched.",
  };
}
