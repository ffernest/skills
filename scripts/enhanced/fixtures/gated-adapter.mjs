// A mock reviewer that holds its reply until every other one has started, so
// that the runs behind them reach their report writes together.
//
//   node gated-adapter.mjs <request.json> <canned-report> <gate-dir> <count>
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [requestPath, cannedPath, gate, count] = process.argv.slice(2);
const request = JSON.parse(readFileSync(requestPath, "utf8"));
const reply = readFileSync(cannedPath, "utf8")
  .replaceAll("$RUN_ID", request.runId)
  .replaceAll("$REVIEW_ID", request.reviewId)
  .replaceAll("$TARGET_SHA", request.targetSha);

writeFileSync(join(gate, String(process.pid)), "");
const deadline = Date.now() + 20_000;
while (readdirSync(gate).length < Number(count)) {
  if (Date.now() > deadline) process.exit(1);
  await sleep(5);
}
process.stdout.write(reply);
