// Reads tickets in the local-markdown format that upstream `to-tickets` writes.
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { Blocked } from "./outcome.mjs";

/** Where a ticket sits, from a path relative to `cwd` or absolute. */
export function locateTicket(repo, ticket, cwd) {
  const absolute = resolve(cwd, ticket);
  if (!existsSync(absolute) || !statSync(absolute).isFile()) {
    throw new Blocked("ticket-not-found", `There is no ticket file at ${ticket}.`);
  }
  const path = relative(repo, realpathSync(absolute));
  if (!/^\.scratch\/[^/]+\/issues\/[^/]+\.md$/.test(path)) {
    throw new Blocked(
      "ticket-location",
      `${path} is not a ticket. Tickets live at .scratch/<feature>/issues/<NN>-<slug>.md.`,
    );
  }
  const featureDir = dirname(dirname(path));
  return {
    path,
    id: basename(path, ".md"),
    featureDir,
    specPath: join(featureDir, "spec.md"),
  };
}

/** The lines outside fenced code blocks. A fenced line is replaced by null. */
function unfenced(source) {
  let fence = null;
  return source.split(/\r?\n/).map((line) => {
    const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker?.startsWith(fence)) fence = null;
      return null;
    }
    if (marker) {
      fence = marker;
      return null;
    }
    return line;
  });
}

const HEADING = /^(#{1,6})\s+(.*?)\s*$/;
const TASK_ITEM = /^\s*(?:[-*+]|\d+[.)]) \[[ xX]\]\s+(.+)$/;
const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s/;

/**
 * The acceptance criteria, in file order, with IDs AC1, AC2, ...: the task list
 * items of the "Acceptance criteria" section when there is one, and otherwise
 * every task list item above "## Comments".
 */
export function acceptanceCriteria(source) {
  let lines = unfenced(source);
  const level = (line) => line?.match(HEADING)?.[1].length;
  const titled = (title) => (line) => line?.match(HEADING)?.[2].toLowerCase() === title;
  const comments = lines.findIndex(titled("comments"));
  if (comments !== -1) lines = lines.slice(0, comments);
  const start = lines.findIndex(titled("acceptance criteria"));
  if (start !== -1) {
    // Subheadings belong to the section. Only a peer or a parent ends it.
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => level(line) <= level(lines[start]));
    lines = end === -1 ? rest : rest.slice(0, end);
  }

  const texts = [];
  let open = false;
  for (const line of lines) {
    const item = line?.match(TASK_ITEM)?.[1];
    if (item) {
      texts.push(item.trim());
      open = true;
    } else if (open && line && /^\s+\S/.test(line) && !LIST_ITEM.test(line)) {
      texts[texts.length - 1] += ` ${line.trim()}`;
    } else {
      open = false;
    }
  }
  return texts.map((text, index) => ({ id: `AC${index + 1}`, text }));
}
