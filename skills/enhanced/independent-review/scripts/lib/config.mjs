// The repository's reviewer configuration.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Blocked } from "./outcome.mjs";
import { schemaErrors } from "./schema.mjs";

export const CONFIG_PATH = "docs/agents/review-config.json";

/** Every way `config` is not a reviewer config: the schema's, and the rules it cannot say. */
export function configErrors(config) {
  const errors = schemaErrors("review-config", config);
  if (errors.length > 0) return errors;
  const { mode, adapter, timeoutSeconds } = config.reviewer;
  if ((mode === "external-cli") !== (adapter !== undefined)) {
    errors.push("reviewer.adapter is required by external-cli mode and allowed by no other");
  } else if (mode !== "external-cli" && timeoutSeconds !== undefined) {
    errors.push("reviewer.timeoutSeconds is enforced only in external-cli mode");
  }
  return errors;
}

/**
 * What the config file holds, without refusing anything: `exists`, the parsed
 * `config` (null when it is missing or unreadable) and the `errors` that make it
 * invalid. A config is valid when it exists and has no error.
 */
export function readConfig(repo) {
  const path = join(repo, CONFIG_PATH);
  if (!existsSync(path)) return { path, exists: false, config: null, errors: [] };
  let config;
  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return { path, exists: true, config: null, errors: [error.message] };
  }
  return { path, exists: true, config, errors: configErrors(config) };
}

export function loadConfig(repo) {
  const { exists, config, errors } = readConfig(repo);
  if (!exists) {
    throw new Blocked("config-missing", `No reviewer is configured. ${CONFIG_PATH} is missing.`);
  }
  if (errors.length > 0) {
    throw new Blocked("config-invalid", `${CONFIG_PATH} is not a valid reviewer config.`, errors);
  }
  return config;
}
