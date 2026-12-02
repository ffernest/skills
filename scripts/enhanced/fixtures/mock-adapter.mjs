// Stands in for a real reviewer: a request JSON in, a report JSON out on stdout.
//
//   node mock-adapter.mjs <request.json> <canned-report | plan.json> [model]
//
// A canned report may use $RUN_ID, $REVIEW_ID, $TARGET_SHA and $BASE_SHA (a
// change review's), which are only known once a run has started.
//
// A plan is {"log": <path>, "steps": [...]}. Each run adds a line to the log and
// follows the step of the same number, the last one repeating. Paths are
// relative to the snapshot. A step may hold:
//   spawnLater  {path, afterMs, escape}: leave a child that writes the file later,
//               outside this process group when escape is true
//   write       {<path>: <text>}: write files
//   remove      [<path>]
//   link        {<path>: <target>}: make symbolic links
//   git         [[<arg>]]: run git in the snapshot
//   chmod       [<path>]: make files executable
//   models      [<model>]: exit 1 unless the requested model is one of these
//   reply       print this report, an object or raw text
//   exit        exit with this status
//   hang        true: never finish
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

const [requestPath, cannedPath, model] = process.argv.slice(2);
const request = JSON.parse(readFileSync(requestPath, "utf8"));
const canned = readFileSync(cannedPath, "utf8");

const fill = (text) =>
  text
    .replaceAll("$RUN_ID", request.runId)
    .replaceAll("$REVIEW_ID", request.reviewId)
    .replaceAll("$TARGET_SHA", request.targetSha)
    .replaceAll("$BASE_SHA", request.baseSha ?? "");

function planOf(text) {
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed?.steps) ? parsed : null;
  } catch {
    return null;
  }
}

function follow(step) {
  if (step.spawnLater) {
    const { path, afterMs, escape = false } = step.spawnLater;
    const target = JSON.stringify(resolve(request.snapshotPath, path));
    const script = `setTimeout(() => require("node:fs").writeFileSync(${target}, "late"), ${afterMs})`;
    // It shares this process's stdout, as a tool started by a reviewer would.
    const stdio = ["ignore", "inherit", "inherit"];
    spawn(process.execPath, ["-e", script], { stdio, detached: escape }).unref();
  }
  for (const [path, text] of Object.entries(step.write ?? {})) {
    const target = resolve(request.snapshotPath, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, fill(text));
  }
  for (const path of step.remove ?? []) {
    rmSync(resolve(request.snapshotPath, path), { recursive: true });
  }
  for (const [path, to] of Object.entries(step.link ?? {})) {
    const link = resolve(request.snapshotPath, path);
    rmSync(link, { recursive: true, force: true });
    symlinkSync(to, link);
  }
  for (const args of step.git ?? []) spawnSync("git", args, { cwd: request.snapshotPath });
  for (const path of step.chmod ?? []) chmodSync(resolve(request.snapshotPath, path), 0o755);
  if (step.models && !step.models.includes(model)) {
    process.stderr.write(`unknown model ${model}\n`);
    process.exitCode = 1;
    return;
  }
  if (step.reply !== undefined) {
    const reply = typeof step.reply === "string" ? step.reply : JSON.stringify(step.reply);
    process.stdout.write(fill(reply));
  }
  if (step.exit !== undefined) process.exitCode = step.exit;
  if (step.hang) setInterval(() => {}, 1000);
}

const plan = planOf(canned);
if (!plan) {
  process.stdout.write(fill(canned));
} else {
  appendFileSync(plan.log, "run\n");
  const runs = readFileSync(plan.log, "utf8").trim().split("\n").length;
  follow(plan.steps[Math.min(runs, plan.steps.length) - 1]);
}
