// Stands in for a real reviewer: a request JSON in, a report JSON out on stdout.
//
//   node mock-adapter.mjs <request.json> <canned-report>
//
// The canned report may use $RUN_ID, $REVIEW_ID and $TARGET_SHA, which are only
// known once a run has started.
import { readFileSync } from "node:fs";

const [requestPath, cannedPath] = process.argv.slice(2);
const request = JSON.parse(readFileSync(requestPath, "utf8"));
process.stdout.write(
  readFileSync(cannedPath, "utf8")
    .replaceAll("$RUN_ID", request.runId)
    .replaceAll("$REVIEW_ID", request.reviewId)
    .replaceAll("$TARGET_SHA", request.targetSha),
);
