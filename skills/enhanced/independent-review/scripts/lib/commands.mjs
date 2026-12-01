// One function per subcommand. Each returns the JSON the CLI prints on success.
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AUDIT_INSTRUCTIONS,
  assertAuthorized,
  assertFullModelId,
  invokeAdapter,
  loadAdapter,
} from "./adapter.mjs";
import { attemptLog } from "./attempts.mjs";
import { acceptReport, countResults, renderMarkdown, unverifiedIds } from "./audit-report.mjs";
import { loadConfig } from "./config.mjs";
import { withLock, writeAtomically } from "./files.mjs";
import {
  cloneSnapshot,
  committedBytes,
  pinHead,
  repositoryRoot,
  uncommittedPaths,
} from "./git.mjs";
import { assertUntouched, takeBaseline } from "./integrity.mjs";
import { Blocked, UsageError } from "./outcome.mjs";
import { schemaErrors, schemaPath } from "./schema.mjs";
import { assertNoSecrets } from "./secrets.mjs";
import { acceptanceCriteria, locateTicket } from "./ticket.mjs";

const DEFAULT_TIMEOUT_SECONDS = 600;
const SHIPPED_ADAPTERS = fileURLToPath(new URL("../../adapters", import.meta.url));

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;
const writeJson = (path, value) => writeFileSync(path, jsonText(value));

const newRunId = () =>
  `${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}-${randomBytes(3).toString("hex")}`;

/**
 * Refuses an external reviewer config before any work starts. The model is
 * checked here for a shipped adapter, and again by `run` on the one it loads.
 */
function assertUsableReviewer(config) {
  const { mode, adapter, model } = config.reviewer;
  if (mode !== "external-cli") return;
  assertAuthorized(config, adapter);
  if (existsSync(join(SHIPPED_ADAPTERS, `${adapter}.json`))) {
    assertFullModelId(loadAdapter(SHIPPED_ADAPTERS, adapter), model);
  }
}

/** Copies a requirements document into the run, so the reviewer reads exactly what was hashed. */
function pinDocument(repo, targetSha, path, runDir, bytes = readFileSync(join(repo, path))) {
  const copyPath = join(runDir, "requirements", basename(path));
  writeFileSync(copyPath, bytes);
  const matchesTargetSha = committedBytes(repo, targetSha, path)?.equals(bytes) ?? false;
  return { path, sha256: sha256(bytes), matchesTargetSha, copyPath };
}

const auditId = (number) => `AUDIT-${String(number).padStart(3, "0")}`;
const requestPathOf = (runDir, reviewId) => join(runDir, `${reviewId}.request.json`);

/** The hash of the record the CLI wrote, kept in the run, outside the repository. */
export const receiptPath = (runDir, reviewId) => join(runDir, `${reviewId}.record.sha256`);

function reviewerCount(value) {
  if (!/^[1-9][0-9]?$/.test(value)) {
    throw new UsageError(`--reviewers is a whole number from 1 to 99, not "${value}"`);
  }
  return Number(value);
}

export function prepare({ ticket, isolate = false, reviewers = "1" }) {
  const count = reviewerCount(reviewers);
  const repo = repositoryRoot(process.cwd());
  const config = loadConfig(repo);
  assertUsableReviewer(config);
  const { path: ticketPath, id, featureDir, specPath } = locateTicket(repo, ticket, process.cwd());
  // Read once, so the criteria and the pinned hash describe the same bytes.
  const ticketBytes = readFileSync(join(repo, ticketPath));
  const criteria = acceptanceCriteria(ticketBytes.toString("utf8"));
  if (criteria.length === 0) {
    throw new Blocked("no-criteria", `${ticketPath} has no acceptance criteria to audit.`);
  }
  const { branch, targetSha } = pinHead(repo);
  const uncommitted = uncommittedPaths(repo);
  if (uncommitted.length > 0 && !isolate) {
    throw new Blocked(
      "dirty-tree",
      "The working tree has uncommitted changes. Commit them, or pass --isolate to audit the " +
        "committed HEAD without them. Do not stash or discard them.",
      uncommitted,
    );
  }
  // The ticket and spec are read from the working tree, so their edits are seen.
  const excludedChanges = uncommitted.filter((path) => path !== ticketPath && path !== specPath);

  const runId = newRunId();
  const runDir = mkdtempSync(join(tmpdir(), `enhanced-review-${runId}-`));
  mkdirSync(join(runDir, "requirements"));

  // Pinned once, so every reviewer of the run judges the same code and requirements.
  const pinned = {
    schemaVersion: 1,
    runId,
    operation: "acceptance-audit",
    axis: "acceptance",
    branch,
    targetSha,
    ticket: pinDocument(repo, targetSha, ticketPath, runDir, ticketBytes),
    spec: existsSync(join(repo, specPath))
      ? pinDocument(repo, targetSha, specPath, runDir)
      : null,
    criteria,
    reviewer: {
      mode: config.reviewer.mode,
      adapter: config.reviewer.adapter ?? null,
      requestedModel: config.reviewer.model,
    },
    excludedChanges,
    instructionsPath: AUDIT_INSTRUCTIONS,
    reportSchemaPath: schemaPath("audit-report"),
    requestedAt: new Date().toISOString(),
  };

  const reviews = Array.from({ length: count }, (_, index) => {
    const reviewId = auditId(index + 1);
    // A clone each: what one reviewer writes, no other reviewer sees.
    const snapshotPath = join(runDir, `snapshot-${reviewId}`);
    cloneSnapshot(repo, targetSha, snapshotPath);
    const reportPath = join(runDir, `${reviewId}.report.json`);
    const requestPath = requestPathOf(runDir, reviewId);
    writeJson(requestPath, { ...pinned, reviewId, snapshotPath, reportPath });
    return { reviewId, requestPath, snapshotPath, reportPath };
  });
  const state = {
    repository: repo,
    reviewIds: reviews.map(({ reviewId }) => reviewId),
    reportDir: join(repo, featureDir, "reviews", id, runId),
    timeoutSeconds: config.reviewer.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS,
  };
  writeJson(join(runDir, "run.json"), state);
  for (const { requestPath } of reviews) {
    takeBaseline(runDir, { ...state, requestPath }, readJson(requestPath));
  }

  return {
    runId,
    runDir,
    // The first review's own fields, which are all that a run of one needs.
    ...reviews[0],
    reviews,
    reportSchemaPath: pinned.reportSchemaPath,
    branch,
    targetSha,
    reviewer: pinned.reviewer,
    criteria,
    excludedChanges,
  };
}

/** A prepared run: its repository, its reviews and where their records go. */
export function openRun(runDir) {
  const directory = resolve(runDir);
  const statePath = join(directory, "run.json");
  if (!existsSync(statePath)) throw new UsageError(`${runDir} is not a run: it has no run.json`);
  return { ...readJson(statePath), runDir: directory };
}

/** One review of a run: its checked request and where its record goes. */
export function openReview(run, reviewId) {
  const requestPath = requestPathOf(run.runDir, reviewId);
  const request = readJson(requestPath);
  const errors = schemaErrors("audit-request", request);
  if (errors.length > 0) {
    throw new Blocked("request-invalid", "The run's request is damaged. Prepare again.", errors);
  }
  const reportJson = join(run.reportDir, `${reviewId}.json`);
  return { ...run, requestPath, request, reportJson };
}

function namedReview({ reviewIds }, reviewId) {
  if (reviewId === undefined && reviewIds.length === 1) return reviewIds[0];
  if (reviewIds.includes(reviewId)) return reviewId;
  throw new UsageError(`name a review of this run with --review. It has: ${reviewIds.join(", ")}`);
}

function requireUnrecorded(reportJson) {
  if (existsSync(reportJson)) {
    throw new Blocked("report-exists", `This review is already recorded at ${reportJson}.`);
  }
}

/**
 * Runs `work` on a review still waiting for its report. The review is locked for
 * as long as that takes, so no other command can attempt or record it meanwhile.
 */
function withPendingReview(runDir, reviewId, work) {
  const run = openRun(runDir);
  const id = namedReview(run, reviewId);
  // The lock sits in the run, so a killed command leaves nothing in the repository.
  return withLock(join(run.runDir, `${id}.lock`), "report-locked", () => {
    const opened = openReview(run, id);
    requireUnrecorded(opened.reportJson);
    const untouched = () => assertUntouched(run.runDir, opened, opened.request);
    return work({ ...opened, untouched, attempts: attemptLog(run.runDir, id) });
  });
}

function requireMode({ reviewer }, mode, instead) {
  if (reviewer.mode !== mode) {
    throw new Blocked("wrong-reviewer-mode", `The reviewer mode is ${reviewer.mode}. ${instead}`);
  }
}

/** What the audit judged, read back for checking a report's citations. */
export function pinnedReader(repository, { spec, targetSha }) {
  const code = (path) => committedBytes(repository, targetSha, path);
  return {
    code,
    // What a superseding decision may be quoted from.
    document(path) {
      // The spec as the user has it, which the tracker may not commit.
      if (path === spec?.path) {
        const bytes = readFileSync(spec.copyPath);
        return sha256(bytes) === spec.sha256 ? bytes.toString("utf8") : null;
      }
      return code(path)?.toString("utf8") ?? null;
    },
  };
}

// Of a subagent's model, all that is known is what was asked for.
const NO_EVIDENCE = { servedModel: null, modelEvidence: "requested-unverified" };

/** Checks a reply, then writes its record into the feature's reviews area. */
function writeRecord(review, reply, { servedModel, modelEvidence } = NO_EVIDENCE) {
  const { repository, request, runDir, reportDir, reportJson, attempts } = review;
  const report = acceptReport(request, reply, pinnedReader(repository, request));
  const reference = (document) => {
    if (!document) return null;
    const { copyPath, ...kept } = document;
    return kept;
  };
  const record = {
    schemaVersion: 1,
    runId: request.runId,
    reviewId: request.reviewId,
    operation: request.operation,
    axis: request.axis,
    branch: request.branch,
    targetSha: request.targetSha,
    ticket: reference(request.ticket),
    spec: reference(request.spec),
    criteria: request.criteria,
    excludedChanges: request.excludedChanges,
    reviewer: {
      ...request.reviewer,
      selfReportedModel: report.selfReportedModel,
      servedModel,
      // Only a parser that reads the host's own usage data upgrades this.
      modelEvidence,
    },
    ...attempts.current(),
    requestedAt: request.requestedAt,
    recordedAt: new Date().toISOString(),
    verificationBlocked: unverifiedIds(report.criteria),
    report,
  };

  mkdirSync(reportDir, { recursive: true });
  const reportMarkdown = join(reportDir, `${request.reviewId}.md`);
  const text = jsonText(record);
  writeAtomically(reportMarkdown, renderMarkdown(record));
  writeAtomically(receiptPath(runDir, request.reviewId), sha256(text));
  // Last, because the JSON is what says the review is recorded.
  writeAtomically(reportJson, text);

  return {
    reportJson,
    reportMarkdown,
    branch: record.branch,
    targetSha: record.targetSha,
    reviewer: record.reviewer,
    counts: countResults(report.criteria),
  };
}

/** The report a subagent left, recorded if it is accepted. */
function takeReport(loaded) {
  const { reportPath } = loaded.request;
  loaded.untouched();
  if (!existsSync(reportPath)) {
    throw new Blocked("report-missing", `The reviewer wrote no report at ${reportPath}.`);
  }
  const reply = readFileSync(reportPath, "utf8");
  assertNoSecrets(reply);
  return writeRecord(loaded, reply);
}

// The CLI cannot start a native subagent, so each call here counts one attempt.
export function record({ "run-dir": runDir, review }) {
  return withPendingReview(runDir, review, async (loaded) => {
    const { request, attempts } = loaded;
    requireMode(request, "internal", "Use `run`, so the report comes from the configured adapter.");
    attempts.assertOpen();
    const { attempt } = attempts.current();
    try {
      return await attempts.attempt(() => takeReport(loaded));
    } catch (error) {
      // A report holding a secret is not kept. Any other is moved aside, so the
      // next attempt cannot be answered by it.
      if (error.reason === "report-secret") {
        rmSync(request.reportPath, { force: true });
      } else if (error.attemptsLeft > 0 && existsSync(request.reportPath)) {
        renameSync(request.reportPath, `${request.reportPath}.rejected-${attempt}`);
      }
      throw error;
    }
  });
}

/** One run of the configured adapter, recorded if its report is accepted. */
async function askAdapter(loaded, adaptersDir) {
  const { request } = loaded;
  const adapter = loadAdapter(adaptersDir, request.reviewer.adapter);
  assertFullModelId(adapter, request.reviewer.requestedModel);
  loaded.untouched();
  // Read again: an ignored config can change without `untouched` seeing it.
  assertAuthorized(loadConfig(loaded.repository), adapter.id);
  let answer;
  try {
    answer = await invokeAdapter(adapter, loaded);
  } finally {
    // However the reviewer ended: a change outranks any other failure of its.
    loaded.untouched();
  }
  // A link the reviewer left at this path is removed, never written through.
  rmSync(request.reportPath, { recursive: true, force: true });
  // Checked before the reply first reaches disk.
  assertNoSecrets(answer.reply);
  writeFileSync(request.reportPath, answer.reply, { flag: "wx" });
  return writeRecord(loaded, answer.reply, answer);
}

export function run({ "run-dir": runDir, review, "adapters-dir": adaptersDir = SHIPPED_ADAPTERS }) {
  return withPendingReview(runDir, review, async (loaded) => {
    requireMode(loaded.request, "external-cli", "Dispatch a subagent, then use `record`.");
    loaded.attempts.assertOpen();
    for (;;) {
      try {
        return await loaded.attempts.attempt(() => askAdapter(loaded, adaptersDir));
      } catch (error) {
        // Only a transient refusal leaves attempts to spend.
        if (!(error.attemptsLeft > 0)) throw error;
      }
    }
  });
}
