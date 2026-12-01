// One function per subcommand. Each returns the JSON the CLI prints on success.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
import { Blocked, UsageError } from "./outcome.mjs";
import { schemaErrors, schemaPath } from "./schema.mjs";
import { acceptanceCriteria, locateTicket } from "./ticket.mjs";

const SHIPPED_ADAPTERS = fileURLToPath(new URL("../../adapters", import.meta.url));

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;
const writeJson = (path, value) => writeFileSync(path, jsonText(value));

const newRunId = () =>
  `${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}-${randomBytes(3).toString("hex")}`;

/** Copies a requirements document into the run, so the reviewer reads exactly what was hashed. */
function pinDocument(repo, targetSha, path, runDir, bytes = readFileSync(join(repo, path))) {
  const copyPath = join(runDir, "requirements", basename(path));
  writeFileSync(copyPath, bytes);
  const matchesTargetSha = committedBytes(repo, targetSha, path)?.equals(bytes) ?? false;
  return { path, sha256: sha256(bytes), matchesTargetSha, copyPath };
}

const auditId = (number) => `AUDIT-${String(number).padStart(3, "0")}`;
const requestPathOf = (runDir, reviewId) => join(runDir, `${reviewId}.request.json`);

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
    reportSchemaPath: schemaPath("audit-report"),
    requestedAt: new Date().toISOString(),
  };

  const reviews = Array.from({ length: count }, (_, index) => {
    const reviewId = auditId(index + 1);
    // A clone each: what one reviewer writes, no other reviewer sees.
    const snapshotPath = join(runDir, "snapshots", reviewId);
    cloneSnapshot(repo, targetSha, snapshotPath);
    const reportPath = join(runDir, `${reviewId}.report.json`);
    const requestPath = requestPathOf(runDir, reviewId);
    writeJson(requestPath, { ...pinned, reviewId, snapshotPath, reportPath });
    return { reviewId, requestPath, snapshotPath, reportPath };
  });
  writeJson(join(runDir, "run.json"), {
    repository: repo,
    reviewIds: reviews.map(({ reviewId }) => reviewId),
    reportDir: join(repo, featureDir, "reviews", id, runId),
  });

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

/** A review still waiting for its report. */
function loadReview(runDir, reviewId) {
  const run = openRun(runDir);
  const opened = openReview(run, namedReview(run, reviewId));
  requireUnrecorded(opened.reportJson);
  return opened;
}

function requireMode({ reviewer }, mode, instead) {
  if (reviewer.mode !== mode) {
    throw new Blocked("wrong-reviewer-mode", `The reviewer mode is ${reviewer.mode}. ${instead}`);
  }
}

/** The text a superseding decision may be quoted from. */
export function decisionReader(repository, { spec, targetSha }) {
  return (path) => {
    // The spec as the user has it, which the tracker may not commit.
    if (path === spec?.path) {
      const bytes = readFileSync(spec.copyPath);
      return sha256(bytes) === spec.sha256 ? bytes.toString("utf8") : null;
    }
    return committedBytes(repository, targetSha, path)?.toString("utf8") ?? null;
  };
}

/** Checks a reply, then writes its record into the feature's reviews area. */
function writeRecord({ repository, request, runDir, reportDir, reportJson }, reply) {
  const report = acceptReport(request, reply, decisionReader(repository, request));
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
      // Only server-side evidence from a host could upgrade this.
      modelEvidence: "requested-unverified",
    },
    requestedAt: request.requestedAt,
    recordedAt: new Date().toISOString(),
    verificationBlocked: unverifiedIds(report.criteria),
    report,
  };

  mkdirSync(reportDir, { recursive: true });
  const reportMarkdown = join(reportDir, `${request.reviewId}.md`);
  // The lock sits in the run, so a killed write leaves nothing in the repository.
  withLock(join(runDir, `${request.reviewId}.lock`), "report-locked", () => {
    requireUnrecorded(reportJson);
    writeAtomically(reportMarkdown, renderMarkdown(record));
    // Last, because the JSON is what says the review is recorded.
    writeAtomically(reportJson, jsonText(record));
  });

  return {
    reportJson,
    reportMarkdown,
    branch: record.branch,
    targetSha: record.targetSha,
    reviewer: record.reviewer,
    counts: countResults(report.criteria),
  };
}

export function record({ "run-dir": runDir, review }) {
  const loaded = loadReview(runDir, review);
  const { request } = loaded;
  requireMode(request, "internal", "Use `run`, so the report comes from the configured adapter.");
  if (!existsSync(request.reportPath)) {
    throw new Blocked("report-missing", `The reviewer wrote no report at ${request.reportPath}.`);
  }
  return writeRecord(loaded, readFileSync(request.reportPath, "utf8"));
}

/** The reply of the configured adapter, run as a process. */
function runAdapter({ request, requestPath }, adaptersDir) {
  const { adapter, requestedModel } = request.reviewer;
  const unavailable = (detail) =>
    new Blocked("reviewer-unavailable", `The ${adapter} reviewer adapter cannot run.`, [detail]);

  const definitionPath = join(resolve(adaptersDir), `${adapter}.json`);
  if (!existsSync(definitionPath)) throw unavailable(`there is no ${definitionPath}`);
  const { argv } = readJson(definitionPath);

  const values = {
    request: requestPath,
    model: requestedModel,
    snapshot: request.snapshotPath,
    schema: request.reportSchemaPath,
  };
  // An argument array and no shell, so nothing in a value is ever interpreted.
  const [command, ...args] = argv.map((arg) =>
    arg.replace(/\{(request|model|snapshot|schema)\}/g, (_, key) => values[key]),
  );
  const result = spawnSync(command, args, {
    cwd: request.snapshotPath,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error?.code === "ENOENT") throw unavailable(`${command} was not found`);
  if (result.error || result.status !== 0) {
    // The adapter's own output is left out: it could carry credentials.
    throw new Blocked("reviewer-failed", `The ${adapter} reviewer adapter did not finish.`, [
      result.error?.message ?? `exit status ${result.status ?? result.signal}`,
    ]);
  }
  return result.stdout;
}

export function run({ "run-dir": runDir, review, "adapters-dir": adaptersDir = SHIPPED_ADAPTERS }) {
  const loaded = loadReview(runDir, review);
  const { request } = loaded;
  requireMode(request, "external-cli", "Dispatch a subagent, then use `record`.");
  const reply = runAdapter(loaded, adaptersDir);
  writeAtomically(request.reportPath, reply);
  return writeRecord(loaded, reply);
}
