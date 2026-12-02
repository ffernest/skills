// `prepare-change`: pins a base and HEAD, and prepares the two reviews of the
// diff between them, one for each axis. The diff is three-dot, from the
// merge-base, so a base that moved on after the branch left it counts for nothing.
import { CHANGE_INSTRUCTIONS } from "./adapter.mjs";
import { changedFiles, mergeBaseOf, resolveCommit } from "./git.mjs";
import { previousFindings } from "./ledger.mjs";
import { Blocked } from "./outcome.mjs";
import { commonRequest, createRun, pinRepository, writeReviews } from "./pinning.mjs";
import { schemaPath } from "./schema.mjs";

// One review for each axis. Their reports, IDs and snapshots never mix.
const REVIEWS = [
  { reviewId: "CHANGE-STD", axis: "standards" },
  { reviewId: "CHANGE-SPEC", axis: "spec" },
];

export function prepareChange({ ticket, base, isolate = false, cumulative = false }) {
  const pin = pinRepository({ ticket, isolate }, { criteriaRequired: false });
  const { repo, branch, targetSha } = pin;
  const baseSha = resolveCommit(repo, base);
  const mergeBase = mergeBaseOf(repo, baseSha, targetSha);
  // A repair's base is the HEAD captured before it began, so it must still lead to HEAD.
  if (cumulative && mergeBase !== baseSha) {
    throw new Blocked(
      "base-not-ancestor",
      "HEAD no longer descends from the base the repair began at, so its cumulative diff is " +
        "not what a three-dot diff compares. Nothing was reviewed.",
      [`base ${baseSha}`, `merge-base ${mergeBase}`, `HEAD ${targetSha}`],
    );
  }
  const files = changedFiles(repo, mergeBase, targetSha);
  if (files.length === 0) {
    // No review was asked of anyone: saying one happened would be false.
    return {
      changeReview: false,
      reason: "empty-diff",
      message: "The diff is empty, so no change review took place. An acceptance audit still applies.",
      branch,
      baseSha,
      mergeBase,
      targetSha,
      excludedChanges: pin.excludedChanges,
    };
  }

  const run = createRun();
  const common = {
    ...commonRequest(pin, run),
    operation: "change-review",
    instructionsPath: CHANGE_INSTRUCTIONS,
    reportSchemaPath: schemaPath("change-report"),
    baseSha,
    mergeBase,
    changedFiles: files,
  };
  const reviews = writeReviews(
    pin,
    run,
    common,
    REVIEWS.map(({ reviewId, axis }) => ({
      reviewId,
      // Each axis rules again on what its own earlier reviews left standing.
      request: {
        axis,
        previousFindings: previousFindings(pin.ledger, { operation: "change-review", axis }),
      },
      summary: { axis },
    })),
  );
  return {
    changeReview: true,
    runId: run.runId,
    runDir: run.runDir,
    reviews,
    reportSchemaPath: common.reportSchemaPath,
    branch,
    baseSha,
    mergeBase,
    targetSha,
    changedFiles: files,
    reviewer: common.reviewer,
    excludedChanges: pin.excludedChanges,
  };
}
