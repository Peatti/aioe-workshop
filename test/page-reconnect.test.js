// After a reconnect (apps spec 0.11, A21), in the apps test kit's fake host over a fake engine (see fake-workshop.js):
// the notifications sent while the host was away aren't replayed, so on `aioe/notifications/reconnected` Workshop reads
// the projects, queue, runs, schedule, board and the run open again, with nothing the user is doing disturbed.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { skip, kit } = require("./kit.js");
const { madeUpStore, startWorkshop, projectCalls, githubCalls, finish, tellApp, ticket, run, summary } = require("./fake-workshop.js");

const WIDE = { width: 1400, height: 900 };
const options = { skip, timeout: 90_000 };

const queueOrder = (frame) => frame.locator('.column[data-column="queue"] .card').evaluateAll((cards) => cards.map((card) => Number(card.dataset.number)));

/** Waits until the board, queue, runs and schedule are read. */
async function ready(frame) {
  await frame.locator(".card").first().waitFor({ timeout: 10_000 });
  await frame.locator(".bar", { hasText: "Reading" }).waitFor({ state: "detached", timeout: 10_000 });
  await frame.locator(".column.queue", { hasText: "Reading the queue" }).waitFor({ state: "detached", timeout: 10_000 });
}

/** How many times each of the engine's reads has been asked for, and GitHub's issues. */
const reads = (store) => ({
  list: projectCalls(store, "list").length,
  queue: projectCalls(store, "queue").length,
  runs: projectCalls(store, "runs").length,
  schedule: projectCalls(store, "schedule").length,
  issues: githubCalls(store, "list_issues").length,
});

/** A store whose kettle has #2 and #4 queued, and a run going on #2. */
function goingOnTwo() {
  const store = madeUpStore();
  store.queues.kettle.tickets = [ticket(2), ticket(4)];
  store.runs = [run({ current: 2, tickets: [] })];
  return store;
}

test("a run that moved on while away shows its new ticket after reconnected, and the old step's line goes", options, async () => {
  const store = goingOnTwo();
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  const { poll } = await kit();
  try {
    await ready(frame);
    const live = frame.locator(".column.queue").getByRole("group", { name: "Live run" });
    await tellApp(host, "aioe/notifications/run-progress", { run: summary(store.runs[0]), step: { step: "ticket_picked", issue: 2, sessionId: "s-ticket-2" } });
    await live.locator(".step", { hasText: "Working on #2." }).waitFor();
    assert.deepEqual(await queueOrder(frame), [2, 4]);

    // While the connection is away, #2 merges and the run picks #4: no run-progress, queue-changed or the issue closing
    // reaches Workshop.
    Object.assign(store.runs[0], { current: 4, merged: [2], cost: 2.5 });
    store.queues.kettle.tickets = [ticket(4)];
    store.issues["ada-example/kettle"].find((each) => each.number === 2).state = "closed";
    const before = reads(store);
    await host.reconnect();
    // The board shown stays while it is read again.
    assert.ok((await frame.locator(".card").count()) > 0);
    assert.equal(await frame.locator(".bar", { hasText: "Reading" }).count(), 0);

    await live.locator(".ticket-now .name", { hasText: "#4" }).waitFor();
    await live.getByText("1 merged, 0 held back, 0 failed · $2.50").waitFor();
    // The heading says #4, and no line under it says #2 any more.
    assert.equal(await live.locator(".step").count(), 0);
    await poll(() => queueOrder(frame)).toEqual([4]);
    await frame.locator('.card[data-number="2"]').waitFor({ state: "detached" });
    const after = reads(store);
    for (const read of Object.keys(before)) assert.equal(after[read], before[read] + 1, `${read} read once again`);
  } finally {
    await finish(host);
  }
});

test("a run that finished and its queue emptied while away show so after reconnected, in the Queue and the run open", options, async () => {
  const store = goingOnTwo();
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  const { poll } = await kit();
  try {
    await ready(frame);
    await frame.getByRole("button", { name: "Runs" }).click();
    const panel = frame.getByRole("dialog", { name: "Runs" });
    await panel.getByRole("button", { name: "Its tickets" }).click();
    await panel.locator(".state", { hasText: "Working on #2" }).waitFor();

    // While away, the run merges #2 and #4, pushes and ends; the queue is empty; and the schedule was set elsewhere.
    const tickets = [2, 4].map((issue) => ({ issue, title: `Ticket ${issue}`, sessionId: `s-ticket-${issue}`, branch: `issue-${issue}`, budget: 15, model: null, effort: null, status: "pushed", reason: null, stack: [], cost: 1, checks: 1, checkSeconds: 10, startedAt: "2026-12-30T01:00:01.000Z", endedAt: "2026-12-30T01:30:00.000Z" }));
    Object.assign(store.runs[0], { status: "finished", current: null, merged: [2, 4], pushed: "abc1234", end: { outcome: "pushed", reason: null }, endedAt: "2026-12-30T01:30:00.000Z", tickets });
    store.queues.kettle.tickets = [];
    store.tasks = [{ path: "schedules/kettle-afk-run.yaml", name: "kettle AFK run", settings: { name: "kettle AFK run", persona: null, prompt: null, run: "kettle", cron: "0 2 * * *", once: null, on: true, app: null, maxToolCalls: null, maxMinutes: null }, problems: [], uncommitted: false, contentHash: "hash-elsewhere", confirmed: true, nextAt: "2026-12-31T02:00:00.000Z", limits: { toolCalls: 30, minutes: 15 }, lastRun: null }];
    const readsBefore = projectCalls(store, "run").length;
    await host.reconnect();

    // The run open reads again, finished, with its tickets.
    await panel.getByRole("heading", { name: "Run finished: 2 of 2 tickets done, pushed to GitHub" }).waitFor();
    await panel.locator(".finished .did", { hasText: "#4 Ticket 4" }).waitFor();
    assert.ok(projectCalls(store, "run").length > readsBefore);
    await panel.getByRole("button", { name: "All runs" }).click();
    await panel.locator(".run-list li", { hasText: "Pushed" }).waitFor();
    assert.equal(await panel.getByRole("heading", { name: "Now" }).count(), 0);
    await panel.getByRole("button", { name: "Close" }).click();

    // The Queue has no live run, is empty, and Run now can be pressed again; the clock shows the schedule.
    assert.equal(await frame.locator(".column.queue").getByRole("group", { name: "Live run" }).count(), 0);
    await frame.locator(".column.queue", { hasText: "Nothing queued." }).waitFor();
    assert.deepEqual(await queueOrder(frame), []);
    assert.equal(await frame.getByRole("button", { name: "Run now" }).isDisabled(), false);
    await poll(() => frame.locator("#clock").getAttribute("aria-label")).toBe("Schedule: Every day at 02:00");
    assert.equal(projectCalls(store, "startRun").length, 0, "nothing starts by itself");
  } finally {
    await finish(host);
  }
});

test("a half-typed field keeps its text and its cursor through reconnected, and the page catches up once it's left", options, async () => {
  const store = goingOnTwo();
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  const { poll } = await kit();
  try {
    await ready(frame);
    await frame.getByRole("button", { name: /^Grilling/ }).click();
    const idea = frame.getByRole("textbox", { name: "What do you want to build?" });
    await idea.click();
    await idea.pressSequentially("Keep the boi");

    Object.assign(store.runs[0], { current: 4, merged: [2] });
    store.queues.kettle.tickets = [ticket(4)];
    const before = reads(store);
    await host.reconnect();
    const links = githubCalls(store, "issue_dependency_read").length;
    const open = store.issues["ada-example/kettle"].filter((each) => each.state === "open").length;
    await poll(() => reads(store).runs).toBe(before.runs + 1);
    await poll(() => reads(store).issues).toBe(before.issues + 1);
    // The board read aside is read whole, its blocked-by links last: the field is still the one typed in, cursor and all.
    await poll(() => githubCalls(store, "issue_dependency_read").length).toBe(links + open);
    await frame.locator("body").evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 200))));
    await idea.pressSequentially("l times");
    assert.equal(await idea.inputValue(), "Keep the boil times");
    assert.equal(await idea.evaluate((field) => field === document.activeElement), true);

    await frame.getByRole("button", { name: "Issues" }).click();
    await frame.locator(".column.queue").getByRole("group", { name: "Live run" }).locator(".ticket-now .name", { hasText: "#4" }).waitFor();
    await poll(() => queueOrder(frame)).toEqual([4]);
  } finally {
    await finish(host);
  }
});
