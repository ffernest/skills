// Keeps credentials out of reports, which are committed. A reply is checked
// before anything quotes, parses or stores it. This finds credentials of a
// recognisable shape, and those this process holds in its environment. It cannot
// tell that some other string is secret.
import { existsSync } from "node:fs";
import { Blocked } from "./outcome.mjs";

const SHAPES = [
  ["an Anthropic API key", /\bsk-ant-[\w-]{20,}/],
  ["an OpenAI API key", /\bsk-(?:(?:proj|svcacct)-[\w-]{32,}|[A-Za-z0-9]{40,})/],
  ["an AWS access key ID", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{50,})/],
  ["a Slack token", /\bxox[abprs]-[A-Za-z0-9-]{16,}/],
  ["a Google API key", /\bAIza[\w-]{35}/],
  ["a private key", /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/],
  ["a JSON web token", /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/],
];

// Names such as ANTHROPIC_API_KEY or DB_PASSWORD, with the word standing alone.
const SECRET_NAME = /(^|_)(KEY|APIKEY|TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?)(_|$)/i;
// Names such as IDENTITY_TOKEN_FILE say where a secret is kept.
const LOCATION_NAME = /_(FILE|PATH|DIR|SOCKET|SOCK)$/i;

// A short value or a number would turn up in an honest report, and so would the
// path of something that exists.
const heldSecret = ([name, value]) =>
  SECRET_NAME.test(name) &&
  !LOCATION_NAME.test(name) &&
  value.length >= 12 &&
  !/^\d+$/.test(value) &&
  !existsSync(value);

/** Every key and string in a parsed reply, with its JSON escapes undone. */
function* strings(value) {
  if (typeof value === "string") yield value;
  else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      yield key;
      yield* strings(item);
    }
  }
}

function readings(text) {
  try {
    return [text, ...strings(JSON.parse(text))];
  } catch {
    return [text];
  }
}

export const SECRET_REASON = "report-secret";

/** Blocks a reply that carries a credential, naming its kind and never itself. */
export function assertNoSecrets(reply, env = process.env) {
  const texts = readings(reply);
  const found = (test) => texts.some(test);
  const shaped = SHAPES.filter(([, shape]) => found((text) => shape.test(text)));
  const held = Object.entries(env)
    .filter(heldSecret)
    .filter(([, value]) => found((text) => text.includes(value)));
  const details = [
    ...shaped.map(([kind]) => `it holds what looks like ${kind}`),
    ...held.map(([name]) => `it holds the value of $${name}`),
  ];
  if (details.length === 0) return;
  throw new Blocked(
    SECRET_REASON,
    "The reviewer's report carries what looks like a secret, so it is rejected and not kept.",
    [...new Set(details)],
  );
}
