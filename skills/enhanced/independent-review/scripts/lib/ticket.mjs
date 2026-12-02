// Reads and edits tickets in the local-markdown format that upstream
// `to-tickets` writes. An edit changes only the status value and checkbox marks.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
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

/** The ticket's text, only if writing it back gives the same bytes. */
export function readTicket(file) {
  const bytes = readFileSync(file);
  const source = bytes.toString("utf8");
  if (!Buffer.from(source).equals(bytes)) {
    throw new Blocked("ticket-encoding", `${file} is not valid UTF-8, so it cannot be rewritten.`);
  }
  return source;
}

// As Markdown reads them. A backtick fence's info string holds no backtick, so a
// line such as ```npm test``` is inline code. Only a bare fence closes one.
const OPENING_FENCE = /^\s*(?<fence>`{3,}(?=[^`]*$)|~{3,})/;
const CLOSING_FENCE = /^\s*(?<fence>`{3,}|~{3,})[ \t]*$/;

/** The lines outside fenced code blocks. A fenced line is replaced by null. */
function unfenced(source) {
  let open = null;
  return source.split(/\r?\n/).map((line) => {
    const fence = line.match(open ? CLOSING_FENCE : OPENING_FENCE)?.groups.fence;
    if (open) {
      if (fence?.startsWith(open)) open = null;
      return null;
    }
    if (fence) {
      open = fence;
      return null;
    }
    return line;
  });
}

const HEADING = /^(#{1,6})\s+(.*?)\s*$/;
const TASK_ITEM = /^(?<mark>\s*(?:[-*+]|\d+[.)]) \[)(?<box>[ xX])\]\s+(?<text>.+)$/;
const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s/;

const titled = (title) => (line) => line?.match(HEADING)?.[2].toLowerCase() === title;

/** The lines of a ticket proper: everything above "## Comments". */
function ticketLines(source) {
  const lines = unfenced(source);
  const comments = lines.findIndex(titled("comments"));
  return comments === -1 ? lines : lines.slice(0, comments);
}

/**
 * The acceptance criteria, in file order, with IDs AC1, AC2, ...: the task list
 * items of the "Acceptance criteria" section when there is one, and otherwise
 * every task list item above "## Comments". `line` indexes the source's lines.
 */
export function criteriaItems(source) {
  let lines = ticketLines(source);
  let offset = 0;
  const level = (line) => line?.match(HEADING)?.[1].length;
  const start = lines.findIndex(titled("acceptance criteria"));
  if (start !== -1) {
    // Subheadings belong to the section. Only a peer or a parent ends it.
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => level(line) <= level(lines[start]));
    lines = end === -1 ? rest : rest.slice(0, end);
    offset = start + 1;
  }

  const items = [];
  let open = false;
  lines.forEach((line, index) => {
    const item = line?.match(TASK_ITEM)?.groups;
    if (item) {
      items.push({
        id: `AC${items.length + 1}`,
        text: item.text.trim(),
        ticked: item.box !== " ",
        line: offset + index,
        boxColumn: item.mark.length,
      });
      open = true;
    } else if (open && line && /^\s+\S/.test(line) && !LIST_ITEM.test(line)) {
      items.at(-1).text += ` ${line.trim()}`;
    } else {
      open = false;
    }
  });
  return items;
}

/** What a reviewer is asked to judge. */
export const acceptanceCriteria = (source) =>
  criteriaItems(source).map(({ id, text }) => ({ id, text }));

// Plain or bold. Everything around `value` is kept as written.
const STATUS_LINE = /^(?<label>(?:\*\*Status:\*\*|Status:)[ \t]*)(?<value>.*?)(?<tail>[ \t]*)$/;

// The local tracker's words: the triage roles, and wayfinder's two.
export const STATUS = Object.freeze({
  needsTriage: "needs-triage",
  needsInfo: "needs-info",
  readyForAgent: "ready-for-agent",
  readyForHuman: "ready-for-human",
  wontfix: "wontfix",
  claimed: "claimed",
  resolved: "resolved",
});
const STATUSES = Object.values(STATUS);

/** The ticket's native status line: where it is and what it says. */
export function statusLine(source) {
  const refuse = (message) => new Blocked("status-line", message);
  const found = ticketLines(source).flatMap((text, line) => {
    const parts = text?.match(STATUS_LINE)?.groups;
    return parts ? [{ line, ...parts }] : [];
  });
  if (found.length !== 1) {
    throw refuse(
      `A ticket has one "Status:" or "**Status:**" line above "## Comments". ` +
        `This one has ${found.length}.`,
    );
  }
  const [{ line, label, value, tail }] = found;
  if (!STATUSES.includes(value)) {
    throw refuse(`"${value}" is not a status of this tracker. Use one of: ${STATUSES.join(", ")}.`);
  }
  return { line, label, tail, status: value, form: label.startsWith("**") ? "bold" : "plain" };
}

/** `source` with a new status value, the named criteria unticked and the others named ticked. */
export function rewriteTicket(source, { status, untick = [], tick = [] }) {
  // Lines sit at even indexes and keep their own line endings between them.
  const parts = source.split(/(\r?\n)/);
  const current = statusLine(source);
  parts[current.line * 2] = `${current.label}${status}${current.tail}`;
  const mark = (ids, box) => {
    for (const item of criteriaItems(source).filter(({ id }) => ids.includes(id))) {
      const line = parts[item.line * 2];
      parts[item.line * 2] = `${line.slice(0, item.boxColumn)}${box}${line.slice(item.boxColumn + 1)}`;
    }
  };
  mark(untick, " ");
  mark(tick, "x");
  return parts.join("");
}

const BLOCKED_BY_LINE = /^\s*(?:\*\*)?Blocked by:?(?:\*\*)?:?\s*(?<rest>.*)$/i;
const BLOCKED_BY_HEADING = /^#{1,6}\s+blocked by\s*$/i;

/**
 * The numbers of the tickets that gate this one, from its "Blocked by" line
 * (plain or bold) or section. A number is the start of a reference such as
 * `06`, `06-slug` or `06 (title)`. A title in parentheses is not read.
 */
export function blockedByNumbers(source) {
  const lines = ticketLines(source);
  const inline = lines.map((line) => line?.match(BLOCKED_BY_LINE)?.groups.rest).find((rest) => rest);
  let text = inline;
  if (text === undefined) {
    const start = lines.findIndex((line) => line && BLOCKED_BY_HEADING.test(line));
    if (start === -1) return [];
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => line && HEADING.test(line));
    text = (end === -1 ? rest : rest.slice(0, end)).filter(Boolean).join(", ");
  }
  const bare = text.replace(/\([^)]*\)/g, " ");
  return [...bare.matchAll(/(?<![\w-])(\d{1,4})(?![\w])(?:-[a-z0-9-]+)?/gi)].map((m) => Number(m[1]));
}
