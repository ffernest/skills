// What `setup-enhanced-workflows` calls: reading the reviewer config, writing it
// after the reviewer it names has been verified, and verifying it on its own.
// Nothing here touches any file but the config.
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import { SHIPPED_ADAPTERS } from "./pinning.mjs";
import { assertAuthorized, loadAdapter } from "./adapter.mjs";
import { CONFIG_PATH, configErrors, loadConfig, readConfig } from "./config.mjs";
import { writeAtomically } from "./files.mjs";
import { repositoryRoot, uncommittedPaths } from "./git.mjs";
import { Blocked, UsageError } from "./outcome.mjs";
import { PROBE_TIMEOUT_SECONDS, checkReviewer } from "./probe.mjs";

/** A whole number from the command line, which the config's schema then bounds. */
function whole(name, text) {
  if (text === undefined) return undefined;
  if (!/^\d+$/.test(text)) throw new UsageError(`--${name} must be a whole number`);
  return Number(text);
}

/** How long a probe may take, from --probe-timeout-seconds. */
function probeSeconds(options) {
  const seconds = whole("probe-timeout-seconds", options["probe-timeout-seconds"]) ?? PROBE_TIMEOUT_SECONDS;
  if (seconds < 1) throw new UsageError("--probe-timeout-seconds must be at least 1");
  return seconds;
}

const isUncommitted = (repo) => uncommittedPaths(repo).includes(CONFIG_PATH);

/** The adapters the CLI ships, and whether setup can verify each one. */
function shippedAdapters(adaptersDir) {
  return readdirSync(adaptersDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .sort()
    .map((id) => {
      try {
        return { id, verifiable: loadAdapter(adaptersDir, id).probe !== undefined };
      } catch {
        return { id, verifiable: false };
      }
    });
}

/** The config as it stands, valid or not, and the adapters that can be chosen. Changes nothing. */
export function configShow({ "adapters-dir": adaptersDir = SHIPPED_ADAPTERS }) {
  const repo = repositoryRoot(process.cwd());
  const { exists, config, errors } = readConfig(repo);
  return {
    path: CONFIG_PATH,
    exists,
    valid: exists && errors.length === 0,
    errors,
    config,
    uncommitted: exists && isUncommitted(repo),
    adapters: shippedAdapters(adaptersDir),
  };
}

/**
 * The config setup would write: what is there now, changed by what was asked and
 * nothing else. The keys come out in one fixed order, so a rerun with the same
 * answers rewrites the same bytes.
 */
function composed(current, options) {
  const { mode, model, adapter, authorize, revoke = [], "timeout-seconds": timeout, "round-budget": rounds } = options;
  const before = current?.reviewer ?? {};
  const newMode = mode ?? before.mode;
  const newModel = model ?? before.model;
  if (!newMode || !newModel) {
    throw new UsageError("config-write needs --mode and --model when there is no config to update");
  }
  const external = newMode === "external-cli";
  // What belongs to an external reviewer is kept only while the reviewer stays one.
  const newAdapter = adapter ?? (external ? before.adapter : undefined);
  // A time limit was chosen for one adapter's program, so it stays only with that adapter.
  const sameAdapter = external && newAdapter === before.adapter;
  const newTimeout = whole("timeout-seconds", timeout) ?? (sameAdapter ? before.timeoutSeconds : undefined);
  if (authorize && !external) throw new UsageError("--authorize is for an external-cli reviewer");

  const authorized = [...(current?.authorizedAdapters ?? []), ...(authorize ? [newAdapter] : [])]
    .filter((id) => id !== undefined && !revoke.includes(id));
  const gates = options["quality-gate"] ?? [];
  if (options["no-quality-gates"] && gates.length > 0) {
    throw new UsageError("--no-quality-gates and --quality-gate contradict each other");
  }
  if (options["default-round-budget"] && rounds !== undefined) {
    throw new UsageError("--default-round-budget and --round-budget contradict each other");
  }
  const qualityGates = options["no-quality-gates"] ? [] : gates.length > 0 ? gates : current?.qualityGates;
  const roundBudget = options["default-round-budget"] ? undefined : (whole("round-budget", rounds) ?? current?.roundBudget);
  return {
    version: 1,
    ...(authorized.length > 0 && { authorizedAdapters: [...new Set(authorized)] }),
    ...(roundBudget !== undefined && { roundBudget }),
    ...(qualityGates !== undefined && { qualityGates }),
    reviewer: {
      mode: newMode,
      ...(newAdapter !== undefined && { adapter: newAdapter }),
      model: newModel,
      ...(newTimeout !== undefined && { timeoutSeconds: newTimeout }),
    },
  };
}

/**
 * Writes the reviewer config in place. An external reviewer must be authorised
 * and verified (installed, logged in, serving the model) before a byte is
 * written, so a refusal leaves the config as it was.
 */
export async function configWrite(options) {
  const adaptersDir = options["adapters-dir"] ?? SHIPPED_ADAPTERS;
  const repo = repositoryRoot(process.cwd());
  const { path, exists, config: current, errors: existing } = readConfig(repo);
  if (existing.length > 0 && !options["replace-invalid"]) {
    throw new Blocked(
      "config-invalid",
      `${CONFIG_PATH} is not a valid reviewer config, so setup leaves it as it is. Fix it, or ` +
        "set up again with --replace-invalid to discard what it holds.",
      existing,
    );
  }
  const seconds = probeSeconds(options);

  const next = composed(existing.length > 0 ? null : current, options);
  const errors = configErrors(next);
  if (errors.length > 0) {
    throw new Blocked("config-invalid", "The config setup would write is not a valid reviewer config.", errors);
  }

  let check = null;
  if (next.reviewer.mode === "external-cli") {
    const { adapter, model } = next.reviewer;
    // Consent comes before anything is run: the probe is a request to the provider too.
    assertAuthorized(next, adapter);
    check = await checkReviewer({ adaptersDir, adapterId: adapter, model, timeoutSeconds: seconds });
  }

  const text = `${JSON.stringify(next, null, 2)}\n`;
  const changed = !exists || readFileSync(path, "utf8") !== text;
  if (changed) {
    mkdirSync(dirname(path), { recursive: true });
    writeAtomically(path, text);
  }
  return {
    path: CONFIG_PATH,
    created: !exists,
    changed,
    replacedInvalid: existing.length > 0,
    uncommitted: isUncommitted(repo),
    config: next,
    check,
  };
}

/** Verifies the configured reviewer the way setup does, and changes nothing. */
export async function reviewerCheck(options) {
  const adaptersDir = options["adapters-dir"] ?? SHIPPED_ADAPTERS;
  const config = loadConfig(repositoryRoot(process.cwd()));
  const { mode, adapter, model } = config.reviewer;
  if (mode === "internal") {
    return {
      mode,
      model,
      checked: false,
      message: "An internal reviewer is the host's own subagent tool. Only the host can tell whether it serves this model.",
    };
  }
  assertAuthorized(config, adapter);
  const timeoutSeconds = probeSeconds(options);
  return { mode, checked: true, check: await checkReviewer({ adaptersDir, adapterId: adapter, model, timeoutSeconds }) };
}
