// The scoped-checks skill (skills/scoped-checks): that it passes the AIOE library checker, and that its example check,
// scripts/check.mjs, runs what a change since OMETTO_CHECK_BASE can affect, everything for the full check, and one test
// for OMETTO_CHECK_ONLY.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { delimiter, join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { APP, AIOE, skipWithout } = require("./kit.js");

const SKILL = join(APP, "skills", "scoped-checks");
const SCRIPT = join(SKILL, "scripts", "check.mjs");
const CHECKER = join(AIOE, "spec", "library", "src", "cli.ts");

const VITEST = ["npx", "vitest", "run"];
const PLAYWRIGHT = ["npx", "playwright", "test"];
const EVERYTHING = [VITEST, PLAYWRIGHT];

const script = () => import(pathToFileURL(SCRIPT).href);

function tempFolder(t) {
  const folder = mkdtempSync(join(tmpdir(), "workshop-scoped-checks-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test("the skill passes the AIOE library checker", { skip: skipWithout(CHECKER) }, (t) => {
  // The checker checks a library, so the skill goes in one of its own, made a git repo (L1) with a library.yaml (L2).
  const library = tempFolder(t);
  cpSync(SKILL, join(library, "skills", "scoped-checks"), { recursive: true });
  writeFileSync(join(library, "library.yaml"), "spec: library/0.1\n");
  execFileSync("git", ["init", "--quiet"], { cwd: library });
  const run = spawnSync(process.execPath, [CHECKER, library], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^skill\s+skills\/scoped-checks\s+ok$/m);
});

test("the skill's front matter names its folder and says when to use it", () => {
  const text = readFileSync(join(SKILL, "SKILL.md"), "utf8");
  const front = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "";
  assert.match(front, /^name: scoped-checks$/m);
  const description = /^description: (.+)$/m.exec(front)?.[1] ?? "";
  assert.ok(description.length > 0 && description.length <= 1024);
  for (const words of ["OMETTO_CHECK_BASE", "OMETTO_CHECK_ONLY", "--changed", "--only-changed", "check-affected.ts", "full check", "too narrow"]) {
    assert.ok(text.includes(words), `SKILL.md mentions ${words}`);
  }
});

test("the quick check runs Vitest's --changed and Playwright's --only-changed from the base", async () => {
  const { plan } = await script();
  assert.deepEqual(plan({ base: "abc123", changed: ["lib/sum.js"], playwright: true }), [
    ["npx", "vitest", "run", "--changed=abc123", "--passWithNoTests"],
    ["npx", "playwright", "test", "--only-changed=abc123", "--pass-with-no-tests"],
  ]);
  assert.deepEqual(plan({ base: "abc123", changed: ["lib/sum.js"], playwright: false }), [
    ["npx", "vitest", "run", "--changed=abc123", "--passWithNoTests"],
  ]);
});

test("a change the import graph can't follow widens the quick check", async () => {
  const { plan } = await script();
  for (const file of ["package.json", "package-lock.json", "vitest.config.ts", "e2e/playwright.config.ts", "tsconfig.json", ".env.test"]) {
    assert.deepEqual(plan({ base: "abc123", changed: ["lib/sum.js", file], playwright: true }), EVERYTHING, file);
  }
  // The app Playwright's browser loads: every Playwright test, Vitest still scoped.
  assert.deepEqual(plan({ base: "abc123", changed: ["src/page.js"], playwright: true }), [
    ["npx", "vitest", "run", "--changed=abc123", "--passWithNoTests"],
    PLAYWRIGHT,
  ]);
  // A deleted file's importers are no longer in the graph.
  assert.deepEqual(plan({ base: "abc123", changed: ["lib/old.js"], deleted: ["lib/old.js"], playwright: true }), EVERYTHING);
});

test("the full check, and a quick check told no base, run everything", async () => {
  const { plan } = await script();
  assert.deepEqual(plan({ full: true, base: "abc123", changed: ["lib/sum.js"], playwright: true }), EVERYTHING);
  assert.deepEqual(plan({ changed: [], playwright: true }), EVERYTHING);
});

test("OMETTO_CHECK_ONLY runs the one test the check's output named, or everything when it can't tell", async () => {
  const { plan } = await script();
  assert.deepEqual(plan({ full: true, only: "test/sum.test.ts > sum > adds (two) numbers", changed: [], playwright: true }), [
    ["npx", "vitest", "run", "test/sum.test.ts", "-t", "^sum > adds \\(two\\) numbers$"],
  ]);
  assert.deepEqual(plan({ only: "FAIL  |unit| test/sum.test.ts > sum > adds", changed: [], playwright: false }), [
    ["npx", "vitest", "run", "test/sum.test.ts", "-t", "^sum > adds$", "--project=unit"],
  ]);
  assert.deepEqual(plan({ base: "abc123", only: "[chromium] › e2e/board.spec.ts:12:5 › board › drags a card", changed: [], playwright: true }), [
    ["npx", "playwright", "test", "e2e/board.spec.ts:12", "--project=chromium"],
  ]);
  assert.deepEqual(plan({ base: "abc123", only: "adds two numbers", changed: [], playwright: false }), [VITEST]);
});

test("the example check reads the change from git, committed, uncommitted and untracked", { skip: process.platform === "win32" }, (t) => {
  // A made-up project in a git repo of its own, and an npx that only says what it was asked to run.
  const project = tempFolder(t);
  const bin = join(project, ".bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "npx"), `#!/bin/sh\necho "ran: $*" >> "${join(project, "ran.log")}"\n`);
  chmodSync(join(bin, "npx"), 0o755);
  const git = (...args) => execFileSync("git", args, { cwd: project, encoding: "utf8" }).trim();
  git("init", "--quiet");
  git("config", "user.email", "maker@example.test");
  git("config", "user.name", "Made Up");
  writeFileSync(join(project, ".gitignore"), ".bin/\nran.log\n");
  writeFileSync(join(project, "sum.js"), "module.exports = (a, b) => a + b;\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "Start");
  const base = git("rev-parse", "HEAD");

  const check = (env, ...args) => {
    rmSync(join(project, "ran.log"), { force: true });
    const run = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: project,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, OMETTO_CHECK_BASE: "", OMETTO_CHECK_ONLY: "", ...env },
    });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    return readFileSync(join(project, "ran.log"), "utf8").trim().split("\n");
  };

  writeFileSync(join(project, "sum.js"), "module.exports = (a, b) => b + a;\n");
  writeFileSync(join(project, "sum.test.js"), "// a new test, not yet added\n");
  assert.deepEqual(check({ OMETTO_CHECK_BASE: base }), [`ran: vitest run --changed=${base} --passWithNoTests`]);

  writeFileSync(join(project, "playwright.config.js"), "module.exports = {};\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "Playwright");
  assert.deepEqual(check({ OMETTO_CHECK_BASE: base }), ["ran: vitest run", "ran: playwright test"], "a new config runs everything");
  const since = git("rev-parse", "HEAD");
  writeFileSync(join(project, "sum.js"), "module.exports = (a, b) => a + b + 0;\n");
  assert.deepEqual(check({ OMETTO_CHECK_BASE: since }), [
    `ran: vitest run --changed=${since} --passWithNoTests`,
    `ran: playwright test --only-changed=${since} --pass-with-no-tests`,
  ]);
  assert.deepEqual(check({ OMETTO_CHECK_BASE: since }, "--full"), ["ran: vitest run", "ran: playwright test"]);
  assert.deepEqual(check({ OMETTO_CHECK_BASE: "no-such-commit" }), ["ran: vitest run", "ran: playwright test"], "a base git doesn't know runs everything");

  git("add", ".");
  git("commit", "--quiet", "-m", "Sum");
  const before = git("rev-parse", "HEAD");
  git("rm", "--quiet", "sum.test.js");
  assert.deepEqual(check({ OMETTO_CHECK_BASE: before }), ["ran: vitest run", "ran: playwright test"], "a deleted file runs everything");
});
