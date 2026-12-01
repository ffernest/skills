// How each adapter's standard output becomes {reply, servedModel,
// modelEvidence}. An adapter names one of these. Only a parser that reads the
// host's own usage data may answer anything but "requested-unverified".
import { Blocked } from "./outcome.mjs";

const unverified = (reply) => ({ reply, servedModel: null, modelEvidence: "requested-unverified" });

// Refusals reach logs, so a model name is shown only if it looks like one.
const printable = (name) => (/^[\w.:@/[\]-]{1,100}$/.test(name) ? name : "(unprintable name)");

// The output is left out of every refusal: it could carry credentials.
const unusable = (reason, detail) =>
  new Blocked(reason, "The claude reviewer's output gives no usable report.", [detail]);

function parsed(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    throw unusable("report-not-json", "claude printed something other than a JSON result");
  }
}

/** The envelope `claude -p --output-format json` prints, as of Claude Code 2.1.333. */
function claudeResult(stdout, requestedModel) {
  const envelope = parsed(stdout);
  // One key for each model the host billed a request to.
  const served = Object.keys(envelope?.modelUsage ?? {});
  // Exact matches only: any other key is a model nobody configured.
  if (served.some((model) => model !== requestedModel)) {
    throw new Blocked(
      "model-mismatch",
      "The host reports a model other than the configured one, so this report is rejected.",
      [`configured: ${printable(requestedModel)}`, `served: ${served.map(printable).join(", ")}`],
    );
  }
  const { type, subtype, is_error: isError, structured_output: report } = envelope ?? {};
  if (type !== "result" || subtype !== "success" || isError !== false) {
    throw unusable("reviewer-failed", "claude's result is not a success");
  }
  if (served.length === 0) {
    throw unusable("model-unverified", "the result has no modelUsage to say which model ran");
  }
  if (typeof report !== "object" || report === null) {
    throw unusable("report-missing", "the result has no structured_output");
  }
  return {
    reply: JSON.stringify(report),
    servedModel: served[0],
    modelEvidence: "host-verified",
  };
}

export const PARSERS = { report: unverified, "claude-result": claudeResult };
