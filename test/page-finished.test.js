// The Run finished card, in the apps test kit's fake host over a fake engine's runs (see fake-workshop.js): a run all
// merged, with its tests skipped, an app to update and a spec to close; tickets failed and held back; nothing merged;
// a push that failed, tried again; nothing to do; a run from before the new facts; several runs finished; dismissed and
// reloaded, with and without the brain branch; opened from the notification; on a wide screen and a phone.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { skip, kit } = require("./kit.js");
const { madeUpStore, project, startWorkshop, reload, note, projectCalls, githubCalls, finish, tellApp, run, runTicket, summary } = require("./fake-workshop.js");

const WIDE = { width: 1400, height: 900 };
const PHONE = { width: 390, height: 700 };
const options = { skip, timeout: 90_000 };

/** A run of kettle that merged and pushed #2 and #4, made up; `overrides` changes any of it. */
function pushedRun(overrides = {}) {
  return run({
    runId: "run-9",
    status: "finished",
    queuedAt: "2027-01-01T01:00:00.000Z",
    startedAt: "2027-01-01T01:00:00.000Z",
    endedAt: "2027-01-01T01:27:00.000Z",
    merged: [2, 4],
    pushed: "abc1234",
    pushedUrl: "https://github.com/ada-example/kettle/commit/abc1234",
    end: { outcome: "pushed", reason: null },
    cost: 12.45,
    tickets: [
      runTicket(2, "Switch it on", { status: "pushed", did: "The kettle switches itself on once it is full." }),
      runTicket(4, "Pour into the cup", { status: "pushed" }),
    ],
    fullCheck: { command: "npm run check", base: "0a1b2c3", passed: true, exitCode: 0, seconds: 60, output: "✔ boils (2ms)\n﹣ whistles # SKIP needs a whistle\n﹣ pours slowly # SKIP later\nℹ skipped 2", tests: { passed: 49, failed: 0, skipped: 2 } },
    parentsDone: [],
    parentsUnread: null,
    ...overrides,
  });
}

/** Waits until the board, queue and runs are read. */
async function ready(frame) {
  await frame.locator(".card").first().waitFor({ timeout: 10_000 });
  await frame.locator(".column.queue", { hasText: "Reading the queue" }).waitFor({ state: "detached", timeout: 10_000 });
}

const cardIn = (frame) => frame.locator(".column.queue").getByRole("group", { name: "Run finished" });
const stepsOf = (card) => card.locator(".todo > li").evaluateAll((items) => items.map((item) => `${item.classList.contains("done") ? "✓ " : ""}${item.querySelector(".words").textContent.trim()}`));

test("a run all merged: what it did, then the skipped tests, the app to update and the spec to close, each ticked off in place", options, async () => {
  const store = madeUpStore();
  store.projects[0].app = { name: "kettle-app", title: "Kettle", updateWaiting: true };
  store.runs = [pushedRun({ parentsDone: [{ issue: 1, title: "Fill the kettle" }] })];
  const { host, frame } = await startWorkshop({ viewport: WIDE, store, projects: true, tickets: ["s-ticket-2"] });
  const { poll } = await kit();
  try {
    await ready(frame);
    const card = cardIn(frame);
    await card.getByRole("heading", { name: "Run finished: 2 of 2 tickets done, pushed to GitHub" }).waitFor();
    assert.equal(await card.locator(".spent").innerText(), "27 minutes · $12.45");
    // What it did: each ticket's did, or else its title; the tests; the commit.
    await card.locator(".did li", { hasText: "#2" }).waitFor();
    assert.deepEqual(await card.locator(".did li").allInnerTexts(), ["#2 The kettle switches itself on once it is full.", "#4 Pour into the cup"]);
    assert.equal(await card.locator(".tests").innerText(), "Tests: 49 passed, 2 skipped");
    assert.equal(await card.getByRole("link", { name: "See the commit" }).getAttribute("href"), "https://github.com/ada-example/kettle/commit/abc1234");
    // What to do now, in order.
    assert.deepEqual(await stepsOf(card), ["Check the skipped tests: 49 passed, 2 didn't run", "Update your Kettle app", "Close the spec, #1 Fill the kettle, as all its tickets are done"]);

    // See which: the tests skipped, as the check's output names them; the step ticked.
    await card.getByRole("button", { name: "See which" }).click();
    assert.equal(await card.locator(".skipped").innerText(), "﹣ whistles # SKIP needs a whistle\n﹣ pours slowly # SKIP later");
    await poll(() => stepsOf(card)).toEqual(["✓ Check the skipped tests: 49 passed, 2 didn't run", "Update your Kettle app", "Close the spec, #1 Fill the kettle, as all its tickets are done"]);

    // Update opens the app's details; once updated, the step is ticked and Open opens it. Nothing updates it but the user.
    await card.getByRole("button", { name: "Update" }).click();
    await poll(() => store.shownApps).toEqual([{ app: "kettle-app", at: "details" }]);
    await frame.locator("#said", { hasText: "Kettle's details are open: press Update there." }).waitFor();
    store.projects[0].app = { ...store.projects[0].app, updateWaiting: false };
    await tellApp(host, "aioe/notifications/projects-changed", {});
    await card.locator("li.done", { hasText: "Update your Kettle app" }).waitFor();
    await card.getByRole("button", { name: "Open" }).click();
    await poll(() => store.shownApps.at(-1)).toEqual({ app: "kettle-app", at: "open" });

    // Close it closes the spec on GitHub, on the press only, and ticks it.
    assert.equal(githubCalls(store, "issue_write").length, 0, "nothing closes the spec by itself");
    await card.getByRole("button", { name: "Close it" }).click();
    await card.locator("li.done", { hasText: "Close the spec" }).waitFor();
    assert.equal(store.issues["ada-example/kettle"].find((each) => each.number === 1).state, "closed");
    assert.deepEqual(githubCalls(store, "issue_write").at(-1).arguments, { method: "update", owner: "ada-example", repo: "kettle", issue_number: 1, state: "closed", state_reason: "completed" });
    assert.equal(await card.getByRole("button", { name: "Close it" }).count(), 0);

    // A line of what it did opens its ticket's chat.
    await card.getByRole("button", { name: /#2 The kettle switches itself on/ }).click();
    await poll(() => host.shownTicket()).toBe("s-ticket-2");

    // The steps done are kept in the brain, and so on every device.
    await poll(() => note(host, "workshop/runs/kettle") ?? "").toMatch(/"run-9": \[\s*"tests",\s*"app",\s*"close-1"\s*\]/);
    assert.equal(projectCalls(store, "startRun").length + projectCalls(store, "retryPush").length, 0, "nothing runs by itself");
  } finally {
    await finish(host);
  }
});

test("dismissed, the card stays gone after a reload and on another device, and comes back when another run ends", options, async () => {
  const store = madeUpStore();
  store.runs = [pushedRun()];
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  const { poll } = await kit();
  try {
    await ready(frame);
    const card = cardIn(frame);
    await card.locator(".did li").first().waitFor();
    await card.getByRole("button", { name: "Dismiss" }).click();
    await card.waitFor({ state: "detached" });
    await poll(() => note(host, "workshop/runs/kettle") ?? "").toMatch(/"dismissed": "2027-01-01T01:27:00.000Z"/);

    await reload(host);
    await ready(frame);
    await frame.locator(".column.queue .actions").first().waitFor();
    // Given time to read its note and runs, the card doesn't come back.
    await poll(() => projectCalls(store, "runs").length).toBeGreaterThanOrEqual(2);
    await frame.locator("body").evaluate(() => new Promise((resolve) => setTimeout(resolve, 400)));
    assert.equal(await cardIn(frame).count(), 0);

    // Another run ends: the card comes back, for it.
    const next = pushedRun({ runId: "run-10", queuedAt: "2027-01-02T01:00:00.000Z", startedAt: "2027-01-02T01:00:00.000Z", endedAt: "2027-01-02T01:05:00.000Z", merged: [6], tickets: [runTicket(6, "Warm the pot", { status: "pushed" })], fullCheck: null });
    store.runs.unshift(next);
    await tellApp(host, "aioe/notifications/run-progress", { run: summary(next), step: { step: "finished" } });
    await cardIn(frame).getByRole("heading", { name: "Run finished: 1 of 1 ticket done, pushed to GitHub" }).waitFor();
    assert.equal(await cardIn(frame).locator(".finished-more").count(), 0, "the run dismissed isn't listed");
  } finally {
    await finish(host);
  }
});

test("without the brain branch, Dismiss lasts until a reload", options, async () => {
  const store = madeUpStore();
  store.brainGranted = false;
  store.runs = [pushedRun()];
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  try {
    await ready(frame);
    await cardIn(frame).locator(".did li").first().waitFor();
    await cardIn(frame).getByRole("button", { name: "Dismiss" }).click();
    await cardIn(frame).waitFor({ state: "detached" });
    await frame.locator("#said", { hasText: "Dismissed until Workshop reloads, as it couldn't keep that in the brain." }).waitFor();
    await reload(host);
    await cardIn(frame).getByRole("heading", { name: "Run finished: 2 of 2 tickets done, pushed to GitHub" }).waitFor();
  } finally {
    await finish(host);
  }
});

test("tickets failed and held back: the heading says so, each is a step with why and its issue; older runs are a line each", options, async () => {
  const store = madeUpStore();
  const older = pushedRun({ runId: "run-8", queuedAt: "2026-12-31T01:00:00.000Z", startedAt: "2026-12-31T01:00:00.000Z", endedAt: "2026-12-31T01:10:00.000Z", merged: [6], tickets: [runTicket(6, "Warm the pot", { status: "pushed" })] });
  store.runs = [
    pushedRun({
      merged: [2],
      failed: [4],
      heldBack: [3],
      fullCheck: { command: "npm run check", base: "0a1b2c3", passed: true, exitCode: 0, seconds: 60, output: "", tests: { passed: 60, failed: 0, skipped: 0 } },
      tickets: [
        runTicket(2, "Switch it on", { status: "pushed" }),
        runTicket(3, "Wait for the click", { status: "held_back", reason: "It broke the full check: kettle.test.js" }),
        runTicket(4, "Pour into the cup", { status: "failed", reason: "The same failure came back twice." }),
      ],
    }),
    older,
  ];
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  try {
    await ready(frame);
    const card = cardIn(frame);
    await card.getByRole("heading", { name: "Run finished: 1 of 3 tickets done, 1 failed, 1 held back, pushed to GitHub" }).waitFor();
    assert.ok(await card.evaluate((section) => section.classList.contains("partial")), "it looks different too");
    await card.locator(".todo li").first().waitFor();
    assert.deepEqual(await stepsOf(card), ["#3 Wait for the click was held back: It broke the full check: kettle.test.js", "#4 Pour into the cup failed: The same failure came back twice."]);
    const open = card.locator(".todo li").first().getByRole("link", { name: "Open the issue" });
    assert.equal(await open.getAttribute("href"), "https://github.com/ada-example/kettle/issues/3");
    await open.click();
    await card.locator("li.done", { hasText: "#3 Wait for the click" }).waitFor();

    // The older run, finished since the last dismiss too, is one line, opening its own card under Runs.
    const more = card.getByRole("list", { name: "Also finished" });
    assert.deepEqual(await more.locator("li b").allInnerTexts(), ["Run finished: 1 of 1 ticket done, pushed to GitHub"]);
    await more.getByRole("button").click();
    const panel = frame.getByRole("dialog", { name: "Runs" });
    await panel.getByRole("group", { name: "Run finished" }).locator(".did li", { hasText: "#6 Warm the pot" }).waitFor();
    await panel.getByRole("button", { name: "Close" }).click();

    // Dismiss takes both.
    await card.getByRole("button", { name: "Dismiss" }).click();
    await card.waitFor({ state: "detached" });
  } finally {
    await finish(host);
  }
});

test("nothing merged: the heading says so, with no app to update", options, async () => {
  const store = madeUpStore();
  store.projects[0].app = { name: "kettle-app", title: "Kettle", updateWaiting: true };
  store.runs = [
    pushedRun({
      merged: [],
      failed: [4],
      pushed: null,
      pushedUrl: null,
      fullCheck: null,
      end: { outcome: "nothing_merged", reason: "Every ticket failed." },
      tickets: [runTicket(4, "Pour into the cup", { status: "failed", reason: "Over its budget." })],
    }),
  ];
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  try {
    await ready(frame);
    const card = cardIn(frame);
    await card.getByRole("heading", { name: "Run finished: nothing merged, 1 failed" }).waitFor();
    await card.getByText("No ticket merged.").waitFor();
    await card.getByText("Every ticket failed.").waitFor();
    assert.deepEqual(await stepsOf(card), ["#4 Pour into the cup failed: Over its budget."]);
    assert.equal(await card.getByRole("link", { name: "See the commit" }).count(), 0);
  } finally {
    await finish(host);
  }
});

test("a push that failed: why, and Try again on the press, working, failing again, and refused", options, async () => {
  const store = madeUpStore();
  store.projects[0].app = { name: "kettle-app", title: "Kettle", updateWaiting: true };
  const failed = pushedRun({ pushed: null, pushedUrl: null, end: { outcome: "push_failed", reason: "The remote refused the push." }, fullCheck: null });
  store.runs = [failed];
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  try {
    await ready(frame);
    const card = cardIn(frame);
    await card.getByRole("heading", { name: "Run finished, but the push failed: 2 of 2 tickets done, not on GitHub yet" }).waitFor();
    assert.deepEqual(await stepsOf(card), ["The push failed: The remote refused the push. What merged is kept here, not on GitHub yet."]);
    assert.equal(projectCalls(store, "retryPush").length, 0, "never by itself");

    // Refused: said why, nothing changes.
    store.retryRefused = "A later run has pushed what this one kept";
    await card.getByRole("button", { name: "Try again" }).click();
    await frame.locator("#said", { hasText: "Workshop couldn't try the push again: A later run has pushed what this one kept." }).waitFor();
    store.retryRefused = null;

    // Tried again, and failing again.
    await card.getByRole("button", { name: "Try again" }).click();
    await cardIn(frame).getByRole("heading", { name: "Trying the push again" }).waitFor();
    assert.deepEqual(projectCalls(store, "retryPush").at(-1), { runId: "run-9" });
    assert.deepEqual(await stepsOf(cardIn(frame)), ["Trying the push again…"]);
    Object.assign(failed, { status: "finished", doing: null, endedAt: "2027-01-01T02:00:00.000Z", end: { outcome: "push_failed", reason: "The remote is still refusing it." } });
    await tellApp(host, "aioe/notifications/run-progress", { run: summary(failed), step: { step: "finished" } });
    await cardIn(frame).getByRole("heading", { name: "Run finished, but the push failed: 2 of 2 tickets done, not on GitHub yet" }).waitFor();
    await cardIn(frame).getByText(/The remote is still refusing it\./).waitFor();

    // Tried again, and pushed: the step is ticked in place, the app's update is next.
    await cardIn(frame).getByRole("button", { name: "Try again" }).click();
    await cardIn(frame).getByRole("heading", { name: "Trying the push again" }).waitFor();
    Object.assign(failed, { status: "finished", doing: null, endedAt: "2027-01-01T02:30:00.000Z", end: { outcome: "pushed", reason: null }, pushed: "abc1234", pushedUrl: "https://github.com/ada-example/kettle/commit/abc1234" });
    await tellApp(host, "aioe/notifications/run-progress", { run: summary(failed), step: { step: "finished" } });
    await cardIn(frame).getByRole("heading", { name: "Run finished: 2 of 2 tickets done, pushed to GitHub" }).waitFor();
    assert.deepEqual(await stepsOf(cardIn(frame)), ["✓ The push failed, and went through when tried again.", "Update your Kettle app"]);
    assert.equal(projectCalls(store, "retryPush").length, 3);
    // Reloaded, the push stays ticked: Try again was kept.
    await reload(host);
    await cardIn(frame).locator("li.done", { hasText: "The push failed, and went through when tried again." }).waitFor();
  } finally {
    await finish(host);
  }
});

test("nothing to do: Nothing needs you, with an app that has no update waiting; a run from before the new facts shows its titles, with no commit, tests or specs", options, async () => {
  const store = madeUpStore();
  const old = pushedRun({ fullCheck: { command: "npm run check", base: "0a1b2c3", passed: true, exitCode: 0, seconds: 60, output: "" }, tickets: [runTicket(2, "Switch it on", { status: "pushed" }), runTicket(4, "Pour into the cup", { status: "pushed" })] });
  for (const ticket of old.tickets) delete ticket.did;
  delete old.pushedUrl;
  delete old.parentsDone;
  delete old.parentsUnread;
  store.runs = [old];
  store.projects[0].app = { name: "kettle-app", title: "Kettle", updateWaiting: false };
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  try {
    await ready(frame);
    const card = cardIn(frame);
    await card.getByRole("heading", { name: "Run finished: 2 of 2 tickets done, pushed to GitHub" }).waitFor();
    await card.locator(".did li").first().waitFor();
    assert.deepEqual(await card.locator(".did li").allInnerTexts(), ["#2 Switch it on", "#4 Pour into the cup"]);
    await card.getByText("Nothing needs you.").waitFor();
    assert.equal(await card.locator(".tests").count(), 0);
    assert.equal(await card.getByRole("link", { name: "See the commit" }).count(), 0);
    assert.equal(await card.locator(".todo").count(), 0);
  } finally {
    await finish(host);
  }
});

test("opened from the notification: the run's project is picked and its card shown under Runs, as a past run's page", options, async () => {
  const store = madeUpStore();
  store.projects.push(project("teapot", "ada-example/teapot"));
  store.runs = [
    pushedRun({ runId: "run-tea", project: "teapot", merged: [1], tickets: [runTicket(1, "Choose the leaves", { status: "pushed", did: "You can choose the leaves." })], checkTime: { seconds: 60, share: 0.1, slowest: [{ kind: "full", issues: [], command: "npm run check", seconds: 60, passed: true }] }, flaky: [{ test: "brews on time", project: "teapot", runId: "run-tea", issue: null, at: "2027-01-01T01:20:00.000Z" }] }),
  ];
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  try {
    await ready(frame);
    assert.equal(await frame.locator("#project").inputValue(), "kettle");
    await tellApp(host, "aioe/notifications/run-opened", { runId: "run-tea", project: "teapot" });
    const panel = frame.getByRole("dialog", { name: "Runs" });
    const card = panel.getByRole("group", { name: "Run finished" });
    await card.getByRole("heading", { name: "Run finished: 1 of 1 ticket done, pushed to GitHub" }).waitFor();
    assert.equal(await frame.locator("#project").inputValue(), "teapot");
    assert.deepEqual(await card.locator(".did li").allInnerTexts(), ["#1 You can choose the leaves."]);
    // Its slowest checks and flaky tests below.
    assert.deepEqual(await panel.locator(".slowest li code").allTextContents(), ["npm run check"]);
    await panel.getByRole("heading", { name: "Flaky tests in this run" }).waitFor();
    assert.deepEqual(projectCalls(store, "run").filter((params) => params.runId === "run-tea").length > 0, true);

    // A run of a project no longer there: said so.
    await tellApp(host, "aioe/notifications/run-opened", { runId: "run-gone", project: "kettle-two" });
    await frame.locator("#said", { hasText: "Workshop can't show that run: kettle-two isn't one of your projects any more." }).waitFor();
  } finally {
    await finish(host);
  }
});

test("on a phone, the card fits the Queue column, and its steps are pressed there", options, async () => {
  const store = madeUpStore();
  store.projects[0].app = { name: "kettle-app", title: "Kettle", updateWaiting: true };
  store.noShowApp = true;
  store.runs = [pushedRun({ parentsDone: [{ issue: 1, title: "Fill the kettle" }] })];
  const { host, frame } = await startWorkshop({ viewport: PHONE, store });
  try {
    await ready(frame);
    const card = cardIn(frame);
    await card.locator(".todo li").first().waitFor();
    const fits = await card.evaluate((section) => {
      const column = section.closest(".column").getBoundingClientRect();
      const box = section.getBoundingClientRect();
      return box.left >= column.left - 1 && box.right <= column.right + 1 && section.scrollWidth <= section.clientWidth + 1;
    });
    assert.equal(fits, true, "the card fits its column");
    // An Ometto before apps spec 0.15 can't show the app: Workshop names it.
    await card.getByRole("button", { name: "Update" }).click();
    await frame.locator("#said", { hasText: "This Ometto can't show Kettle from Workshop. Open it from your apps, and press Update in its details." }).waitFor();
    await card.getByRole("button", { name: "Close it" }).click();
    await card.locator("li.done", { hasText: "Close the spec" }).waitFor();
    await card.getByRole("button", { name: "Dismiss" }).click();
    await card.waitFor({ state: "detached" });
  } finally {
    await finish(host);
  }
});
