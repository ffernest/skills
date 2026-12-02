// A prepared run as it sits on disk: its state, the files of each of its reviews
// and each review's checked request. The run folder is outside the repository.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Blocked, UsageError } from "./outcome.mjs";
import { schemaErrors } from "./schema.mjs";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;
export const writeJson = (path, value) => writeFileSync(path, jsonText(value));
export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Where one review keeps each of its things in the run folder. */
export function reviewFiles(runDir, reviewId) {
  const named = (suffix) => join(runDir, `${reviewId}.${suffix}`);
  return {
    snapshot: join(runDir, `snapshot-${reviewId}`),
    request: named("request.json"),
    report: named("report.json"),
    // The final message of an adapter that writes one to a file (replyFrom).
    outputFile: named("final-message.txt"),
    // The report schema in the form an adapter's host enforces, made at run time.
    strictSchema: named("report-schema.json"),
    // Per review, since a run's reviews are checked at the same time.
    baseline: named("baseline.json"),
    checkIndex: named("check.index"),
    attempts: named("attempts.json"),
    // The hash of the record the CLI wrote.
    receipt: named("record.sha256"),
    lock: named("lock"),
  };
}

const statePath = (runDir) => join(runDir, "run.json");

export const saveRun = (runDir, state) => writeJson(statePath(runDir), state);

/** A prepared run: its repository, its reviews and where their records go. */
export function openRun(runDir) {
  const directory = resolve(runDir);
  if (!existsSync(statePath(directory))) {
    throw new UsageError(`${runDir} is not a run: it has no run.json`);
  }
  return { ...readJson(statePath(directory)), runDir: directory };
}

// The request schema of each operation a run can be for.
const REQUEST_SCHEMAS = {
  "acceptance-audit": "audit-request",
  "change-review": "change-request",
  "spec-audit": "spec-audit-request",
};

/** One review of a run: its files, its checked request and where its record goes. */
export function openReview(run, reviewId) {
  const files = reviewFiles(run.runDir, reviewId);
  const request = readJson(files.request);
  const errors = Object.hasOwn(REQUEST_SCHEMAS, request?.operation)
    ? schemaErrors(REQUEST_SCHEMAS[request.operation], request)
    : ["operation is not one this CLI reviews"];
  if (errors.length > 0) {
    throw new Blocked("request-invalid", "The run's request is damaged. Prepare again.", errors);
  }
  const reportJson = join(run.reportDir, `${reviewId}.json`);
  return { ...run, files, request, reportJson };
}
