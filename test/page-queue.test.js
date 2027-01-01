// The Queue column and Runs in the apps test kit's fake host, over a fake engine's queue, runs and run tasks (see
// fake-workshop.js): dragging a ticket in, reordering, Undo, a ticket an agent added marked until seen and undone, the
// no-check warning, Run now and the live run's progress, the clock's schedule, and a past run's page, its Run finished card.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { skip, kit } = require("./kit.js");
const { madeUpStore, startWorkshop, projectCalls, finish, tellApp, ticket, run, summary } = require("./fake-workshop.js");

const WIDE = { width: 1400, height: 900 };
const options = { skip, timeout: 90_000 };

const queueOrder = (frame) => frame.locator('.column[data-column="queue"] .card').evaluateAll((cards) => cards.map((card) => Number(card.dataset.number)));
const labelsOf = (store, number) => store.issues["ada-example/kettle"].find((each) => each.number === number).labels;

/** Waits until the board, queue, runs and schedule are read. */
async function ready(frame) {
  await frame.locator(".card").first().waitFor({ timeout: 10_000 });
  await frame.locator(".bar", { hasText: "Reading" }).waitFor({ state: "detached", timeout: 10_000 });
  await frame.locator(".column.queue", { hasText: "Reading the queue" }).waitFor({ state: "detached", timeout: 10_000 });
}

test("dragging a ticket into the Queue queues it with ready-for-agent, and Undo takes both back", options, async () => {
  const { host, frame, store } = await startWorkshop({ viewport: WIDE });
  const { poll } = await kit();
  try {
    await ready(frame);
    await frame.locator('.card[data-number="1"]').dragTo(frame.locator('.column[data-column="queue"]'));
    await poll(() => queueOrder(frame)).toEqual([1]);
    assert.deepEqual(projectCalls(store, "changeQueue").at(-1), { project: "kettle", change: { action: "add", issues: [1] } });
    await poll(() => labelsOf(store, 1)).toEqual(["ready-for-agent"]);
    // Queued, it is in the Queue only, with its budget.
    assert.equal(await frame.locator('.column[data-column="needs-triage"] .card[data-number="1"]').count(), 0);
    assert.equal(await frame.locator('.card[data-number="1"] .terms').innerText(), "$15");

    await frame.getByRole("status").filter({ hasText: "Queued #1." }).getByRole("button", { name: "Undo" }).click();
    await poll(() => queueOrder(frame)).toEqual([]);
    await poll(() => labelsOf(store, 1)).toEqual(["needs-triage"]);
    assert.equal(projectCalls(store, "undoQueueChange").length, 1);
    assert.deepEqual(store.queues.kettle.tickets, []);

    // One already ready-for-agent keeps its labels; dropping it out of the Queue on a column labels it for that one.
    await frame.locator('.card[data-number="2"]').dragTo(frame.locator('.column[data-column="queue"]'));
    await poll(() => queueOrder(frame)).toEqual([2]);
    assert.deepEqual(labelsOf(store, 2), ["ready-for-agent", "enhancement"]);
    await frame.locator('.card[data-number="2"]').dragTo(frame.locator('.column[data-column="needs-info"]'));
    await poll(() => labelsOf(store, 2)).toEqual(["enhancement", "needs-info"]);
    assert.deepEqual(projectCalls(store, "changeQueue").at(-1).change, { action: "remove", issues: [2] });
    assert.deepEqual(await queueOrder(frame), []);
  } finally {
    await finish(host);
  }
});

test("queued tickets show in order with budget, model and effort, and drag to reorder with Undo", options, async () => {
  const store = madeUpStore();
  store.queues.kettle.tickets = [ticket(2), ticket(4, { budget: 4.5, model: "opus", effort: "high" }), ticket(6)];
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  const { poll } = await kit();
  try {
    await ready(frame);
    assert.deepEqual(await queueOrder(frame), [2, 4, 6]);
    assert.equal(await frame.locator('.card[data-number="4"] .terms').innerText(), "$4.50 · opus · high");
    assert.equal(await frame.locator('.column[data-column="queue"] .count').innerText(), "3");

    // #6 dropped on the top half of #2 goes first.
    await frame.locator('.card[data-number="6"]').dragTo(frame.locator('.card[data-number="2"]'), { targetPosition: { x: 20, y: 4 } });
    await poll(() => queueOrder(frame)).toEqual([6, 2, 4]);
    assert.deepEqual(projectCalls(store, "changeQueue").at(-1), { project: "kettle", change: { action: "move", issues: [6], to: 0 } });
    assert.deepEqual(store.queues.kettle.tickets.map((each) => each.issue), [6, 2, 4]);

    await frame.getByRole("status").filter({ hasText: "Moved #6 to place 1 in the queue." }).getByRole("button", { name: "Undo" }).click();
    await poll(() => queueOrder(frame)).toEqual([2, 4, 6]);

    // #2 dropped on the Queue's empty space goes last.
    await frame.locator('.card[data-number="2"]').dragTo(frame.locator('.column[data-column="queue"] h2'));
    await poll(() => queueOrder(frame)).toEqual([4, 6, 2]);
    assert.deepEqual(projectCalls(store, "changeQueue").at(-1).change, { action: "move", issues: [2], to: 2 });
  } finally {
    await finish(host);
  }
});

test("a ticket an agent added is marked until seen, and its Undo takes it out", options, async () => {
  const store = madeUpStore();
  store.queues.kettle.tickets = [ticket(2)];
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  const { poll } = await kit();
  try {
    await ready(frame);
    // An agent in a project chat queues #4, then #6.
    const agentAdds = (issue, changeId) => {
      store.queues.kettle.tickets.push(ticket(issue, { addedBy: "agent", addedIn: "s-chat-1", unseen: true }));
      store.queues.kettle.changes.unshift({ changeId, at: "2026-12-30T09:40:00.000Z", by: "agent", sessionId: "s-chat-1", app: null, edit: { action: "add", issues: [issue] }, undone: false, before: store.queues.kettle.tickets.slice(0, -1) });
    };
    agentAdds(4, "agent-1");
    agentAdds(6, "agent-2");
    await tellApp(host, "aioe/notifications/queue-changed", { project: "kettle" });
    await poll(() => queueOrder(frame)).toEqual([2, 4, 6]);
    const mark = (number) => frame.locator(`.card[data-number="${number}"]`).getByRole("group", { name: "Added by an agent" });
    await mark(4).waitFor();
    await mark(6).waitFor();
    assert.equal(await mark(2).count(), 0, "the user's own isn't marked");

    await mark(4).getByRole("button", { name: "Seen" }).click();
    await mark(4).waitFor({ state: "detached" });
    assert.deepEqual(projectCalls(store, "markQueueSeen").at(-1), { project: "kettle", issues: [4] });
    assert.equal(store.queues.kettle.tickets.find((each) => each.issue === 4).unseen, false);
    assert.equal(await mark(6).count(), 1, "still marked until seen");

    await mark(6).getByRole("button", { name: "Undo" }).click();
    await poll(() => queueOrder(frame)).toEqual([2, 4]);
    assert.deepEqual(projectCalls(store, "undoQueueChange").at(-1), { project: "kettle", changeId: "agent-2" });
    assert.equal(store.queues.kettle.changes.find((each) => each.changeId === "agent-2").undone, true);
    await frame.getByText("Took #6 out of the queue, as the agent had queued it.").waitFor();
    // Out of the queue, it is back in its label's column.
    await frame.locator('.column[data-column="needs-triage"] .card[data-number="6"]').waitFor();

    // An agent's change that queued two: Undo on one takes out only that one.
    store.queues.kettle.tickets.push(ticket(1, { addedBy: "agent", addedIn: "s-chat-1", unseen: true }), ticket(3, { addedBy: "agent", addedIn: "s-chat-1", unseen: true }));
    store.queues.kettle.changes.unshift({ changeId: "agent-3", at: "2026-12-30T09:50:00.000Z", by: "agent", sessionId: "s-chat-1", app: null, edit: { action: "add", issues: [1, 3] }, undone: false, before: [] });
    await tellApp(host, "aioe/notifications/queue-changed", { project: "kettle" });
    await poll(() => queueOrder(frame)).toEqual([2, 4, 1, 3]);
    await mark(1).getByRole("button", { name: "Undo" }).click();
    await poll(() => queueOrder(frame)).toEqual([2, 4, 3]);
    assert.deepEqual(projectCalls(store, "changeQueue").at(-1), { project: "kettle", change: { action: "remove", issues: [1] } });
  } finally {
    await finish(host);
  }
});

test("the Queue warns when the project has no check, and Run now says why it can't start", options, async () => {
  const store = madeUpStore();
  store.projects[0].checks = { quick: null, full: null };
  store.queues.kettle.tickets = [ticket(2)];
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  try {
    await ready(frame);
    const warning = frame.locator(".column.queue").getByRole("alert");
    await warning.waitFor();
    assert.match(await warning.innerText(), /kettle has no quick check/);
    await frame.getByRole("button", { name: "Run now" }).click();
    await frame.locator("#said", { hasText: "Workshop couldn't start a run: kettle has no quick check" }).waitFor();
    assert.equal(store.runs.length, 0);
  } finally {
    await finish(host);
  }
});

test("Run now starts a run on the press, and the live run shows its progress", options, async () => {
  const store = madeUpStore();
  store.queues.kettle.tickets = [ticket(2), ticket(4)];
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  try {
    await ready(frame);
    assert.equal(projectCalls(store, "startRun").length, 0, "nothing starts by itself");
    await frame.getByRole("button", { name: "Run now" }).click();
    const live = frame.locator(".column.queue").getByRole("group", { name: "Live run" });
    await live.waitFor();
    assert.deepEqual(projectCalls(store, "startRun"), [{ project: "kettle" }]);
    assert.equal(await frame.getByRole("button", { name: "Run now" }).isDisabled(), true, "one run at a time");

    // The engine picks #2, merges it, then fails #4.
    const going = store.runs[0];
    Object.assign(going, { current: 2 });
    await tellApp(host, "aioe/notifications/run-progress", { run: summary(going), step: { step: "ticket_picked", issue: 2, sessionId: "s-ticket-2" } });
    await live.locator(".ticket-now .name", { hasText: "#2 Switch it on" }).waitFor();
    assert.equal(await live.locator(".state").innerText(), "Running");
    await live.getByText("Working on #2.").waitFor();
    Object.assign(going, { current: 4, merged: [2], cost: 3.25 });
    await tellApp(host, "aioe/notifications/run-progress", { run: summary(going), step: { step: "merged", issues: [2], commit: "abc1234" } });
    await live.getByText("Merged #2.").waitFor();
    await live.getByText("1 merged, 0 held back, 0 failed · $3.25").waitFor();
    Object.assign(going, { current: null, failed: [4] });
    await tellApp(host, "aioe/notifications/run-progress", { run: summary(going), step: { step: "failed", issue: 4, reason: "over its budget" } });
    await live.getByText("#4 failed: over its budget").waitFor();

    // Stop is the user's too.
    await live.getByRole("button", { name: "Stop after this ticket" }).click();
    await frame.locator("#said", { hasText: "The run stops after this ticket." }).waitFor();
    assert.deepEqual(projectCalls(store, "stopRun"), [{ runId: going.runId, when: "after_ticket" }]);

    Object.assign(going, { status: "finished", stopping: null, endedAt: "2026-12-30T10:30:00.000Z", end: { outcome: "pushed", reason: null }, pushed: "def5678" });
    await tellApp(host, "aioe/notifications/run-progress", { run: summary(going), step: { step: "finished" } });
    await live.waitFor({ state: "detached" });
    assert.equal(await frame.getByRole("button", { name: "Run now" }).isDisabled(), false);
  } finally {
    await finish(host);
  }
});

test("the clock sets the project's run task, and changes it", options, async () => {
  const { host, frame, store } = await startWorkshop({ viewport: WIDE });
  try {
    await ready(frame);
    const clock = frame.locator("#clock");
    assert.equal(await clock.getAttribute("aria-label"), "Schedule: Not scheduled");
    await clock.click();
    const form = frame.getByRole("group", { name: "Schedule" });
    await form.locator("#clock-time").fill("02:30");
    await form.locator("#clock-days").selectOption({ label: "Weekdays" });
    await form.getByRole("button", { name: "Save" }).click();
    await form.waitFor({ state: "detached" });
    assert.deepEqual(projectCalls(store, "setSchedule").at(-1), {
      path: "schedules/kettle-afk-run.yaml",
      settings: { name: "kettle AFK run", persona: null, prompt: null, run: "kettle", cron: "30 2 * * 1-5", once: null, on: true, app: null, maxToolCalls: null, maxMinutes: null },
    });
    assert.equal(await clock.getAttribute("aria-label"), "Schedule: Weekdays at 02:30");

    // Opened again, it shows what is set, and saves its change to the same task.
    await clock.click();
    assert.equal(await form.locator("#clock-time").inputValue(), "02:30");
    assert.equal(await form.locator("#clock-days").inputValue(), "weekdays");
    await form.locator("#clock-time").fill("23:15");
    await form.locator("#clock-days").selectOption({ label: "Every day" });
    await form.getByRole("checkbox", { name: "On" }).uncheck();
    await form.getByRole("button", { name: "Save" }).click();
    await form.waitFor({ state: "detached" });
    const saved = projectCalls(store, "setSchedule").at(-1);
    assert.equal(saved.path, "schedules/kettle-afk-run.yaml");
    assert.equal(saved.settings.cron, "15 23 * * *");
    assert.equal(saved.settings.on, false);
    assert.equal(store.tasks.length, 1);
    assert.equal(await clock.getAttribute("aria-label"), "Schedule: Every day at 23:15, paused");
  } finally {
    await finish(host);
  }
});

test("Runs lists past runs, and one opens to its Run finished card, with its check time, slowest checks and flaky tests", options, async () => {
  const store = madeUpStore();
  const tickets = [
    { issue: 2, title: "Switch it on", sessionId: "s-ticket-2", branch: "issue-2-switch-it-on", budget: 15, model: null, effort: null, status: "pushed", reason: null, stack: [], cost: 2.5, checks: 1, checkSeconds: 40, startedAt: "2026-12-29T01:00:00.000Z", endedAt: "2026-12-29T01:20:00.000Z" },
    { issue: 3, title: "Wait for the click", sessionId: "s-ticket-3", branch: "issue-3-wait-for-the-click", budget: 15, model: null, effort: null, status: "held_back", reason: "It broke the full check: kettle.test.js", stack: [], cost: 4, checks: 2, checkSeconds: 80, startedAt: "2026-12-29T01:20:00.000Z", endedAt: "2026-12-29T01:50:00.000Z" },
    { issue: 4, title: "Pour into the cup", sessionId: "s-ticket-4", branch: "issue-4-pour-into-the-cup", budget: 15, model: null, effort: null, status: "failed", reason: "The same failure came back twice.", stack: [], cost: 6, checks: 3, checkSeconds: 120, startedAt: "2026-12-29T01:50:00.000Z", endedAt: "2026-12-29T02:20:00.000Z" },
  ];
  store.runs = [
    run({
      runId: "run-past",
      status: "finished",
      startedBy: "schedule",
      task: "schedules/kettle-afk-run.yaml",
      endedAt: "2026-12-29T02:30:00.000Z",
      merged: [2],
      heldBack: [3],
      failed: [4],
      pushed: "aaa1111",
      end: { outcome: "pushed", reason: null },
      cost: 12.5,
      checkTime: {
        seconds: 365,
        share: 0.12,
        slowest: [
          { kind: "full", issues: [], command: "npm run check", seconds: 125, passed: false },
          { kind: "quick", issues: [4], command: "npm run check:quick", seconds: 60, passed: false },
        ],
      },
      tickets,
      flaky: [{ test: "kettle boils on time", project: "kettle", runId: "run-past", issue: 2, at: "2026-12-29T01:10:00.000Z" }],
    }),
  ];
  store.flaky = [{ test: "kettle boils on time", project: "kettle", runId: "run-past", issue: 2, at: "2026-12-29T01:10:00.000Z" }];
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  try {
    await ready(frame);
    await frame.getByRole("button", { name: "Runs" }).click();
    const panel = frame.getByRole("dialog", { name: "Runs" });
    const past = panel.locator(".run-list li");
    await past.first().waitFor();
    assert.match(await past.first().innerText(), /Pushed/);
    assert.match(await past.first().innerText(), /1 merged, 1 held back, 1 failed · \$12\.50 · 6m 05s of checks, 12% of the run/);
    await panel.locator(".flaky", { hasText: "kettle boils on time" }).waitFor();

    await past.first().getByRole("button").click();
    const card = panel.getByRole("group", { name: "Run finished" });
    await card.getByRole("heading", { name: "Run finished: 1 of 3 tickets done, 1 failed, 1 held back, pushed to GitHub" }).waitFor();
    assert.match(await card.locator(".did").innerText(), /#2 Switch it on/);
    const todo = await card.locator(".todo li").allInnerTexts();
    assert.match(todo[0], /#3 Wait for the click was held back: It broke the full check: kettle\.test\.js/);
    assert.match(todo[1], /#4 Pour into the cup failed: The same failure came back twice\./);
    assert.equal(await card.locator(".spent").innerText(), "$12.50");
    assert.equal(await panel.locator(".check-time").innerText(), "6m 05s of checks, 12% of the run");
    assert.deepEqual(await panel.locator(".slowest li code").allTextContents(), ["npm run check", "npm run check:quick"]);
    await panel.getByRole("heading", { name: "Flaky tests in this run" }).waitFor();

    // A ticket opens its session.
    await card.getByRole("button", { name: "#2 Switch it on" }).click();
    await host.waitForMessage((each) => each.from === "app" && each.message?.method === "aioe/chats.show" && each.message.params?.chat === "s-ticket-2");
    await frame.locator("#said", { hasText: "s-ticket-2" }).waitFor();
  } finally {
    await finish(host);
  }
});
