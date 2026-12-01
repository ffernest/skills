#!/usr/bin/env node
// The helper CLI of the enhanced workflows: the one place their invariants are
// enforced. Skills call it instead of repeating its checks in prose. It uses
// only Node built-ins and git, so it runs from an installed bundle.
//
//   prepare --ticket <path> [--isolate]
//       Pins the checked-out branch's HEAD into an isolated snapshot and writes
//       the review request. A dirty tree is refused unless --isolate asks for
//       the committed HEAD alone. Uncommitted changes are left as they are.
//   run --run-dir <dir> [--adapters-dir <dir>]
//       external-cli mode: runs the configured adapter under its time limit and
//       records its report, retrying what another attempt might fix. Nothing is
//       sent unless the config's authorizedAdapters lists the adapter, which
//       prepare checks too. --adapters-dir exists for tests.
//   record --run-dir <dir>
//       internal mode: records the report a subagent wrote to the request's
//       reportPath. Each call is one attempt, and a refused report is moved
//       aside.
//   ticket-status --ticket <path>
//       Reads the ticket's status line, plain or bold, and its criteria with
//       their checkboxes. Changes nothing.
//   reopen --run-dir <dir>
//       Applies the run's recorded audit to its ticket. A FAIL unticks that
//       criterion and takes a resolved ticket to ready-for-agent. An ambiguity
//       takes a resolved or ready-for-agent ticket to needs-info. Only the
//       status value and those checkbox marks change. It never ticks a box or
//       sets resolved.
//
// A run has three attempts at its one review (lib/attempts.mjs). No report is
// accepted once the snapshot, the repository or the requirements have changed
// since prepare (lib/integrity.mjs), or if it carries what looks like a secret
// (lib/secrets.mjs).
//
// Every command prints one JSON object on stdout. Exit codes:
//   0  done                       {"ok": true, ...}
//   1  the CLI itself failed      {"ok": false, "outcome": "FAILED", "message"}
//   2  wrong command line         {"ok": false, "reason": "usage", "message"}
//   3  BLOCKED, do not work round {"ok": false, "outcome": "BLOCKED",
//                                  "reason", "message", "details"}
//      A refusal of an attempt adds "attempts", the {reason, details} of each
//      one so far, and "attemptsLeft". When that is 0 the run is closed.
import { parseArgs } from "node:util";
import { prepare, record, run } from "./lib/commands.mjs";
import { Blocked, EXIT, UsageError } from "./lib/outcome.mjs";
import { reopen, ticketStatus } from "./lib/lifecycle.mjs";

const COMMANDS = {
  prepare: { handler: prepare, required: ["ticket"], switches: ["isolate"] },
  run: { handler: run, required: ["run-dir"], optional: ["adapters-dir"] },
  record: { handler: record, required: ["run-dir"] },
  reopen: { handler: reopen, required: ["run-dir"] },
  "ticket-status": { handler: ticketStatus, required: ["ticket"] },
};

function parse([name, ...rest]) {
  if (!Object.hasOwn(COMMANDS, name ?? "")) {
    throw new UsageError(`unknown command. Use one of: ${Object.keys(COMMANDS).join(", ")}`);
  }
  const { handler, required, optional = [], switches = [] } = COMMANDS[name];
  const options = Object.fromEntries([
    ...[...required, ...optional].map((key) => [key, { type: "string" }]),
    ...switches.map((key) => [key, { type: "boolean" }]),
  ]);
  let values;
  try {
    ({ values } = parseArgs({ args: rest, options }));
  } catch (error) {
    throw new UsageError(error.message);
  }
  const missing = required.filter((key) => !values[key]);
  if (missing.length > 0) {
    throw new UsageError(`${name} needs ${missing.map((key) => `--${key}`).join(", ")}`);
  }
  return { handler, values };
}

function finish(code, body) {
  process.exitCode = code;
  process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
}

try {
  const { handler, values } = parse(process.argv.slice(2));
  finish(EXIT.ok, { ok: true, ...(await handler(values)) });
} catch (error) {
  if (error instanceof Blocked) {
    const { reason, message, details, attempts, attemptsLeft } = error;
    const refusal = { reason, message, details, attempts, attemptsLeft };
    finish(EXIT.blocked, { ok: false, outcome: "BLOCKED", ...refusal });
  } else if (error instanceof UsageError) {
    finish(EXIT.usage, { ok: false, reason: "usage", message: error.message });
  } else {
    finish(EXIT.internal, { ok: false, outcome: "FAILED", message: error.message });
  }
}
