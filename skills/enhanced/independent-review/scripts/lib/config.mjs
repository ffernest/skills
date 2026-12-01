// The repository's reviewer configuration.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Blocked } from "./outcome.mjs";
import { schemaErrors } from "./schema.mjs";

export const CONFIG_PATH = "docs/agents/review-config.json";

export function loadConfig(repo) {
  const path = join(repo, CONFIG_PATH);
  if (!existsSync(path)) {
    throw new Blocked("config-missing", `No reviewer is configured. ${CONFIG_PATH} is missing.`);
  }
  const invalid = (details) =>
    new Blocked("config-invalid", `${CONFIG_PATH} is not a valid reviewer config.`, details);
  let config;
  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw invalid([error.message]);
  }
  const errors = schemaErrors("review-config", config);
  if (errors.length > 0) throw invalid(errors);
  const { mode, adapter, timeoutSeconds } = config.reviewer;
  if ((mode === "external-cli") !== (adapter !== undefined)) {
    throw invalid(["reviewer.adapter is required by external-cli mode and allowed by no other"]);
  }
  if (mode !== "external-cli" && timeoutSeconds !== undefined) {
    throw invalid(["reviewer.timeoutSeconds is enforced only in external-cli mode"]);
  }
  return config;
}
