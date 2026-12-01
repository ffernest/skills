// The external reviewer adapters. An adapter is data, in <id>.json: an argument
// template whose standard output is the report. Every way it can fail to give
// one is a Blocked refusal.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Blocked } from "./outcome.mjs";
import { runProcess } from "./process.mjs";
import { schemaErrors } from "./schema.mjs";

const unavailable = (id, details) =>
  new Blocked("reviewer-unavailable", `The ${id} reviewer adapter cannot run.`, details);

export function loadAdapter(adaptersDir, id) {
  const path = join(resolve(adaptersDir), `${id}.json`);
  if (!existsSync(path)) throw unavailable(id, [`there is no ${path}`]);
  let definition;
  try {
    definition = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw unavailable(id, [`${path} is not JSON: ${error.message}`]);
  }
  const errors = schemaErrors("adapter", definition);
  if (errors.length === 0 && !definition.argv[0]) errors.push("adapter.argv names no program");
  if (errors.length > 0) throw unavailable(id, errors);
  return { id, ...definition };
}

/** The adapter's reply. `values` fills the {placeholders} of its argv. */
export async function invokeAdapter({ id, argv }, values, { cwd, timeoutSeconds }) {
  const filled = argv.map((arg) =>
    arg.replace(/\{(request|model|snapshot|schema)\}/g, (_, key) => values[key]),
  );
  const ended = await runProcess(filled, { cwd, timeoutMs: timeoutSeconds * 1000 });
  const failed = (reason, detail) =>
    new Blocked(reason, `The ${id} reviewer adapter did not finish.`, [detail]);

  if (ended.error) {
    throw unavailable(id, [`${filled[0]} could not be started: ${ended.error.code}`]);
  }
  if (ended.timedOut) {
    throw failed("reviewer-timeout", `it gave no report within ${timeoutSeconds} seconds`);
  }
  if (ended.overflowed) throw failed("reviewer-failed", "its output was too large");
  // The adapter's own output is left out: it could carry credentials.
  if (ended.status !== 0) {
    throw failed("reviewer-failed", `exit status ${ended.status ?? ended.signal}`);
  }
  return ended.stdout;
}
