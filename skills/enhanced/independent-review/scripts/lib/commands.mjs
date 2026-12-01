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
import { invokeAdapter, loadAdapter } from "./adapter.mjs";
import { attemptLog } from "./attempts.mjs";
import { acceptReport, countResults, renderMarkdown, unverifiedIds } from "./audit-report.mjs";
import { loadConfig } from "./config.mjs";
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
import { acceptanceCriteria, locateTicket } from "./ticket.mjs";

const REVIEW_ID = "AUDIT-001";
const DEFAULT_TIMEOUT_SECONDS = 600;
const SHIPPED_ADAPTERS = fileURLToPath(new URL("../../adapters", import.meta.url));

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value, options) =>
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, options);

const newRunId = () =>
  `${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}-${randomBytes(3).toString("hex")}`;

/** Copies a requirements document into the run, so the reviewer reads exactly what was hashed. */
function pinDocument(repo, targetSha, path, runDir) {
  const bytes = readFileSync(join(repo, path));
  const copyPath = join(runDir, "requirements", basename(path));
  writeFileSync(copyPath, bytes);
  const matchesTargetSha = committedBytes(repo, targetSha, path)?.equals(bytes) ?? false;
  return { path, sha256: sha256(bytes), matchesTargetSha, copyPath };
}

export function prepare({ ticket, isolate = false }) {
  const repo = repositoryRoot(process.cwd());
  const config = loadConfig(repo);
  const { path: ticketPath, id, featureDir, specPath } = locateTicket(repo, ticket, process.cwd());
  const criteria = acceptanceCriteria(readFileSync(join(repo, ticketPath), "utf8"));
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
  const snapshotPath = join(runDir, "snapshot");
  cloneSnapshot(repo, targetSha, snapshotPath);

  const request = {
    schemaVersion: 1,
    runId,
    reviewId: REVIEW_ID,
    operation: "acceptance-audit",
    axis: "acceptance",
    branch,
    targetSha,
    snapshotPath,
    ticket: pinDocument(repo, targetSha, ticketPath, runDir),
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
    reportPath: join(runDir, `${REVIEW_ID}.report.json`),
    reportSchemaPath: schemaPath("audit-report"),
    requestedAt: new Date().toISOString(),
  };
  const requestPath = join(runDir, `${REVIEW_ID}.request.json`);
  writeJson(requestPath, request);
  const state = {
    repository: repo,
    requestPath,
    reportDir: join(repo, featureDir, "reviews", id, runId),
    timeoutSeconds: config.reviewer.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS,
  };
  writeJson(join(runDir, "run.json"), state);
  takeBaseline(runDir, state, request);

  return {
    runId,
    reviewId: REVIEW_ID,
    runDir,
    requestPath,
    snapshotPath,
    reportPath: request.reportPath,
    reportSchemaPath: request.reportSchemaPath,
    branch,
    targetSha,
    reviewer: request.reviewer,
    criteria: request.criteria,
    excludedChanges: request.excludedChanges,
  };
}

/** A prepared run: its state, its checked request and where its record goes. */
export function openRun(runDir) {
  const statePath = join(resolve(runDir), "run.json");
  if (!existsSync(statePath)) throw new UsageError(`${runDir} is not a run: it has no run.json`);
  const state = readJson(statePath);
  const request = readJson(state.requestPath);
  const errors = schemaErrors("audit-request", request);
  if (errors.length > 0) {
    throw new Blocked("request-invalid", "The run's request is damaged. Prepare again.", errors);
  }
  const reportJson = join(state.reportDir, `${request.reviewId}.json`);
  return { ...state, request, reportJson };
}

/** A run still waiting for its review. */
function loadRun(runDir) {
  const opened = openRun(runDir);
  if (existsSync(opened.reportJson)) {
    throw new Blocked("report-exists", `This review is already recorded at ${opened.reportJson}.`);
  }
  const dir = resolve(runDir);
  const untouched = () => assertUntouched(dir, opened, opened.request);
  return { ...opened, untouched, attempts: attemptLog(dir) };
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
function writeRecord({ repository, request, reportDir, reportJson, attempts }, reply) {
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
    ...attempts.current(),
    requestedAt: request.requestedAt,
    recordedAt: new Date().toISOString(),
    verificationBlocked: unverifiedIds(report.criteria),
    report,
  };

  mkdirSync(reportDir, { recursive: true });
  const reportMarkdown = join(reportDir, `${request.reviewId}.md`);
  writeJson(reportJson, record, { flag: "wx" });
  writeFileSync(reportMarkdown, renderMarkdown(record), { flag: "wx" });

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
  return writeRecord(loaded, readFileSync(reportPath, "utf8"));
}

// The CLI cannot start a native subagent, so each call here counts one attempt.
export async function record({ "run-dir": runDir }) {
  const loaded = loadRun(runDir);
  const { request, attempts } = loaded;
  requireMode(request, "internal", "Use `run`, so the report comes from the configured adapter.");
  attempts.assertOpen();
  const { attempt } = attempts.current();
  try {
    return await attempts.attempt(() => takeReport(loaded));
  } catch (error) {
    // Moved aside, so the next attempt cannot be answered by this report.
    if (error.attemptsLeft > 0 && existsSync(request.reportPath)) {
      renameSync(request.reportPath, `${request.reportPath}.rejected-${attempt}`);
    }
    throw error;
  }
}

/** One run of the configured adapter, recorded if its report is accepted. */
async function askAdapter(loaded, adaptersDir) {
  const { request } = loaded;
  const adapter = loadAdapter(adaptersDir, request.reviewer.adapter);
  const values = {
    request: loaded.requestPath,
    model: request.reviewer.requestedModel,
    snapshot: request.snapshotPath,
    schema: request.reportSchemaPath,
  };
  loaded.untouched();
  let reply;
  try {
    reply = await invokeAdapter(adapter, values, {
      cwd: request.snapshotPath,
      timeoutSeconds: loaded.timeoutSeconds,
    });
  } finally {
    // However the reviewer ended: a change outranks any other failure of its.
    loaded.untouched();
  }
  // A link the reviewer left at this path is removed, never written through.
  rmSync(request.reportPath, { recursive: true, force: true });
  writeFileSync(request.reportPath, reply, { flag: "wx" });
  return writeRecord(loaded, reply);
}

export async function run({ "run-dir": runDir, "adapters-dir": adaptersDir = SHIPPED_ADAPTERS }) {
  const loaded = loadRun(runDir);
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
}
