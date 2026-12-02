// The run plan of `implement-spec-reviewed`: what the developer settled in
// pre-flight, as a sidecar report beside the other reports, so that the rest of
// the run can proceed unattended. It carries a hash of the spec and of every
// ticket's requirements. A run checks those hashes before it starts, and a plan
// they no longer match is refused, so an unattended run never acts on outdated
// answers. Ticket files are read and never written.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withLock, writeAtomically } from "./files.mjs";
import { loadConfig } from "./config.mjs";
import { gitDirectory, pinHead, repositoryRoot } from "./git.mjs";
import { Blocked } from "./outcome.mjs";
import { assertGraph, authorisable, isClosed, loadFeature, needsSeams, requirementsHash, reviewerName } from "./preflight.mjs";
import { jsonText, sha256 } from "./run.mjs";
import { schemaErrors } from "./schema.mjs";
import { assertNoSecrets } from "./secrets.mjs";
import { STATUS } from "./ticket.mjs";

const planPath = (featureDir) => join(featureDir, "reviews", "spec", "run-plan.json");

// A decision that changes a requirement is written to the spec or to an ADR,
// and a committed ADR may override the spec (ADR 1000, update of 2026-12-01).
const isAdr = (path) => /(?:^|\/)adr\/[^/]+\.md$/.test(path);

/** The reviewers the config would use, which the plan's authorised list must include. */
const configuredReviewer = ({ reviewer }) => ({
  mode: reviewer.mode,
  model: reviewer.model,
  ...(reviewer.adapter ? { adapter: reviewer.adapter } : {}),
});

function readAnswers(file) {
  let answers;
  try {
    answers = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Blocked("answers-invalid", `${file} cannot be read as the pre-flight answers.`, [error.message]);
  }
  const errors = schemaErrors("run-plan-answers", answers);
  if (errors.length > 0) {
    throw new Blocked("answers-invalid", `${file} is not a valid set of pre-flight answers.`, errors);
  }
  return answers;
}

/** Every way the answers fail to settle the spec, as readable lines. */
function problems({ answers, tickets, located, repo, config }) {
  const found = [];
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  const answered = new Map();
  for (const { ticket, seams, blocked } of answers.tickets) {
    const target = byId.get(ticket);
    if (!target) found.push(`${ticket} is no ticket of this feature`);
    else if (answered.has(ticket)) found.push(`${ticket} is answered twice`);
    else if (isClosed(target)) found.push(`${ticket} is ${target.status}: nothing is left to plan for it`);
    else if ((seams === undefined) === (blocked === undefined)) {
      found.push(`${ticket} needs either seams or a block, and not both`);
    } else if (seams !== undefined && !needsSeams(target)) {
      found.push(`${ticket} is ${target.status}, not ready-for-agent, so no implementer can be given seams for it`);
    }
    answered.set(ticket, { seams, blocked });
  }
  for (const ticket of tickets.filter(needsSeams)) {
    if (!answered.has(ticket.id)) {
      found.push(`${ticket.id} has neither confirmed seams nor a recorded block`);
    }
  }

  const { kind, every, threshold } = answers.checkpoints;
  if (kind === "merges" && every === undefined) found.push('checkpoints of kind "merges" need "every"');
  if (kind === "dependants" && threshold === undefined) found.push('checkpoints of kind "dependants" need "threshold"');
  if (kind !== "merges" && every !== undefined) found.push('"every" belongs to checkpoints of kind "merges"');
  if (kind !== "dependants" && threshold !== undefined) found.push('"threshold" belongs to checkpoints of kind "dependants"');

  const allowed = authorisable(config);
  for (const name of answers.reviewers) {
    if (!allowed.has(name)) found.push(`${name} is not in authorizedAdapters of the reviewer config, so it cannot be authorised for this run`);
  }
  const configured = reviewerName(config.reviewer);
  if (!answers.reviewers.includes(configured)) {
    found.push(`the configured reviewer (${configured}) is not among the reviewers authorised for this run`);
  }

  for (const decision of answers.decisions ?? []) {
    const label = `decision "${decision.summary}"`;
    if (decision.outcome === "settled") {
      if (!decision.writtenTo || !decision.statement) {
        found.push(`${label} is settled, so it needs writtenTo (the spec or an ADR) and the developer's own words as statement`);
      } else if (decision.writtenTo !== located.path && !isAdr(decision.writtenTo)) {
        found.push(`${label} is written to ${decision.writtenTo}, which is neither this spec nor an ADR`);
      } else if (!existsSync(join(repo, decision.writtenTo))) {
        found.push(`${label} is written to ${decision.writtenTo}, which does not exist`);
      }
    } else if (!decision.ticket || !answered.get(decision.ticket)?.blocked) {
      found.push(`${label} is open, so it must name a ticket that the answers record as blocked`);
    }
  }
  return found;
}

export async function planWrite({ spec, answers: answersFile }) {
  const repo = repositoryRoot(process.cwd());
  const { located, tickets } = loadFeature(repo, spec);
  assertGraph(tickets);
  const config = loadConfig(repo);
  const answers = readAnswers(answersFile);
  assertNoSecrets(JSON.stringify(answers));
  const found = problems({ answers, tickets, located, repo, config });
  if (found.length > 0) {
    throw new Blocked("answers-invalid", "The answers do not settle the pre-flight. Nothing was written.", found);
  }

  const said = new Map(answers.tickets.map((a) => [a.ticket, a]));
  const { branch, targetSha } = pinHead(repo);
  const plan = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    branch,
    headAtPreflight: targetSha,
    spec: { path: located.path, sha256: sha256(readFileSync(join(repo, located.path))) },
    tickets: tickets.map(({ id, path, status, source }) => {
      const { seams, blocked } = said.get(id) ?? {};
      // A ticket that is not ready is blocked by its own status, whatever else is said.
      const reason = blocked ?? (isClosed({ status }) || needsSeams({ status }) ? undefined : `status is ${status}`);
      return {
        id,
        path,
        sha256: requirementsHash(source),
        status,
        ...(seams === undefined ? {} : { seams }),
        ...(reason === undefined ? {} : { blocked: reason }),
      };
    }),
    reviewers: answers.reviewers,
    configuredReviewer: configuredReviewer(config),
    reviewerBudget: answers.reviewerBudget,
    checkpoints: answers.checkpoints,
    checks: answers.checks ?? [],
    decisions: answers.decisions ?? [],
  };
  const file = join(repo, planPath(located.featureDir));
  mkdirSync(dirname(file), { recursive: true });
  await withLock(join(gitDirectory(repo), "enhanced-run-plan.lock"), "plan-locked", () =>
    writeAtomically(file, jsonText(plan)),
  );
  return {
    plan: planPath(located.featureDir),
    tickets: plan.tickets.map(({ id, seams, blocked }) => ({ id, ...(blocked ? { blocked } : { seams: seams !== undefined }) })),
    next: "Pre-flight is done. Nothing was started.",
  };
}

/** The plan of a spec, read and checked against its schema, or a refusal that says to pre-flight. */
function readPlan(repo, located) {
  const file = join(repo, planPath(located.featureDir));
  if (!existsSync(file)) {
    throw new Blocked("plan-missing", `${located.path} has no run plan. Pre-flight it first.`);
  }
  const damaged = (details) => new Blocked("plan-invalid", `${file} is not a run plan this CLI wrote. Pre-flight again.`, details);
  let plan;
  try {
    plan = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw damaged([error.message]);
  }
  const errors = schemaErrors("run-plan", plan);
  if (errors.length > 0) throw damaged(errors);
  return plan;
}

/** Why a plan no longer fits the spec, the tickets or the reviewer config, as readable lines. */
function staleness(plan, { repo, located, tickets, config }) {
  const reasons = [];
  const now = sha256(readFileSync(join(repo, located.path)));
  if (plan.spec.sha256 !== now) reasons.push(`the spec ${located.path} changed since pre-flight`);
  const planned = new Map(plan.tickets.map((ticket) => [ticket.id, ticket]));
  for (const ticket of tickets) {
    const before = planned.get(ticket.id);
    if (!before) reasons.push(`${ticket.id} was added since pre-flight`);
    else if (before.sha256 !== requirementsHash(ticket.source)) reasons.push(`${ticket.id} changed since pre-flight`);
    // The run's own write is `resolved`. Any other move changes what the plan owes the ticket.
    else if (ticket.status !== before.status && ticket.status !== STATUS.resolved) {
      reasons.push(`${ticket.id} is ${ticket.status} now, and was ${before.status} at pre-flight`);
    }
  }
  for (const { id } of plan.tickets) {
    if (!tickets.some((ticket) => ticket.id === id)) reasons.push(`${id} was removed since pre-flight`);
  }
  const configured = configuredReviewer(config);
  if (JSON.stringify(configured) !== JSON.stringify(plan.configuredReviewer)) {
    reasons.push("the configured reviewer changed since pre-flight");
  }
  if (!plan.reviewers.includes(reviewerName(config.reviewer))) {
    reasons.push("the configured reviewer is not among the reviewers authorised in the plan");
  }
  return reasons;
}

/** The plan of a spec, with the repository, feature and tickets it was checked against, or the refusal that says to pre-flight again. */
export function validPlan(spec) {
  const repo = repositoryRoot(process.cwd());
  const { located, tickets } = loadFeature(repo, spec);
  const plan = readPlan(repo, located);
  assertGraph(tickets);
  const reasons = staleness(plan, { repo, located, tickets, config: loadConfig(repo) });
  if (reasons.length > 0) {
    throw new Blocked("plan-stale", "The run plan no longer matches the spec. Pre-flight again before any work starts.", reasons);
  }
  return { repo, located, tickets, plan };
}

export function planCheck({ spec }) {
  const { located, plan } = validPlan(spec);
  return { plan: planPath(located.featureDir), createdAt: plan.createdAt, tickets: plan.tickets, reviewers: plan.reviewers, reviewerBudget: plan.reviewerBudget, checkpoints: plan.checkpoints, checks: plan.checks };
}
