// The external reviewer adapters. An adapter is data, in <id>.json: an argument
// template and the name of the parser (parsers.mjs) that finds the report in its
// standard output. Every way it can fail to give one is a Blocked refusal.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Blocked } from "./outcome.mjs";
import { PARSERS } from "./parsers.mjs";
import { runProcess } from "./process.mjs";
import { schemaErrors } from "./schema.mjs";

// The sibling skill that tells any reviewer how to audit.
const AUDIT_SKILL = fileURLToPath(new URL("../../../acceptance-audit/SKILL.md", import.meta.url));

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
  if (errors.length === 0 && definition.modelPattern) {
    try {
      new RegExp(definition.modelPattern);
    } catch {
      errors.push("adapter.modelPattern is not a regular expression");
    }
  }
  if (errors.length > 0) throw unavailable(id, errors);
  return { id, ...definition };
}

/** Code goes to an external reviewer only through an adapter the config authorises. */
export function assertAuthorized({ authorizedAdapters = [] }, id) {
  if (authorizedAdapters.includes(id)) return;
  throw new Blocked(
    "adapter-not-authorized",
    `Nothing is sent: the config's authorizedAdapters does not list ${id}. Only the user can ` +
      "authorise an adapter to receive this repository's code.",
  );
}

/** An adapter with a modelPattern takes full model IDs, never an alias. */
export function assertFullModelId({ id, modelPattern }, model) {
  if (!modelPattern || new RegExp(modelPattern).test(model)) return;
  throw new Blocked("config-invalid", `The ${id} reviewer adapter does not accept this model.`, [
    `reviewer.model ${JSON.stringify(model)} is not a full model ID. It must match ` +
      `${modelPattern}. An alias lets the host choose which model runs.`,
  ]);
}

function auditInstructions({ id }) {
  if (!existsSync(AUDIT_SKILL)) {
    throw unavailable(id, [`the acceptance-audit skill is not installed at ${AUDIT_SKILL}`]);
  }
  return readFileSync(AUDIT_SKILL, "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
}

/** The report schema as one argument, without the dialect URI that claude rejects. */
function inlineSchema(path) {
  const { $schema, ...schema } = JSON.parse(readFileSync(path, "utf8"));
  return JSON.stringify(schema);
}

// What each {placeholder} of an argv stands for. Only those used are evaluated.
const PLACEHOLDERS = {
  model: ({ request }) => request.reviewer.requestedModel,
  snapshot: ({ request }) => request.snapshotPath,
  request: ({ requestPath }) => requestPath,
  requestJson: ({ request }) => JSON.stringify(request, null, 2),
  requirements: ({ request }) => dirname(request.ticket.copyPath),
  instructions: auditInstructions,
  schema: ({ request }) => request.reportSchemaPath,
  schemaJson: ({ request }) => inlineSchema(request.reportSchemaPath),
};
const PLACEHOLDER = new RegExp(`\\{(${Object.keys(PLACEHOLDERS).join("|")})\\}`, "g");

/**
 * Runs the adapter in a prepared run's snapshot and gives
 * {reply, servedModel, modelEvidence}.
 */
export async function invokeAdapter(adapter, { request, requestPath, timeoutSeconds }) {
  const { id, argv, parser = "report" } = adapter;
  // One pass, so a placeholder inside a filled-in value stays as text.
  const filled = argv.map((arg) =>
    arg.replace(PLACEHOLDER, (_, key) => PLACEHOLDERS[key]({ id, request, requestPath })),
  );
  const cwd = request.snapshotPath;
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
  return PARSERS[parser](ended.stdout, request.reviewer.requestedModel);
}
