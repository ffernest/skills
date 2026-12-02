// The external reviewer adapters. An adapter is data, in <id>.json: an argument
// template and the name of the parser (parsers.mjs) that finds the report in its
// standard output. Every way it can fail to give one is a Blocked refusal.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Blocked } from "./outcome.mjs";
import { PARSERS, PROBES } from "./parsers.mjs";
import { runProcess } from "./process.mjs";
import { schemaErrors } from "./schema.mjs";

/** How any reviewer is to audit. The request carries this path too. */
export const AUDIT_INSTRUCTIONS = fileURLToPath(
  new URL("../../audit-instructions.md", import.meta.url),
);
/** How any reviewer is to review a change. */
export const CHANGE_INSTRUCTIONS = fileURLToPath(
  new URL("../../change-instructions.md", import.meta.url),
);
/** How any reviewer is to audit a whole spec. */
export const SPEC_INSTRUCTIONS = fileURLToPath(
  new URL("../../spec-audit-instructions.md", import.meta.url),
);
const INSTRUCTIONS = {
  "acceptance-audit": AUDIT_INSTRUCTIONS,
  "change-review": CHANGE_INSTRUCTIONS,
  "spec-audit": SPEC_INSTRUCTIONS,
};
const KINDS = { "change-review": "change review", "spec-audit": "spec audit" };

const DEFAULT_PARSER = "report";
const DEFAULT_REPLY_FROM = "stdout";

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
  if (errors.length === 0 && !Object.hasOwn(PARSERS, definition.parser ?? DEFAULT_PARSER)) {
    errors.push(`adapter.parser must be one of ${Object.keys(PARSERS).join(", ")}`);
  }
  if (errors.length === 0 && definition.probe && !Object.hasOwn(PROBES, definition.probe.parser)) {
    errors.push(`adapter.probe.parser must be one of ${Object.keys(PROBES).join(", ")}`);
  }
  // The file is named in the argv or nothing writes it, and a file nobody reads is no reply.
  if (errors.length === 0) {
    const usesFile = definition.argv.some((arg) => arg.includes("{outputFile}"));
    if (usesFile !== ((definition.replyFrom ?? DEFAULT_REPLY_FROM) === "output-file")) {
      errors.push('adapter.replyFrom must be "output-file" exactly when the argv names {outputFile}');
    }
  }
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

function instructions({ id, request }) {
  const kind = KINDS[request.operation] ?? "audit";
  const path = INSTRUCTIONS[request.operation];
  if (!existsSync(path)) {
    throw unavailable(id, [`the ${kind} instructions are not installed at ${path}`]);
  }
  return readFileSync(path, "utf8").trim();
}

/** The schema in `path` without its dialect URI, which neither claude nor codex accepts. */
function schemaWithoutDialect(path) {
  const { $schema, ...schema } = JSON.parse(readFileSync(path, "utf8"));
  return schema;
}

/** The report schema as one argument. */
const inlineSchema = (path) => JSON.stringify(schemaWithoutDialect(path));

const jsonType = (value) => (Number.isInteger(value) ? "integer" : typeof value);

/**
 * The same schema for a host whose structured output wants every property
 * required (codex, through the OpenAI API). An optional property becomes a
 * required one, so the reviewer states it, as an empty list where it has nothing.
 * A bare const or enum gets the type of its (first) value, which that host also wants.
 */
function strictify(schema) {
  if (Array.isArray(schema)) return schema.map(strictify);
  if (typeof schema !== "object" || schema === null) return schema;
  const strict = Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, strictify(value)]));
  if (strict.properties) strict.required = Object.keys(strict.properties);
  const values = "const" in strict ? [strict.const] : (strict.enum ?? []);
  if (!strict.type && values.length > 0) strict.type = jsonType(values[0]);
  return strict;
}

/** Writes the report schema in that form to `target` and gives its path. */
function strictSchemaFile(path, target) {
  writeFileSync(target, JSON.stringify(strictify(schemaWithoutDialect(path))));
  return target;
}

// What each {placeholder} of an argv stands for. Only those used are evaluated,
// and schemaStrict writes the file it names.
const PLACEHOLDERS = {
  model: ({ request }) => request.reviewer.requestedModel,
  request: ({ files }) => files.request,
  outputFile: ({ files }) => files.outputFile,
  requestJson: ({ request }) => JSON.stringify(request, null, 2),
  // Every requirement copy of a run sits in one folder.
  requirements: ({ request }) => dirname((request.ticket ?? request.spec).copyPath),
  instructions,
  schema: ({ request }) => request.reportSchemaPath,
  schemaJson: ({ request }) => inlineSchema(request.reportSchemaPath),
  schemaStrict: ({ request, files }) => strictSchemaFile(request.reportSchemaPath, files.strictSchema),
};
const PLACEHOLDER = new RegExp(`\\{(${Object.keys(PLACEHOLDERS).join("|")})\\}`, "g");

/** What a reviewer that reports through a file left in it. Its stdout is only progress. */
function finalMessage(id, path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new Blocked("report-missing", `The ${id} reviewer adapter did not finish.`, [
      "it wrote no final message",
    ]);
  }
}

/**
 * Runs the adapter in a prepared run's snapshot and gives
 * {reply, servedModel, modelEvidence}.
 */
export async function invokeAdapter(adapter, { request, files, timeoutSeconds }) {
  const { id, argv, parser = DEFAULT_PARSER, replyFrom = DEFAULT_REPLY_FROM } = adapter;
  // Whatever an earlier attempt left there is not this attempt's reply.
  rmSync(files.outputFile, { recursive: true, force: true });
  // One pass, so a placeholder inside a filled-in value stays as text.
  const filled = argv.map((arg) =>
    arg.replace(PLACEHOLDER, (_, key) => PLACEHOLDERS[key]({ id, request, files })),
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
  const output = replyFrom === "stdout" ? ended.stdout : finalMessage(id, files.outputFile);
  return PARSERS[parser](output, request.reviewer.requestedModel);
}
