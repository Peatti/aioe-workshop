// What a running ticket is doing, in the apps test kit's fake host over a fake engine's runs (see fake-workshop.js):
// the live run's box with the ticket, its step and how far along, its plan unfolded across updates, a ticket with no
// plan, Open chat for a running and an ended ticket and an older Ometto's refusal, a finished ticket's plan kept folded,
// on a wide screen and a phone.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { skip, kit } = require("./kit.js");
const { madeUpStore, startWorkshop, projectCalls, finish, tellApp, run, runTicket, plan, summary } = require("./fake-workshop.js");

const WIDE = { width: 1400, height: 900 };
const PHONE = { width: 390, height: 700 };
const options = { skip, timeout: 90_000 };

/** A store with a run going on #2, "Switch it on", which has written a plan of three steps and is on the second. */
function storeWithRun() {
  const store = madeUpStore();
  store.queues.kettle.tickets = [];
  const going = run({
    current: 2,
    doing: { issue: 2, from: "plan", text: "Writing the tests", steps: { done: 1, total: 3 } },
    tickets: [runTicket(2, "Switch it on", { plan: plan(["Read the kettle's code", "completed"], ["Writing the tests", "in_progress"], ["Make it boil", "pending"]) })],
  });
  store.runs = [going];
  return { store, going };
}

/** The plan's steps as shown: each `<state> <text>`. */
const planShown = (scope) => scope.locator(".plan li").evaluateAll((items) => items.map((item) => `${item.className} ${item.textContent.replace(/^[^:]*: /, "").trim()}`));

/** Tells Workshop the run moved on, as the engine's `run-progress` does. */
const progress = (host, going, step) => tellApp(host, "aioe/notifications/run-progress", { run: summary(going), step });

test("the live run shows its ticket, step and progress; the plan unfolds and stays so as it moves on; Open chat shows the ticket's chat", options, async () => {
  const { store, going } = storeWithRun();
  const { host, frame } = await startWorkshop({ viewport: WIDE, store, projects: true, tickets: ["s-ticket-2", "s-ticket-3"] });
  const { poll } = await kit();
  try {
    const live = frame.locator(".column.queue").getByRole("group", { name: "Live run" });
    await live.locator(".ticket-now", { hasText: "Switch it on" }).waitFor({ timeout: 10_000 });
    assert.equal(await live.locator(".ticket-now .name").innerText(), "#2 Switch it on");
    assert.equal(await live.locator(".doing").innerText(), "Writing the tests · 1 of 3");
    assert.equal(await live.locator(".state").innerText(), "Running");
    await frame.locator(".column.queue .carries", { hasText: "Carries on if you close Workshop." }).waitFor();

    // Tapped, it unfolds the plan, Checking and Merging last.
    const fold = live.getByRole("button", { name: /#2 Switch it on/ });
    assert.equal(await fold.getAttribute("aria-expanded"), "false");
    assert.equal(await live.locator(".plan").count(), 0);
    await fold.click();
    await poll(() => planShown(live)).toEqual(["done Read the kettle's code", "going Writing the tests", "todo Make it boil", "todo Checking", "todo Merging"]);

    // The plan moves on, and stays unfolded.
    going.tickets[0].plan = plan(["Read the kettle's code", "completed"], ["Writing the tests", "completed"], ["Make it boil", "in_progress"]);
    going.doing = { issue: 2, from: "plan", text: "Make it boil", steps: { done: 2, total: 3 } };
    await progress(host, going, { step: "doing", doing: going.doing });
    await live.locator(".doing", { hasText: "Make it boil · 2 of 3" }).waitFor();
    await poll(() => planShown(live)).toEqual(["done Read the kettle's code", "done Writing the tests", "going Make it boil", "todo Checking", "todo Merging"]);
    assert.equal(await live.locator(".ticket-now").getAttribute("aria-expanded"), "true");

    // Checking and merging show there too: the ticket's own quick check, then the runner's merge and its check on it.
    going.tickets[0].plan = plan(["Read the kettle's code", "completed"], ["Writing the tests", "completed"], ["Make it boil", "completed"]);
    going.doing = { issue: 2, from: "runner", text: "Checking the work", steps: { done: 3, total: 3 } };
    await progress(host, going, { step: "checking", issues: [2], check: "quick" });
    await live.locator(".doing", { hasText: "Checking the work · 3 of 3" }).waitFor();
    await poll(() => planShown(live)).toEqual(["done Read the kettle's code", "done Writing the tests", "done Make it boil", "going Checking", "todo Merging"]);
    going.tickets[0].status = "checking";
    going.doing = { issue: 2, from: "runner", text: "Merging the work", steps: { done: 3, total: 3 } };
    await progress(host, going, { step: "doing", doing: going.doing });
    await live.locator(".doing", { hasText: "Merging the work · 3 of 3" }).waitFor();
    await poll(() => planShown(live)).toEqual(["done Read the kettle's code", "done Writing the tests", "done Make it boil", "done Checking", "going Merging"]);
    going.doing = { issue: 2, from: "runner", text: "Checking the work", steps: { done: 3, total: 3 } };
    await progress(host, going, { step: "checking", issues: [2], check: "quick" });
    await live.locator(".doing", { hasText: "Checking the work · 3 of 3" }).waitFor();
    assert.deepEqual(await planShown(live), ["done Read the kettle's code", "done Writing the tests", "done Make it boil", "done Checking", "going Merging"], "the merge's check is Merging's");

    // Open chat puts the running ticket's chat beside Workshop.
    await live.getByRole("button", { name: "Open chat" }).click();
    await poll(() => host.shownTicket()).toBe("s-ticket-2");
    await frame.locator("#said", { hasText: "#2's chat is beside Workshop." }).waitFor();

    // #2 is merged; #3 has no plan: the line alone, nothing to unfold.
    going.tickets[0].status = "merged";
    going.tickets.push(runTicket(3, "Wait for the click"));
    Object.assign(going, { current: 3, merged: [2], doing: { issue: 3, from: "tool", text: "Reading files", steps: null } });
    await progress(host, going, { step: "ticket_picked", issue: 3, sessionId: "s-ticket-3" });
    await live.locator(".ticket-now .name", { hasText: "#3 Wait for the click" }).waitFor();
    assert.equal(await live.locator(".doing").innerText(), "Reading files");
    assert.equal(await live.locator("button.ticket-now").count(), 0, "no plan to unfold");
    assert.equal(await live.locator(".plan").count(), 0);
    await live.getByRole("button", { name: "Open chat" }).click();
    await poll(() => host.shownTicket()).toBe("s-ticket-3");

    // A project chat's merge, taking its turn, is the run's, not #3's: on a line of its own.
    going.doing = { issue: null, from: "runner", text: "Merging the work", steps: null };
    await progress(host, going, { step: "chat_merge", sessionId: "s-chat-9" });
    await live.locator("p.doing", { hasText: "Merging the work" }).waitFor();
    assert.equal(await live.locator(".ticket-now .doing").count(), 0);
    assert.equal(await live.locator(".ticket-now .name").innerText(), "#3 Wait for the click");

    // The run ends. #2, a finished ticket, keeps its plan, folded; its chat still opens.
    going.tickets[1] = { ...going.tickets[1], status: "failed", reason: "over its budget" };
    Object.assign(going, { status: "finished", current: null, failed: [3], doing: null, endedAt: "2026-12-30T02:00:00.000Z", end: { outcome: "pushed", reason: null }, pushed: "def5678" });
    going.tickets[0].status = "pushed";
    await progress(host, going, { step: "finished" });
    await live.waitFor({ state: "detached" });
    assert.equal(await frame.locator(".carries").count(), 0);
    await frame.getByRole("button", { name: "Runs" }).click();
    const panel = frame.getByRole("dialog", { name: "Runs" });
    await panel.locator(".run-list li").first().getByRole("button").click();
    // The run's page is its Run finished card: the merged ticket's line keeps its plan, folded.
    const merged = panel.locator(".finished .did");
    const planButton = merged.getByRole("button", { name: "Plan · 3 of 3 done" });
    await planButton.waitFor();
    assert.equal(await planButton.getAttribute("aria-expanded"), "false");
    assert.equal(await merged.locator(".plan").count(), 0);
    await planButton.click();
    await poll(() => planShown(merged)).toEqual(["done Read the kettle's code", "done Writing the tests", "done Make it boil", "done Checking", "done Merging"]);
    // #3 wrote no plan: nothing to unfold.
    assert.equal(await panel.locator(".finished .todo .fold").count(), 0);
    await merged.getByRole("button", { name: "#2 Switch it on" }).click();
    await poll(() => host.shownTicket()).toBe("s-ticket-2");
    await frame.locator("#said", { hasText: "#2's chat is beside Workshop." }).waitFor();
  } finally {
    await finish(host);
  }
});

test("an Ometto that refuses a ticket's chat: Workshop says where to find it; a folded plan's steps read nothing", options, async () => {
  const { store, going } = storeWithRun();
  // The fake host as an Ometto before apps spec 0.12: it puts only Workshop's own chats beside it.
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  try {
    const live = frame.locator(".column.queue").getByRole("group", { name: "Live run" });
    await live.getByRole("button", { name: "Open chat" }).waitFor({ timeout: 10_000 });
    // With the plan folded, what it is doing comes from the run's summary: no read of the run whole each second.
    const reads = projectCalls(store, "run").length;
    going.doing = { issue: 2, from: "tool", text: "Editing files", steps: { done: 1, total: 3 } };
    await progress(host, going, { step: "doing", doing: going.doing });
    await live.locator(".doing", { hasText: "Editing files · 1 of 3" }).waitFor();
    assert.equal(projectCalls(store, "run").length, reads);
    await live.getByRole("button", { name: "Open chat" }).click();
    await frame.locator("#said", { hasText: "This Ometto can't put #2's chat beside Workshop. Open it from the chat list: it is s-ticket-2." }).waitFor();
    assert.equal(host.shownTicket(), null);
  } finally {
    await finish(host);
  }
});

test("on a phone, the live run's box fits its column, unfolds, and Open chat shows the ticket's chat", options, async () => {
  const { store, going } = storeWithRun();
  const { host, frame } = await startWorkshop({ viewport: PHONE, store, projects: true, tickets: ["s-ticket-2"] });
  const { poll } = await kit();
  try {
    const live = frame.locator(".column.queue").getByRole("group", { name: "Live run" });
    const fold = live.getByRole("button", { name: /#2 Switch it on/ });
    await fold.waitFor({ timeout: 10_000 });
    await frame.locator(".column.queue .carries").waitFor();
    await fold.click();
    await poll(() => planShown(live)).toEqual(["done Read the kettle's code", "going Writing the tests", "todo Make it boil", "todo Checking", "todo Merging"]);

    // A long step wraps inside the box: nothing wider than the Queue's column.
    going.tickets[0].plan.entries[1].content = "Writing the tests for the kettle's boil, pour and whistle, one each, with made-up kettles";
    going.doing = { issue: 2, from: "plan", text: going.tickets[0].plan.entries[1].content, steps: { done: 1, total: 3 } };
    await progress(host, going, { step: "doing", doing: going.doing });
    await live.locator(".doing", { hasText: "made-up kettles · 1 of 3" }).waitFor();
    await poll(() => planShown(live)).toContain(`going ${going.doing.text}`);
    const fits = await frame.locator(".column.queue").evaluate((column) => {
      const box = column.getBoundingClientRect();
      return [...column.querySelectorAll(".live, .live *, .carries")].every((each) => each.getBoundingClientRect().right <= box.right + 1);
    });
    assert.equal(fits, true);

    await live.getByRole("button", { name: "Open chat" }).click();
    await poll(() => host.shownTicket()).toBe("s-ticket-2");
  } finally {
    await finish(host);
  }
});
