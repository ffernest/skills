// The commands of `review-resolve-spec --mode repair`. `spec-repair-status`
// reads the audit a repair began from and says which reopened tickets may be
// repaired now, in dependency order, given how far each ticket's own gate has
// got. `spec-close` is the completion gate of the whole spec: it takes a
// re-audit of the integrated HEAD, and decides COMPLETE, COMPLETE_WITH_WARNINGS,
// BLOCKED or FAILED. Neither changes a ticket or the code. A ticket becomes
// `resolved` only through its own `gate-close`.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.mjs";
import { writeAtomically } from "./files.mjs";
import { OUTCOME, resolves } from "./gate-outcome.mjs";
import { oneLine, runCheck } from "./gate.mjs";
import { isAncestor, pinHead, repositoryRoot, uncommittedPaths } from "./git.mjs";
import { readLedger } from "./ledger.mjs";
import { decide, distinct } from "./lifecycle.mjs";
import { Blocked } from "./outcome.mjs";
import { recordedReport } from "./record.mjs";
import { jsonText } from "./run.mjs";
import { assess, blockersBehind, openSpecRun, requireFresh, treeMovedByChecks } from "./spec.mjs";
import { STATUS, locateTicket, readTicket, statusLine } from "./ticket.mjs";

const time = (iso) => Date.parse(iso);

/** The command's repository, which must be the one the run was prepared in. */
function sameRepository(repository) {
  if (repositoryRoot(process.cwd()) !== repository) {
    throw new Blocked("wrong-repository", `This run was prepared in ${repository}, not in this repository.`);
  }
}

/** What each ticket's own audit in a spec run decided of it, read from the ticket as the audit pinned it. */
export function auditResults({ repository, audits }) {
  return audits.map((review) => {
    const { id, path } = locateTicket(repository, review.request.ticket.path, repository);
    const before = statusLine(readFileSync(review.request.ticket.copyPath, "utf8")).status;
    const report = recordedReport(review);
    const { after, failed, questions } = decide(before, report.criteria);
    const unverified = distinct(report.criteria.filter((c) => c.result === "UNVERIFIED").map((c) => c.id));
    return { ticket: id, path, before, after, failed, questions, unverified };
  });
}

/**
 * What the audit a repair began from decided of each ticket, read from the
 * ticket as the audit pinned it, since the repair rewrites the ticket. A ticket
 * is **to repair** when a criterion of its own fails and an agent can act on it:
 * it was `resolved` (the audit reopened it) or is `ready-for-agent` already (an
 * earlier reopen, or an interrupted repair, which this audit then resumes). One
 * in any other status, or with a question for the user, is the user's to move.
 */
function baselineOf(open) {
  const { wide } = open;
  const { request } = wide;
  const blockers = new Map(request.tickets.map(({ id, blockedBy }) => [id, blockedBy]));
  const order = request.tickets.map(({ id }) => id);
  const results = auditResults(open);
  const toRepair = results
    .filter(
      ({ before, failed, questions }) =>
        failed.length > 0 && questions.length === 0 && (before === STATUS.resolved || before === STATUS.readyForAgent),
    )
    .map(({ ticket }) => ticket);
  const cyclic = toRepair.filter((id) => blockersBehind(blockers, id).has(id));
  if (cyclic.length > 0) {
    throw new Blocked("dependency-cycle", "The tickets to repair wait for each other, so there is no order to repair them in.", cyclic);
  }
  // A ticket follows everything it waits for: the numbers alone do not say.
  const placed = [];
  const waiting = order.filter((id) => toRepair.includes(id));
  while (waiting.length > 0) {
    const index = waiting.findIndex((id) => [...blockersBehind(blockers, id)].every((b) => !waiting.includes(b)));
    placed.push(...waiting.splice(index, 1));
  }
  return { request, blockers, order: placed, results, toRepair };
}

/** How far a ticket's own gate has got since the audit: its closing, if any, after the audit was asked for. */
function gateSince(repository, path, requestedAt) {
  const located = locateTicket(repository, path, repository);
  const ledger = readLedger(repository, located);
  const closed = ledger?.closed && time(ledger.closed.at) >= time(requestedAt) ? ledger.closed : null;
  return {
    outcome: closed?.outcome ?? null,
    closedAt: closed?.at ?? null,
    finalHead: closed?.finalHead ?? null,
    rounds: ledger?.rounds.length ?? 0,
  };
}

const currentStatus = (repository, path) => statusLine(readTicket(join(repository, path))).status;
const stoppedBy = (gate) => gate.outcome !== null && !resolves(gate.outcome);

export function specRepairStatus({ "run-dir": runDir }) {
  const open = openSpecRun(runDir);
  sameRepository(open.repository);
  const { repository } = open;
  const { request, blockers, order, results, toRepair } = baselineOf(open);

  const tickets = order.map((id) => {
    const { path, failed } = results.find(({ ticket }) => ticket === id);
    const gate = gateSince(repository, path, request.requestedAt);
    const repaired = gate.outcome !== null && resolves(gate.outcome) && currentStatus(repository, path) === STATUS.resolved;
    return { ticket: id, path, failed, gate, repaired, stopped: stoppedBy(gate) };
  });
  const byId = new Map(tickets.map((t) => [t.ticket, t]));
  const listed = tickets.map((t) => {
    // Only tickets that are themselves to repair count: others wait for nothing here.
    const behind = order.filter((id) => id !== t.ticket && blockersBehind(blockers, t.ticket).has(id));
    const pausedBy = behind.filter((id) => byId.get(id).stopped);
    const waitingFor = behind.filter((id) => !byId.get(id).repaired);
    let state = "ready";
    if (t.repaired) state = "repaired";
    else if (t.stopped) state = "blocked";
    else if (pausedBy.length > 0) state = "paused";
    else if (waitingFor.length > 0) state = "waiting";
    return { ticket: t.ticket, path: t.path, state, failed: t.failed, gate: t.gate, pausedBy, waitingFor };
  });
  const named = (state) => listed.filter((t) => t.state === state).map((t) => t.ticket);

  return {
    baseline: { runId: request.runId, branch: request.branch, targetSha: request.targetSha, requestedAt: request.requestedAt },
    spec: request.spec.path,
    order,
    tickets: listed,
    next: named("ready"),
    repaired: named("repaired"),
    waiting: named("waiting"),
    blocked: named("blocked"),
    paused: listed.filter((t) => t.state === "paused").map(({ ticket, pausedBy }) => ({ ticket, pausedBy })),
    notRepaired: results
      .filter(({ ticket, failed, questions }) => failed.length > 0 && questions.length === 0 && !toRepair.includes(ticket))
      .map(({ ticket, before, failed }) => ({
        ticket,
        status: before,
        failed,
        why: "it is neither resolved nor ready-for-agent, so only the user moves it",
      })),
    awaitingUser: results
      .filter(({ questions, unverified }) => questions.length > 0 || unverified.length > 0)
      .map(({ ticket, questions, unverified }) => ({ ticket, questions, unverified })),
    done: listed.every((t) => t.state === "repaired"),
  };
}

const NEXT_ACTION = {
  "stale-audit": "Audit the whole spec again: the code or requirements moved after the re-audit.",
  "not-a-descendant": "Audit the spec again at the current HEAD: the re-audit does not come after the baseline.",
  "dirty-tree": "Commit or set aside the listed changes, audit the spec again, then close again.",
  "ticket-not-repaired": "Repair each listed ticket through its own gate, in dependency order, then audit the spec again.",
  "not-verified": "Repair what the re-audit still fails, or settle its question, then audit the spec again.",
  "spec-blocked": "Repair or settle each reason, or ask the user about the gap, then audit the spec again.",
  "no-quality-gates": "Name the mandatory checks: config qualityGates, or --check on spec-close.",
  "quality-gate-failed": "Fix what the failing check shows on the integrated HEAD, then audit and close again.",
  "quality-gate-unrunnable": "Repair the tooling so the check runs, then close again.",
};

/** Why each ticket to repair is not yet repaired, or nothing when its gate resolved it. */
function unrepaired(repository, { ticket, path }, requestedAt) {
  const gate = gateSince(repository, path, requestedAt);
  const now = currentStatus(repository, path);
  if (gate.outcome !== null && resolves(gate.outcome) && now === STATUS.resolved) return { gate, why: null };
  if (gate.outcome === null) return { gate, why: `${ticket}: its gate has not closed since the audit that found it failing` };
  if (stoppedBy(gate)) return { gate, why: `${ticket}: its gate ended ${gate.outcome}` };
  return { gate, why: `${ticket}: its gate resolved it, but it is ${now} now` };
}

export async function specClose({ "run-dir": runDir, audit: auditDir, check = [] }) {
  const baseline = openSpecRun(runDir);
  const final = openSpecRun(auditDir);
  const { repository } = baseline;
  sameRepository(repository);
  if (final.repository !== repository) {
    throw new Blocked("wrong-repository", `${auditDir} was prepared in another repository.`);
  }
  if (final.wide.request.runId === baseline.wide.request.runId) {
    throw new Blocked("same-run", "The re-audit must be a run of its own, taken after the repairs, not the audit the repair began from.");
  }
  if (final.wide.request.spec.path !== baseline.wide.request.spec.path) {
    throw new Blocked("wrong-spec", `The re-audit judged ${final.wide.request.spec.path}, not ${baseline.wide.request.spec.path}.`);
  }

  const reasons = [];
  const block = (reason, message, details = []) => reasons.push({ reason, message, details });
  const plan = baselineOf(baseline);
  const { request } = final.wide;

  try {
    requireFresh(final);
  } catch (error) {
    if (!(error instanceof Blocked) || error.reason !== "stale-audit") throw error;
    block("stale-audit", error.message, error.details);
  }
  if (!isAncestor(repository, plan.request.targetSha, request.targetSha)) {
    block(
      "not-a-descendant",
      `The re-audit judged ${request.targetSha}, which does not descend from the baseline's ${plan.request.targetSha}.`,
    );
  }
  const dirty = uncommittedPaths(repository);
  if (dirty.length > 0) block("dirty-tree", "Uncommitted changes sit outside the reports.", dirty);

  const toRepair = plan.results.filter(({ ticket }) => plan.toRepair.includes(ticket));
  const repaired = toRepair.map((t) => ({ ticket: t.ticket, ...unrepaired(repository, t, plan.request.requestedAt) }));
  const missing = repaired.filter(({ why }) => why !== null);
  if (missing.length > 0) {
    block("ticket-not-repaired", "A reopened ticket has not been through its own gate to `resolved`.", missing.map(({ why }) => why));
  }

  // What the repair may have touched: the repaired tickets, whatever waits for one of them, and what a gap named.
  const via = new Map();
  const note = (id, why) => via.set(id, [...(via.get(id) ?? []), why]);
  for (const id of plan.toRepair) note(id, "repaired");
  for (const { id } of plan.request.tickets) {
    const behind = blockersBehind(plan.blockers, id);
    const sources = plan.toRepair.filter((other) => other !== id && behind.has(other));
    if (sources.length > 0) note(id, `dependant of ${sources.join(", ")}`);
  }
  for (const gap of recordedReport(baseline.wide).gaps) {
    for (const id of gap.tickets) note(id, `named by ${gap.id}`);
  }

  const view = assess(final);
  const audited = new Map(view.tickets.map((t) => [t.ticket, t]));
  const verified = plan.request.tickets
    .map(({ id }) => id)
    .filter((id) => via.has(id))
    .map((id) => {
      const found = audited.get(id);
      const state = !found
        ? "missing"
        : found.counts.FAIL + found.counts.UNVERIFIED > 0 || found.questions.length > 0
          ? "failing"
          : "verified";
      return { ticket: id, status: state, via: distinct(via.get(id)) };
    });
  const unproven = verified.filter(({ status }) => status !== "verified");
  if (unproven.length > 0) {
    block("not-verified", "The repair is not verified on the integrated HEAD for these tickets.", unproven.map((v) => `${v.ticket}: ${v.status} (${v.via.join("; ")})`));
  }
  if (view.specBlocked) block("spec-blocked", "The re-audit of the integrated HEAD still finds a defect or a mandatory gap.", view.reasons);

  const config = loadConfig(repository);
  const commands = [...new Set([...(config.qualityGates ?? []), ...check])];
  const checks = [];
  // The checks need the tree to be the reviewed code, and work nothing else blocks.
  if (reasons.length === 0) {
    if (commands.length === 0) block("no-quality-gates", "No mandatory check is configured or named, so none passed.");
    for (const command of commands) checks.push(await runCheck(repository, command));
    reasons.push(...treeMovedByChecks(final));
    const failed = checks.filter((c) => c.status === "failed");
    if (failed.length > 0) block("quality-gate-failed", "A mandatory check fails on the integrated HEAD.", failed.map((c) => `${c.command} (exit ${c.exitCode})`));
  }
  const unrunnable = checks.filter((c) => c.status === "unrunnable");
  if (unrunnable.length > 0) block("quality-gate-unrunnable", "A mandatory check could not run to a verdict.", unrunnable.map((c) => c.command));

  const advisory = view.gaps.filter(({ blocking }) => !blocking);
  const gateFailed = repaired.some(({ gate }) => gate.outcome === OUTCOME.failed);
  let outcome = OUTCOME.complete;
  if (unrunnable.length > 0 || gateFailed) outcome = OUTCOME.failed;
  else if (reasons.length > 0) outcome = OUTCOME.blocked;
  else if (advisory.length > 0 || repaired.some(({ gate }) => gate.outcome === OUTCOME.warnings)) outcome = OUTCOME.warnings;

  const closedAt = new Date().toISOString();
  const summary = {
    schemaVersion: 1,
    outcome,
    reasons,
    nextAction: resolves(outcome)
      ? "Commit the reports. Nothing here merges, and no ticket changed."
      : NEXT_ACTION[reasons[0]?.reason] ?? "Repair the tooling and close again.",
    spec: request.spec.path,
    baseline: { runId: plan.request.runId, targetSha: plan.request.targetSha },
    audit: { runId: request.runId, branch: request.branch, targetSha: request.targetSha },
    repaired: repaired.map(({ ticket, gate }) => ({ ticket, gate })),
    verified,
    advisory,
    gates: checks.map(({ command, status, exitCode }) => ({ command, status, exitCode })),
    finalHead: pinHead(repository).targetSha,
    closedAt,
  };
  const dir = final.run.reportDir;
  mkdirSync(dir, { recursive: true });
  const closeJson = join(dir, "CLOSE.json");
  const closeMarkdown = join(dir, "CLOSE.md");
  writeAtomically(closeJson, jsonText(summary));
  writeAtomically(closeMarkdown, renderClose(summary));
  return { ...summary, closeJson, closeMarkdown };
}

function renderClose(s) {
  const bullets = (items, show) => (items.length === 0 ? ["- none"] : items.map((item) => `- ${show(item)}`));
  return [
    `# Spec repair: ${s.outcome}`,
    "",
    `- Spec: ${oneLine(s.spec)}`,
    `- Re-audit: ${s.audit.runId} at ${s.audit.targetSha} on ${oneLine(s.audit.branch)}`,
    `- Repair began from: ${s.baseline.runId} at ${s.baseline.targetSha}`,
    `- Final HEAD: ${s.finalHead}`,
    `- Next action: ${oneLine(s.nextAction)}`,
    "",
    "## Reasons",
    ...bullets(s.reasons, (r) => `${r.reason}: ${oneLine(r.message)} ${r.details.map(oneLine).join("; ")}`),
    "",
    "## Repaired tickets",
    ...bullets(s.repaired, (r) => `${r.ticket}: gate ${r.gate.outcome ?? "not closed"}`),
    "",
    "## Verified on the integrated HEAD",
    ...bullets(s.verified, (v) => `${v.ticket}: ${v.status} (${v.via.join("; ")})`),
    "",
    "## Advisory gaps",
    ...bullets(s.advisory, (g) => `${g.id}: ${g.kind}. ${oneLine(g.evidence)}`),
    "",
    "## Quality gates",
    ...bullets(s.gates, (g) => `${oneLine(g.command)}: ${g.status}`),
    "",
  ].join("\n");
}
