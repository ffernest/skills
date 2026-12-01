// Validates JSON against the subset of JSON Schema that the files in
// ../../schemas use. The bundle ships without node_modules, so no library.
// An unsupported keyword throws, so a schema can never be silently half-applied.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SUPPORTED = new Set([
  "$schema",
  "title",
  "description",
  "type",
  "const",
  "enum",
  "pattern",
  "minLength",
  "minimum",
  "maximum",
  "required",
  "properties",
  "additionalProperties",
  "items",
]);

export function schemaPath(name) {
  return fileURLToPath(new URL(`../../schemas/${name}.schema.json`, import.meta.url));
}

/** Every way `value` breaks the named schema, as readable lines. */
export function schemaErrors(name, value) {
  const errors = [];
  check(JSON.parse(readFileSync(schemaPath(name), "utf8")), value, name, errors);
  return errors;
}

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return Number.isInteger(value) ? "integer" : typeof value;
}

function check(schema, value, where, errors) {
  const unsupported = Object.keys(schema).find((keyword) => !SUPPORTED.has(keyword));
  if (unsupported) throw new Error(`unsupported schema keyword: ${unsupported}`);

  const type = typeOf(value);
  const allowed = [schema.type ?? type].flat();
  if (!allowed.includes(type)) {
    errors.push(`${where} must be ${allowed.join(" or ")}, not ${type}`);
    return;
  }
  if ("const" in schema && value !== schema.const) {
    errors.push(`${where} must be ${JSON.stringify(schema.const)}`);
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${where} must be one of ${schema.enum.join(", ")}`);
  }
  if (type === "string") {
    if (value.trim().length < (schema.minLength ?? 0)) errors.push(`${where} must not be empty`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${where} must match ${schema.pattern}`);
    }
  }
  if (type === "integer" && value < (schema.minimum ?? -Infinity)) {
    errors.push(`${where} must be at least ${schema.minimum}`);
  }
  if (type === "integer" && value > (schema.maximum ?? Infinity)) {
    errors.push(`${where} must be at most ${schema.maximum}`);
  }
  if (type === "array" && schema.items) {
    value.forEach((item, index) => check(schema.items, item, `${where}[${index}]`, errors));
  }
  if (type === "object") {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push(`${where}.${key} is missing`);
    }
    for (const [key, item] of Object.entries(value)) {
      if (Object.hasOwn(schema.properties ?? {}, key)) {
        check(schema.properties[key], item, `${where}.${key}`, errors);
      } else if (schema.additionalProperties === false) {
        errors.push(`${where}.${key} is not an allowed field`);
      }
    }
  }
}
