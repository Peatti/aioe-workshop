---
name: scoped-checks
description: Write a project's quick check, scoped to what a change can affect from OMETTO_CHECK_BASE, beside its full check. Use when a project needs a check:quick script, its checks are slow for AFK runs or Merge, or a quick check missed a failure the full check caught.
license: MIT
---

# Scoped checks

Ometto runs two checks of a project ([ADR-0025](https://github.com/Peatti/aioe/blob/main/docs/adr/0025-workshop-software-work-in-ometto.md)):

- The **quick check**, `npm run check:quick` (else `npm run check`), once per AFK ticket and on a project chat's Merge. It is told where the change started, a commit, in `OMETTO_CHECK_BASE`, and runs only the tests the change since then can affect.
- The **full check**, `npm run check`, once per AFK run before its push. It runs every test. It is the safety net under the quick check: what the quick check's scope missed, it catches, and the run then holds back the ticket that broke it. A quick check that is too narrow costs a held-back ticket; one that is too wide only costs time.

Both may be run again with `OMETTO_CHECK_ONLY` set to one failing test's name, as the check's own output named it (Vitest's `file > suite > test`, after its `FAIL` and with `|project| ` first when it has several; Playwright's `[project] › file:line:col › test`), to tell a flaky test from a real failure and to find the ticket that broke the full check. A check that reads it runs that test alone, and must fail when it fails: Vitest's `-t` matching no test skips them all and passes, so match the titles as Vitest joins them, with ` > `. One that doesn't read it runs everything, which works, slowly.

## Steps

1. **Read the project's tests**: the runners, where each kind of test lives, the shared code most things import (config, setup files, fixtures, a design system), and the code tests reach without importing it (an app served to Playwright's browser, files read at run time). Done when you can say, for each source folder, which tests can fail when it changes.
2. **Write the check.** Start from [`scripts/check.mjs`](scripts/check.mjs), a working example for Vitest and Playwright, copied to the project's `scripts/`. Edit `RUN_EVERYTHING` to the files any test can depend on, and `BROWSER_SOURCES` to the code Playwright's tests reach through the browser. Wire `check` (with `--full`) and `check:quick` in `package.json`. For other runners, keep the same shape: the full check runs everything, and the quick check takes `OMETTO_CHECK_BASE` and runs everything when it is unset or unknown to git. Done when every change from step 1 that can fail a test another way than through an import runs everything, or the tests it can fail.
   - Vitest: `vitest run --changed=<base> --passWithNoTests` runs the test files whose import graph reaches a file changed since `<base>`, committed or not. A change to its config, or to `package.json`, runs everything (its `forceRerunTriggers`).
   - Playwright: `playwright test --only-changed=<base> --pass-with-no-tests` runs the test files changed since `<base>`, and those importing a changed file. It cannot see the app under test, so a change there runs every Playwright test, or those for that part of the app.
   - Jest: `jest --changedSince=<base>`.
   - A project of several packages: map each changed file to its package, and run the tests of that package and every package that depends on it. AIOE's [`scripts/check-affected.ts`](https://github.com/Peatti/aioe/blob/main/scripts/check-affected.ts), with its plan in [`scripts/affected.ts`](https://github.com/Peatti/aioe/blob/main/scripts/affected.ts), is the fuller model: workspaces and what depends on them, a lockfile change that only moved versions, and which slow suites a quick check leaves to the full one.
3. **Try it on real changes**: set `OMETTO_CHECK_BASE` to a commit a few back, and run `npm run check:quick` for a change to one leaf file, to shared code, and to config. Done when each runs the tests you named in step 1 for it, and `OMETTO_CHECK_ONLY` set to a test's name from a failing run's output runs that test alone.

## When the scope is too narrow

The quick check trusts the import graph and the diff. Run everything when a change reaches tests another way:

- config, setup files, the lockfile, environment files, test fixtures and snapshots read from disk;
- code reached at run time: a served app, a file path in a string, a dynamic `import()`, a plugin found by name;
- a deleted or renamed file, whose old importers are no longer in the graph;
- generated code, or a schema that other code is generated from.

When the full check catches what a quick check missed, add the files whose change it missed to `RUN_EVERYTHING` or to a rule of their own, so the quick check catches it next time.
