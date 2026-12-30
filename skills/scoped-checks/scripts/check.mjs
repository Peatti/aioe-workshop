#!/usr/bin/env node
// A project's checks, for a project with Vitest and, if it has one, Playwright. Copy it into the project, then edit
// the settings below. In package.json:
//
//   "check": "node scripts/check.mjs --full",   the full check: every test
//   "check:quick": "node scripts/check.mjs",    the quick check: what the change since OMETTO_CHECK_BASE can affect
//
// Both run one test alone when OMETTO_CHECK_ONLY names it, as the check's own output named it. Exits with the first
// failing command's code.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Changed files that can affect any test: any of them runs everything. Add the project's own shared code. */
export const RUN_EVERYTHING = [
  /^package(-lock)?\.json$/,
  /^(pnpm-lock\.yaml|yarn\.lock)$/,
  /(^|\/)(vitest|vite|playwright)\.config\.[cm]?[jt]s$/,
  /(^|\/)tsconfig[^/]*\.json$/,
  /^\.env/,
];

/** Changed files that Playwright's tests reach through the browser, not their imports. Any of them runs every one. */
export const BROWSER_SOURCES = [/^src\//, /^public\//, /^index\.html$/];

/**
 * The commands to run, each `[command, ...args]`.
 * @param {object} options
 * @param {boolean} options.full Run every test (the full check).
 * @param {string | undefined} options.base Where the change started: OMETTO_CHECK_BASE.
 * @param {string | undefined} options.only One test to run alone: OMETTO_CHECK_ONLY.
 * @param {string[]} options.changed Files changed since `base`, committed or not, and untracked ones.
 * @param {string[]} [options.deleted] Those of them deleted: their importers are no longer in the graph.
 * @param {boolean} options.playwright Whether the project has Playwright tests.
 */
export function plan({ full, base, only, changed, deleted = [], playwright }) {
  const vitest = ["npx", "vitest", "run"];
  const pw = ["npx", "playwright", "test"];
  const everything = [vitest, ...(playwright ? [pw] : [])];

  if (only) return onlyOne(only, vitest, pw) ?? everything;
  if (full || !base) return everything;
  if (deleted.length > 0) return everything;
  if (changed.some((file) => RUN_EVERYTHING.some((pattern) => pattern.test(file)))) return everything;

  const commands = [[...vitest, `--changed=${base}`, "--passWithNoTests"]];
  if (playwright) {
    commands.push(
      changed.some((file) => BROWSER_SOURCES.some((pattern) => pattern.test(file)))
        ? pw
        : [...pw, `--only-changed=${base}`, "--pass-with-no-tests"],
    );
  }
  return commands;
}

/**
 * The command that runs only the test named as Vitest (`|project| file > suite > test`, the project when it has
 * several) or Playwright (`[project] › file:line:col › test`) did; else undefined.
 */
function onlyOne(name, vitest, pw) {
  const playwright = /^\[([^\]]+)\]\s+›\s+(.+?):(\d+)(?::\d+)?\s+›/.exec(name);
  if (playwright) return [[...pw, `${playwright[2]}:${playwright[3]}`, `--project=${playwright[1]}`]];
  const vitestName = /^(?:FAIL\s+)?(?:\|([^|]+)\|\s+)?(.+?) > (.+)$/.exec(name);
  if (!vitestName) return undefined;
  const [, project, file, titles] = vitestName;
  // Vitest's -t matches the full name, its titles joined by " > ". Matching none, it skips every test and passes.
  return [[...vitest, file, "-t", `^${escapeRegExp(titles)}$`, ...(project ? [`--project=${project}`] : [])]];
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Where the change started, as the merge-base of HEAD and `base`, and the files changed since, committed or not, and
 * untracked ones, at their old and new paths, with those deleted. Undefined when git can't tell.
 */
function changeSince(base) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean);
  try {
    const [mergeBase] = git("merge-base", "HEAD", base);
    const changed = [...new Set([...git("diff", "--name-only", "--no-renames", mergeBase), ...git("ls-files", "--others", "--exclude-standard")])];
    return { base: mergeBase, changed, deleted: git("diff", "--name-only", "--no-renames", "--diff-filter=D", mergeBase) };
  } catch {
    return undefined;
  }
}

function main() {
  const full = process.argv.includes("--full");
  const only = process.env.OMETTO_CHECK_ONLY || undefined;
  const playwright = ["js", "ts", "mjs", "mts", "cjs", "cts"].some((ext) => existsSync(`playwright.config.${ext}`));
  const given = process.env.OMETTO_CHECK_BASE || undefined;
  // A base git doesn't know runs everything, as no base does.
  const change = (given && !full && !only && changeSince(given)) || { base: undefined, changed: [], deleted: [] };
  if (given && !full && !only && !change.base) console.log(`> OMETTO_CHECK_BASE ${given} is not a commit git knows here: running everything`);
  for (const [command, ...args] of plan({ full, only, playwright, ...change })) {
    console.log(`> ${command} ${args.join(" ")}`);
    const { status } = spawnSync(command, args, { stdio: "inherit", shell: process.platform === "win32" });
    if (status !== 0) process.exit(status ?? 1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
