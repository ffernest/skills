// The commands of a spec-wide audit: `prepare-spec` pins one HEAD and prepares an
// acceptance audit of every ticket plus one spec-wide audit; `spec-status` reads
// what the recorded reviews found and changes no ticket; `reopen-spec` applies it
// to the tickets; `create-ticket` makes a proposed remediation ticket once the
// user has approved it. Every ticket is judged by its own audit, so a ticket is
// reopened only for a defect its own criteria show.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { AUDIT_INSTRUCTIONS, SPEC_INSTRUCTIONS } from "./adapter.mjs";
import { inline, list, unverifiedIds } from "./audit-report.mjs";
import { withLock, writeAtomically } from "./files.mjs";
import { freshBudget } from "./ledger.mjs";
import { gitDirectory, pinHead, uncommittedPaths } from "./git.mjs";
import { decide, distinct, documentChange } from "./lifecycle.mjs";
import { Blocked, UsageError } from "./outcome.mjs";
import { pinBase, pinDocument, sharedRequest, createRun, writeReviews } from "./pinning.mjs";
import { recordedReport } from "./record.mjs";
import { jsonText, openReview, openRun } from "./run.mjs";
import { schemaPath } from "./schema.mjs";
import { assertNoSecrets } from "./secrets.mjs";
import {
  STATUS,
  acceptanceCriteria,
  blockedByNumbers,
  criteriaItems,
  locateTicket,
  readTicket,
  rewriteTicket,
  statusLine,
} from "./ticket.mjs";

const WIDE = "SPEC-AUDIT";
const auditId = (number) => `AUDIT-${String(number).padStart(3, "0")}`;
export const numberOf = (id) => Number(id.match(/^(\d+)-/)?.[1]);

export function locateSpec(repo, spec) {
  const absolute = resolve(process.cwd(), spec);
  if (!existsSync(absolute) || !statSync(absolute).isFile()) {
    throw new Blocked("spec-not-found", `There is no spec file at ${spec}.`);
  }
  const path = relative(repo, realpathSync(absolute));
  if (!/^\.scratch\/[^/]+\/spec\.md$/.test(path)) {
    throw new Blocked("spec-location", `${path} is not a spec. Specs live at .scratch/<feature>/spec.md.`);
  }
  return { path, id: "spec", featureDir: dirname(path), specPath: path };
}

/** The paths, relative to the repository, of a feature's ticket files, in order. */
export function ticketPaths(repo, featureDir) {
  const dir = join(repo, featureDir, "issues");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^\d+-.+\.md$/.test(name))
    .sort()
    .map((name) => join(featureDir, "issues", name));
}

/**
 * `resolvedOnly` is the audit of an integration checkpoint: only the tickets that
 * are `resolved` are audited, and the open ones are named as not due, so that the
 * spec-wide reviewer does not report work nobody has built yet as a gap.
 */
export function prepareSpec({ spec, isolate = false, "resolved-only": resolvedOnly = false }) {
  const pin = pinBase({ isolate });
  const { repo, targetSha, uncommitted } = pin;
  const located = locateSpec(repo, spec);
  const paths = ticketPaths(repo, located.featureDir);

  const tickets = [];
  const skipped = [];
  const notDue = [];
  for (const file of paths) {
    const { path, id } = locateTicket(repo, join(repo, file), process.cwd());
    const source = readTicket(join(repo, path));
    const status = statusLine(source).status;
    // Closed as not planned: nothing of it is left to audit.
    if (status === STATUS.wontfix) skipped.push(id);
    else if (resolvedOnly && status !== STATUS.resolved) notDue.push({ id, path, bytes: Buffer.from(source) });
    else tickets.push({ id, path, source, bytes: Buffer.from(source), criteria: acceptanceCriteria(source) });
  }
  if (tickets.length === 0) {
    throw new Blocked(
      "no-tickets",
      resolvedOnly
        ? `${located.featureDir}/issues has no resolved ticket to audit.`
        : `${located.featureDir}/issues has no ticket to audit.`,
    );
  }
  const bare = tickets.filter(({ criteria }) => criteria.length === 0).map(({ id }) => id);
  if (bare.length > 0) {
    throw new Blocked("no-criteria", `${bare.join(", ")} has no acceptance criteria to audit.`, bare);
  }

  const run = createRun();
  // Read from the working tree, so the edits of these documents are seen.
  const named = new Set([located.path, ...paths]);
  const common = {
    ...sharedRequest({ ...pin, excludedChanges: uncommitted.filter((path) => !named.has(path)) }, run),
    spec: pinDocument(repo, targetSha, located.path, run.runDir),
  };
  const byNumber = new Map(tickets.map(({ id }) => [numberOf(id), id]));
  const pinned = tickets.map((ticket) => ({
    ...ticket,
    pinned: pinDocument(repo, targetSha, ticket.path, run.runDir, ticket.bytes),
    blockedBy: distinct(
      blockedByNumbers(ticket.source)
        .map((number) => byNumber.get(number))
        .filter((id) => id && id !== ticket.id),
    ),
  }));

  const audits = pinned.map(({ id, pinned: document, criteria }, index) => ({
    reviewId: auditId(index + 1),
    request: {
      operation: "acceptance-audit",
      axis: "acceptance",
      instructionsPath: AUDIT_INSTRUCTIONS,
      reportSchemaPath: schemaPath("audit-report"),
      ticket: document,
      criteria,
    },
    summary: { ticket: id },
  }));
  const wide = {
    reviewId: WIDE,
    request: {
      operation: "spec-audit",
      axis: "spec-wide",
      instructionsPath: SPEC_INSTRUCTIONS,
      reportSchemaPath: schemaPath("spec-audit-report"),
      // Every file of the feature, closed tickets too: a proposal numbers from here.
      lastTicketNumber: lastNumber(repo, located.featureDir),
      ...(resolvedOnly
        ? { notDue: notDue.map(({ id, path, bytes }) => ({ id, ...pinDocument(repo, targetSha, path, run.runDir, bytes) })) }
        : {}),
      tickets: pinned.map(({ id, pinned: document, blockedBy, criteria }) => ({
        id,
        ...document,
        blockedBy,
        criteria,
      })),
    },
  };
  const reviews = writeReviews({ ...pin, located }, run, common, [...audits, wide]);
  return {
    runId: run.runId,
    runDir: run.runDir,
    spec: located.path,
    branch: pin.branch,
    targetSha,
    reviews,
    skipped,
    ...(resolvedOnly ? { notDue: notDue.map(({ id }) => id) } : {}),
    reviewer: common.reviewer,
    excludedChanges: common.excludedChanges,
  };
}

/** A spec run, with every review of it opened. */
export function openSpecRun(runDir) {
  const run = openRun(runDir);
  const reviews = run.reviewIds.map((reviewId) => openReview(run, reviewId));
  const wide = reviews.find(({ request }) => request.operation === "spec-audit");
  const audits = reviews.filter(({ request }) => request.operation === "acceptance-audit");
  if (!wide || audits.length + 1 !== reviews.length) {
    throw new Blocked(
      "wrong-operation",
      "This run is not a spec audit. Use `prepare-spec` for one, or `reopen` for a ticket's own audit.",
    );
  }
  return { run, repository: run.repository, wide, audits };
}

const SEVERITY = ["minor", "major", "critical"];
const locationText = ({ path, line }) => (line === null ? path : `${path}:${line}`);

/**
 * Findings that share a location are one entry, whichever review reported them:
 * the strongest severity, and every source and every account kept.
 */
function consolidated(found) {
  const groups = new Map();
  for (const finding of found) {
    const key = finding.location.trim().toLowerCase();
    const group = groups.get(key) ?? { location: finding.location.trim(), severity: "minor", blocking: false, sources: [], citations: [], evidence: [], remedies: [] };
    groups.set(key, group);
    if (SEVERITY.indexOf(finding.severity) > SEVERITY.indexOf(group.severity)) group.severity = finding.severity;
    group.blocking ||= finding.blocking;
    group.sources.push({ source: finding.source, review: finding.review, criterionId: finding.criterionId });
    for (const [field, value] of [["citations", finding.citation], ["evidence", finding.evidence], ["remedies", finding.remedy]]) {
      if (!group[field].includes(value)) group[field].push(value);
    }
  }
  return [...groups.values()];
}

/** The highest ticket number in a feature, for the next to follow. */
function lastNumber(repo, featureDir) {
  return Math.max(0, ...ticketPaths(repo, featureDir).map((path) => numberOf(basename(path))));
}

const oneLine = (text) => text.replace(/\s+/g, " ").trim();
const slugOf = (title) =>
  oneLine(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50).replace(/-$/, "") || "ticket";

/** A proposed ticket as `to-tickets` writes a local one. */
function proposalFile(number, { title, whatToBuild, blockedBy, criteria }, featureDir) {
  const nn = String(number).padStart(2, "0");
  const blockers = blockedBy.map((id) => id.match(/^\d+/)?.[0] ?? id);
  return {
    path: join(featureDir, "issues", `${nn}-${slugOf(title)}.md`),
    markdown: [
      `# ${nn}: ${oneLine(title)}`,
      "",
      `**What to build:** ${oneLine(whatToBuild)}`,
      "",
      `**Blocked by:** ${blockers.join(", ") || "None (can start immediately)"}`,
      "",
      "**Status:** ready-for-agent",
      "",
      ...criteria.map((criterion) => `- [ ] ${oneLine(criterion)}`),
      "",
    ].join("\n"),
  };
}

/** Every ticket `id` waits for, directly or through others: the set holds `id` itself when a cycle returns to it. */
export function blockersBehind(blockers, id, seen = new Set()) {
  for (const blocker of blockers.get(id) ?? []) {
    if (!seen.has(blocker)) blockersBehind(blockers, blocker, seen.add(blocker));
  }
  return seen;
}

/** What the recorded reviews of a spec run say, and what applying it would do to each ticket. */
export function assess({ repository, wide, audits }) {
  const wideRecord = recordedReport(wide);
  const results = audits.map((review) => {
    const report = recordedReport(review);
    const ticket = locateTicket(repository, review.request.ticket.path, repository);
    const source = readTicket(join(repository, ticket.path));
    const before = statusLine(source).status;
    const { after, failed, questions } = decide(before, report.criteria);
    return {
      ticket: ticket.id,
      path: ticket.path,
      source,
      report,
      status: { before, after },
      failed,
      unticked: criteriaItems(source).filter(({ id, ticked }) => ticked && failed.includes(id)).map(({ id }) => id),
      questions,
      verificationBlocked: distinct(unverifiedIds(report.criteria)),
    };
  });

  const order = wide.request.tickets.map(({ id }) => id);
  const blockers = new Map(wide.request.tickets.map(({ id, blockedBy }) => [id, blockedBy]));
  // Reopened is a move out of done. A ticket that was open already, or goes to needs-info,
  // is still failing (a reason below) but was not reopened, so it reassesses no dependant.
  const reopen = results
    .filter(({ status }) => status.before === STATUS.resolved && status.after === STATUS.readyForAgent)
    .map(({ ticket }) => ticket);
  const behind = (id) => blockersBehind(blockers, id);
  const reassessed = order.flatMap((id) => {
    const via = order.filter((other) => other !== id && reopen.includes(other) && behind(id).has(other));
    if (via.length === 0) return [];
    return [{ ticket: id, blockedVia: via, outcome: reopen.includes(id) ? "reopened" : "preserved" }];
  });

  const gaps = wideRecord.gaps;
  const reasons = [
    ...results.flatMap(({ ticket, failed, verificationBlocked, questions }) => [
      ...(failed.length > 0 ? [`${ticket}: ${failed.join(", ")} failed`] : []),
      ...(verificationBlocked.length > 0 ? [`${ticket}: ${verificationBlocked.join(", ")} could not be verified`] : []),
      ...questions.map(({ id, question }) => `${ticket}: ${id} is ambiguous: ${oneLine(question)}`),
    ]),
    ...gaps.filter(({ blocking }) => blocking).map(({ id, evidence }) => `${id}: ${oneLine(evidence)}`),
  ];

  // Numbered from what the feature held at prepare, in gap order, so what the
  // user was shown does not move as other proposals are approved.
  const featureDir = dirname(dirname(results[0].path));
  const proposedTickets = gaps
    .filter(({ proposedTicket }) => proposedTicket)
    .map(({ id, proposedTicket }, index) => ({
      gap: id,
      ...proposalFile(wide.request.lastTicketNumber + index + 1, proposedTicket, featureDir),
    }));

  const findings = consolidated([
    ...results.flatMap(({ ticket, report }) =>
      report.findings.map((f) => ({ ...f, source: `${ticket} ${f.id}`, review: ticket })),
    ),
    ...gaps.map((gap) => ({
      source: `${WIDE} ${gap.id}`,
      review: WIDE,
      criterionId: null,
      severity: gap.severity,
      blocking: gap.blocking,
      location: locationText(gap.locations[0]),
      citation: gap.requirement,
      evidence: gap.evidence,
      remedy: gap.remedy,
    })),
  ]);

  const request = wide.request;
  return {
    spec: request.spec.path,
    branch: request.branch,
    targetSha: request.targetSha,
    tickets: results.map(({ ticket, status, failed, unticked, questions, verificationBlocked, report }) => ({
      ticket,
      status,
      failed,
      unticked,
      questions,
      verificationBlocked,
      counts: Object.fromEntries(
        ["PASS", "FAIL", "UNVERIFIED", "SUPERSEDED"].map((r) => [r, report.criteria.filter((c) => c.result === r).length]),
      ),
    })),
    reopen,
    reassessed,
    gaps,
    proposedTickets,
    findings,
    specBlocked: reasons.length > 0,
    reasons,
    results,
  };
}

function renderSummary(view, runId) {
  const { results, ...shown } = view;
  const lines = [
    `# Spec audit ${runId}`,
    "",
    `- Spec: ${inline(shown.spec)}`,
    `- Branch: ${inline(shown.branch)}`,
    `- Target SHA: ${shown.targetSha}`,
    `- Spec: ${shown.specBlocked ? "BLOCKED" : "no blocking defect or gap found"}`,
    ...list("Reasons", shown.reasons),
    "",
    "## Tickets",
  ];
  for (const t of shown.tickets) {
    lines.push(
      "",
      `- ${t.ticket}: ${t.status.before} to ${t.status.after}. ` +
        `${t.counts.PASS} PASS, ${t.counts.FAIL} FAIL, ${t.counts.UNVERIFIED} UNVERIFIED, ${t.counts.SUPERSEDED} SUPERSEDED`,
    );
  }
  lines.push("", ...list("Reopen", shown.reopen));
  lines.push(
    ...list("Reassessed dependants", shown.reassessed.map((r) => `${r.ticket} (via ${r.blockedVia.join(", ")}): ${r.outcome}`)),
  );
  lines.push("", "## Gaps");
  if (shown.gaps.length === 0) lines.push("", "None.");
  for (const gap of shown.gaps) {
    lines.push("", `- ${gap.id}: ${gap.kind}, ${gap.severity}${gap.blocking ? ", blocking" : ""}. ${inline(gap.evidence)}`);
  }
  lines.push("", "## Proposed tickets");
  if (shown.proposedTickets.length === 0) lines.push("", "None.");
  for (const p of shown.proposedTickets) {
    lines.push("", `### ${p.gap}: ${inline(p.path)}`, "", "Created only when the user approves it.", "", "```markdown", p.markdown.trimEnd(), "```");
  }
  lines.push("", "## Findings");
  if (shown.findings.length === 0) lines.push("", "None.");
  for (const f of shown.findings) {
    lines.push(
      "",
      `### ${inline(f.location)}: ${f.severity}, ${f.blocking ? "blocking" : "not blocking"}`,
      "",
      ...list("Sources", f.sources.map((s) => s.source)),
      ...list("Evidence", f.evidence),
      ...list("Suggested remedy", f.remedies),
    );
  }
  return `${lines.join("\n")}\n`;
}

/** Writes the consolidated result beside the reviews, and gives the view with where it went. */
function report(open, view) {
  const { results, ...kept } = view;
  const dir = open.run.reportDir;
  mkdirSync(dir, { recursive: true });
  const summaryJson = join(dir, "SUMMARY.json");
  const summaryMarkdown = join(dir, "SUMMARY.md");
  writeAtomically(summaryJson, jsonText(kept));
  writeAtomically(summaryMarkdown, renderSummary(view, open.wide.request.runId));
  return { ...kept, summaryJson, summaryMarkdown };
}

export function specStatus({ "run-dir": runDir }) {
  const open = openSpecRun(runDir);
  return { ...report(open, assess(open)), changed: false };
}

/**
 * The audit judged one pinned state: a branch at a SHA, and the bytes of the
 * spec and, unless `ticketsToo` is false, of every ticket. Nothing is changed
 * once any of them has moved on.
 */
export function requireFresh({ repository, wide, audits }, { ticketsToo = true } = {}) {
  const { request } = wide;
  const moved = [];
  const { branch, targetSha } = pinHead(repository);
  if (branch !== request.branch || targetSha !== request.targetSha) {
    moved.push(`HEAD is ${targetSha} on ${branch}, but the audit pinned ${request.targetSha} on ${request.branch}`);
  }
  const bytesOf = (path) => (existsSync(join(repository, path)) ? readFileSync(join(repository, path)) : null);
  moved.push(...documentChange(request.spec.path, request.spec, bytesOf(request.spec.path)));
  if (ticketsToo) {
    for (const { request: { ticket } } of audits) moved.push(...documentChange(ticket.path, ticket, bytesOf(ticket.path)));
  }
  if (moved.length > 0) {
    throw new Blocked(
      "stale-audit",
      "The code or requirements moved after the audit, so its results are void. Nothing was changed. Audit again.",
      moved,
    );
  }
}

/**
 * What the mandatory checks did to the audited tree, as close reasons. A check is a
 * command: it can edit source, commit, or touch the spec or a ticket, and a verdict
 * reached over code nobody audited is not a verdict. Empty when the tree is as audited.
 */
export function treeMovedByChecks(open) {
  const reasons = [];
  try {
    requireFresh(open);
  } catch (error) {
    if (!(error instanceof Blocked) || error.reason !== "stale-audit") throw error;
    reasons.push({ reason: "stale-audit", message: `A mandatory check moved the audited code or requirements. ${error.message}`, details: error.details });
  }
  const dirty = uncommittedPaths(open.repository);
  if (dirty.length > 0) {
    reasons.push({ reason: "dirty-tree", message: "A mandatory check left uncommitted changes, so the verdict is about code nobody audited.", details: dirty });
  }
  return reasons;
}

const trackerLock = (repository) => join(gitDirectory(repository), "enhanced-tracker.lock");

export async function reopenSpec({ "run-dir": runDir }) {
  const open = openSpecRun(runDir);
  const { repository } = open;
  // One lock for every ticket: the pins of all are checked before any is written.
  const view = await withLock(trackerLock(repository), "tracker-locked", async () => {
    requireFresh(open);
    const assessed = assess(open);
    for (const { path, source, status, unticked } of assessed.results) {
      const next = rewriteTicket(source, { status: status.after, untick: unticked });
      if (next === source) continue;
      // First, so a refusal leaves the ticket as it was and a rerun does it again.
      if (status.before === STATUS.resolved && status.after === STATUS.readyForAgent) {
        await freshBudget(repository, locateTicket(repository, path, repository));
      }
      writeAtomically(join(repository, path), next);
    }
    return assessed;
  });
  const changed = view.results.some(({ status, unticked }) => status.before !== status.after || unticked.length > 0);
  return { ...report(open, view), reopened: view.reopen, changed };
}

export async function createTicket({ "run-dir": runDir, gap: gapId, statement }) {
  const words = (statement ?? "").trim();
  if (words === "") throw new UsageError("create-ticket needs --statement: the user's own words approving it");
  assertNoSecrets(words);
  const open = openSpecRun(runDir);
  const { repository } = open;
  const view = assess(open);
  const gap = view.gaps.find(({ id }) => id === gapId);
  if (!gap) throw new Blocked("unknown-gap", `The spec audit of this run reported no ${gapId}.`);
  if (!gap.proposedTicket) throw new Blocked("no-proposal", `${gapId} proposes no ticket.`);

  return withLock(trackerLock(repository), "tracker-locked", () => {
    // The gap was judged against this code and spec. The tickets may have been reopened since.
    requireFresh(open, { ticketsToo: false });
    const approvals = join(open.run.reportDir, "approvals.json");
    const given = existsSync(approvals) ? JSON.parse(readFileSync(approvals, "utf8")) : [];
    if (given.some((a) => a.gap === gapId)) {
      throw new Blocked("ticket-exists", `${gapId} already has its ticket, ${given.find((a) => a.gap === gapId).ticket}.`);
    }
    // The ticket the user was shown. Its number is taken if any ticket has it now.
    const file = view.proposedTickets.find((proposal) => proposal.gap === gapId);
    const number = numberOf(basename(file.path));
    const taken = ticketPaths(repository, dirname(dirname(file.path))).filter((path) => numberOf(basename(path)) === number);
    if (taken.length > 0) {
      throw new Blocked("number-taken", `Ticket number ${number} is taken by ${taken.join(", ")}, so ${file.path} is not created.`, taken);
    }
    // Never over a file that is there.
    writeFileSync(join(repository, file.path), file.markdown, { flag: "wx" });
    mkdirSync(open.run.reportDir, { recursive: true });
    const entry = { gap: gapId, ticket: file.path, statement: words, approvedAt: new Date().toISOString() };
    writeAtomically(approvals, jsonText([...given, entry]));
    return { ticket: file.path, gap: gapId, markdown: file.markdown };
  });
}
