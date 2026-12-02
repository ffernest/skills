// The commands that prepare a run and get its reviews recorded. Each returns the
// JSON the CLI prints on success.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import {
  AUDIT_INSTRUCTIONS,
  assertAuthorized,
  assertFullModelId,
  invokeAdapter,
  loadAdapter,
} from "./adapter.mjs";
import { attemptLog } from "./attempts.mjs";
import { loadConfig } from "./config.mjs";
import { previousFindings } from "./ledger.mjs";
import { withLock } from "./files.mjs";
import { assertUntouched } from "./integrity.mjs";
import { Blocked, UsageError } from "./outcome.mjs";
import { SHIPPED_ADAPTERS, commonRequest, createRun, pinRepository, writeReviews } from "./pinning.mjs";
import { writeRecord } from "./record.mjs";
import { openReview, openRun, reviewFiles } from "./run.mjs";
import { schemaPath } from "./schema.mjs";
import { SECRET_REASON, assertNoSecrets } from "./secrets.mjs";

const auditId = (number) => `AUDIT-${String(number).padStart(3, "0")}`;

function reviewerCount(value) {
  if (!/^[1-9][0-9]?$/.test(value)) {
    throw new UsageError(`--reviewers is a whole number from 1 to 99, not "${value}"`);
  }
  return Number(value);
}

export function prepare({ ticket, isolate = false, reviewers = "1" }) {
  const count = reviewerCount(reviewers);
  const pin = pinRepository({ ticket, isolate }, { criteriaRequired: true });
  const run = createRun();
  const common = {
    ...commonRequest(pin, run),
    operation: "acceptance-audit",
    axis: "acceptance",
    instructionsPath: AUDIT_INSTRUCTIONS,
    reportSchemaPath: schemaPath("audit-report"),
    // What an earlier round left standing, which this audit rules on again.
    previousFindings: previousFindings(pin.ledger, { operation: "acceptance-audit", axis: "acceptance" }),
  };
  const reviews = writeReviews(
    pin,
    run,
    common,
    Array.from({ length: count }, (_, index) => ({ reviewId: auditId(index + 1), request: {} })),
  );
  return {
    runId: run.runId,
    runDir: run.runDir,
    // The first review's own fields, which are all that a run of one needs.
    ...reviews[0],
    reviews,
    reportSchemaPath: common.reportSchemaPath,
    branch: pin.branch,
    targetSha: pin.targetSha,
    reviewer: common.reviewer,
    criteria: pin.criteria,
    excludedChanges: pin.excludedChanges,
  };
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
  const { lock, attempts } = reviewFiles(run.runDir, id);
  return withLock(lock, "report-locked", () => {
    const opened = openReview(run, id);
    requireUnrecorded(opened.reportJson);
    return work({ ...opened, attempts: attemptLog(attempts) });
  });
}

function requireMode({ reviewer }, mode, instead) {
  if (reviewer.mode !== mode) {
    throw new Blocked("wrong-reviewer-mode", `The reviewer mode is ${reviewer.mode}. ${instead}`);
  }
}

/** The report a subagent left, recorded if it is accepted. */
function takeReport(loaded) {
  const { reportPath } = loaded.request;
  assertUntouched(loaded);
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
      if (error.reason === SECRET_REASON) {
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
  assertUntouched(loaded);
  // Read again: an ignored config can change without that check seeing it.
  assertAuthorized(loadConfig(loaded.repository), adapter.id);
  let answer;
  try {
    answer = await invokeAdapter(adapter, loaded);
  } finally {
    // However the reviewer ended: a change outranks any other failure of its.
    assertUntouched(loaded);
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
