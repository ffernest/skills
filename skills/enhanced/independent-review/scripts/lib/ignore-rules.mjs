// Which new files count as ignored. A run captures each tree's ignore rules when
// it is prepared and judges every later file by those alone, so a rule written
// during a review hides nothing: not a new .gitignore, not .git/info/exclude and
// not core.excludesFile.
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  excludesFileSetting,
  ignoredPaths,
  infoExcludePath,
  initRepository,
} from "./git.mjs";

function contentOf(path) {
  try {
    return readFileSync(path, "base64");
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return "";
    throw error;
  }
}

/** The file git reads for the user's own excludes when no config names one. */
function defaultExcludesFile() {
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(config, "git", "ignore");
}

/**
 * The rules in force in the tree at `root`, as data a baseline can keep.
 * `paths` lists the tree's files, tracked or not. A .gitignore that is a link is
 * left out, since git does not follow one.
 */
export function captureIgnoreRules(root, paths) {
  const perDirectory = paths
    .filter((path) => basename(path) === ".gitignore")
    .filter((path) => lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile())
    .map((path) => [path, contentOf(join(root, path))]);
  return {
    perDirectory: Object.fromEntries(perDirectory),
    exclude: contentOf(infoExcludePath(root)),
    excludesFile: contentOf(resolve(root, excludesFileSetting(root) ?? defaultExcludesFile())),
  };
}

/**
 * The `paths` that `rules` do not ignore. git decides, in an empty repository
 * made under `scratchDir` that holds those rules and nothing else.
 */
export function notIgnored(rules, paths, scratchDir) {
  if (paths.length === 0) return [];
  const tree = mkdtempSync(join(scratchDir, "ignore-rules-"));
  const put = (path, content) => {
    mkdirSync(dirname(join(tree, path)), { recursive: true });
    writeFileSync(join(tree, path), Buffer.from(content, "base64"));
  };
  try {
    initRepository(tree);
    put(".git/info/exclude", rules.exclude);
    put(".git/pinned-excludes", rules.excludesFile);
    for (const [path, content] of Object.entries(rules.perDirectory)) put(path, content);
    // git lists a nested repository as one directory, which must look like one.
    for (const path of paths.filter((each) => each.endsWith("/"))) {
      mkdirSync(join(tree, path), { recursive: true });
    }
    const ignored = ignoredPaths(tree, join(tree, ".git", "pinned-excludes"), paths);
    return paths.filter((path) => !ignored.has(path));
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}
