// Workshop's board logic (board.js), with no page: the columns, a move's labels, the milestones' colours and filter,
// and reading GitHub's MCP server's answers leniently.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const B = require("../board.js");

const issue = (number, labels, milestone = null) => ({ number, title: `Issue ${number}`, body: "", open: true, labels, milestone, blockedBy: [] });

test("the Queue is pinned first, then the four triage columns, and wontfix has none", () => {
  assert.deepEqual(
    B.COLUMNS.map((column) => column.title),
    ["Queue", "Needs triage", "Ready for agent", "Ready for human", "Needs info"],
  );
  assert.ok(!B.COLUMNS.some((column) => column.label === "wontfix"));
});

test("an issue is in its triage label's column, wontfix hidden, and one with none in Needs triage", () => {
  assert.equal(B.columnOf(issue(1, ["ready-for-agent", "bug"])), "ready-for-agent");
  assert.equal(B.columnOf(issue(2, [{ name: "needs-info" }])), "needs-info");
  assert.equal(B.columnOf(issue(3, ["wontfix", "needs-triage"])), null);
  assert.equal(B.columnOf(issue(4, ["bug"])), "needs-triage");
  const arranged = B.arrange([issue(3, ["needs-info"]), issue(1, ["needs-info"]), issue(2, ["wontfix"])]);
  assert.deepEqual(arranged["needs-info"].map((each) => each.number), [1, 3]);
  assert.deepEqual(arranged.queue, []);
});

test("a move takes off the other triage labels, puts on the column's and keeps the rest", () => {
  assert.deepEqual(B.relabel(["needs-triage", "bug"], "ready-for-agent"), ["bug", "ready-for-agent"]);
  assert.deepEqual(B.relabel([{ name: "enhancement" }], "needs-info"), ["enhancement", "needs-info"]);
  assert.throws(() => B.relabel([], "queue"), /can't be moved to queue/);
});

test("each milestone has its own colour, and the filter keeps one milestone's issues, or those with none", () => {
  const colours = B.milestoneColours([{ number: 2, title: "Pour" }, { number: 1, title: "Boil" }]);
  assert.equal(colours.Boil, B.MILESTONE_COLOURS[0]);
  assert.equal(colours.Pour, B.MILESTONE_COLOURS[1]);
  const issues = [issue(1, ["needs-triage"], "Boil"), issue(2, ["needs-triage"], "Pour"), issue(3, ["needs-triage"])];
  assert.deepEqual(B.arrange(issues, "Boil")["needs-triage"].map((each) => each.number), [1]);
  assert.deepEqual(B.arrange(issues, B.NO_MILESTONE)["needs-triage"].map((each) => each.number), [3]);
  assert.equal(B.arrange(issues, B.ALL_MILESTONES)["needs-triage"].length, 3);
});

test("GitHub's answers are read from JSON text or structured content, under any key", () => {
  const asText = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
  const listed = B.readIssues(B.toolValue(asText({ issues: [{ number: 7, title: "Made up", state: "OPEN", labels: ["needs-info"] }], pageInfo: { hasNextPage: true, endCursor: "abc" } })));
  assert.equal(listed.next, "abc");
  assert.deepEqual(listed.issues[0], { number: 7, title: "Made up", body: "", open: true, labels: ["needs-info"], milestone: null, blockedBy: [] });
  assert.equal(B.readIssues({ items: [{ number: 1, milestone: { title: "Boil" } }] }).issues[0].milestone, "Boil");
  assert.deepEqual(B.readBlockedBy(B.toolValue({ structuredContent: { blocked_by: [{ number: 2, title: "Two", state: "closed" }] } })), [{ number: 2, title: "Two", open: false }]);
  assert.deepEqual(B.readMilestones([{ number: 3, title: "Pour" }, { nope: true }]), [{ number: 3, title: "Pour" }]);
  assert.deepEqual(B.readRepos({ items: [{ name: "kettle", owner: { login: "ada-example" } }] }), [{ repo: "ada-example/kettle", description: "" }]);
  assert.deepEqual(B.readComments([{ user: { login: "bo-example" }, body: "Hi", created_at: "2026-12-30" }]), [{ author: "bo-example", body: "Hi", at: "2026-12-30" }]);
  assert.equal(B.readLogin({ login: "ada-example" }), "ada-example");
  assert.equal(B.toolError({ isError: true, content: [{ type: "text", text: "Not Found" }] }), "Not Found");
  assert.equal(B.toolError(asText({})), null);
});

test("the Queue holds the queued tickets in the queue's order, whatever the filter, and they leave their columns", () => {
  const issues = [issue(1, ["needs-triage"], "Boil"), issue(2, ["ready-for-agent"]), issue(3, ["ready-for-agent"])];
  const tickets = [{ issue: 3, budget: 15 }, { issue: 9, budget: 4 }, { issue: 1, budget: 15 }];
  const arranged = B.arrange(issues, "Pour", tickets);
  assert.deepEqual(arranged.queue.map((each) => each.number), [3, 9, 1]);
  assert.equal(arranged.queue[1].missing, true, "a ticket the board doesn't hold stands in");
  assert.equal(arranged.queue[2].ticket.budget, 15);
  assert.deepEqual(B.arrange(issues, B.ALL_MILESTONES, tickets)["ready-for-agent"].map((each) => each.number), [2]);
});

test("queuing gives a ticket ready-for-agent, and a drop's place is counted as the engine's move counts it", () => {
  assert.deepEqual(B.queueLabels(["needs-triage", "bug"]), ["bug", "ready-for-agent"]);
  assert.deepEqual(B.queueLabels(["ready-for-agent", "bug"]), ["ready-for-agent", "bug"]);
  assert.equal(B.moveTo([2, 4, 6], 6, 0), 0);
  assert.equal(B.moveTo([2, 4, 6], 2, 3), 2);
  assert.equal(B.moveTo([2, 4, 6], 2, 2), 1);
  assert.equal(B.moveTo([2, 4, 6], 4, 1), null, "dropped where it is");
  assert.equal(B.moveTo([2, 4, 6], 4, 2), null, "dropped just after itself");
  assert.equal(B.ticketTerms({ budget: 4.5, model: "opus", effort: "high" }), "$4.50 · opus · high");
  assert.equal(B.ticketTerms({ budget: 15, model: null, effort: null }), "$15");
});

test("an agent's add is found among the changes, newest first, unless undone", () => {
  const changes = [
    { changeId: "c3", by: "user", undone: false, edit: { action: "add", issues: [4] } },
    { changeId: "c2", by: "agent", undone: true, edit: { action: "add", issues: [4] } },
    { changeId: "c1", by: "agent", undone: false, edit: { action: "add", issues: [4, 6] } },
  ];
  assert.equal(B.agentAdd(changes, 4).changeId, "c1");
  assert.equal(B.agentAdd(changes, 7), null);
});

test("the clock's time and days make a run task's cron, read back, and say it in words", () => {
  assert.equal(B.scheduleCron("02:30", "weekdays"), "30 2 * * 1-5");
  assert.equal(B.scheduleCron("23:05", "daily"), "5 23 * * *");
  assert.throws(() => B.scheduleCron("25:00", "daily"), /not a time/);
  assert.deepEqual(B.readCron("30 2 * * 1-5"), { time: "02:30", days: "weekdays" });
  assert.equal(B.readCron("0 */2 * * *"), null);
  const settings = B.runTaskSettings("kettle", "02:30", "daily", true);
  assert.deepEqual(settings, { name: "kettle AFK run", persona: null, prompt: null, run: "kettle", cron: "30 2 * * *", once: null, on: true, app: null, maxToolCalls: null, maxMinutes: null });
  assert.equal(B.schedulePath("kettle"), "schedules/kettle-afk-run.yaml");
  const tasks = [{ path: "schedules/morning.yaml", settings: { run: null } }, { path: "schedules/kettle-afk-run.yaml", settings, confirmed: true }];
  assert.equal(B.runTaskOf(tasks, "kettle").path, "schedules/kettle-afk-run.yaml");
  assert.equal(B.scheduleText(B.runTaskOf(tasks, "kettle")), "Every day at 02:30");
  assert.equal(B.scheduleText({ settings: { ...settings, on: false } }), "Every day at 02:30, paused");
  assert.equal(B.scheduleText({ settings: { ...settings, cron: "0 */2 * * *" } }), "At 0 */2 * * *");
  assert.equal(B.scheduleText(null), "Not scheduled");
});

test("a run in words: its state, counts, check time, tickets by outcome and steps", () => {
  const base = { status: "running", current: 4, stopping: null, usageLimit: null, merged: [2], heldBack: [], failed: [5, 6], end: null, stopped: false };
  assert.equal(B.runState(base), "Working on #4");
  assert.equal(B.runState({ ...base, stopping: "after_ticket" }), "Working on #4, stopping after this ticket");
  assert.equal(B.runState({ ...base, status: "waiting" }), "Waiting in line");
  assert.equal(B.runState({ ...base, status: "finished", end: { outcome: "push_failed", reason: "the remote moved" } }), "Push failed: the remote moved");
  assert.equal(B.runCounts(base), "1 merged, 0 held back, 2 failed");
  assert.equal(B.checkTimeText({ seconds: 365, share: 0.123, slowest: [] }), "6m 05s of checks, 12% of the run");
  assert.equal(B.liveRun([{ status: "finished" }, base]), base);
  const groups = B.ticketsByOutcome([{ status: "pushed" }, { status: "held_back" }, { status: "failed" }, { status: "stopped" }]);
  assert.deepEqual([groups.merged.length, groups.heldBack.length, groups.failed.length, groups.other.length], [1, 1, 1, 1]);
  assert.equal(B.stepText({ step: "held_back", issue: 3, reason: "it broke the full check" }), "#3 held back: it broke the full check");
  assert.equal(B.stepText({ step: "checking", issues: [2, 3], check: "quick" }), "Checking #2, #3.");
});

test("the last step's line stays only while it is true of the runs read since: its run live, where it was", () => {
  const going = { runId: "run-1", status: "running", current: 11, merged: [10], failed: [], heldBack: [], cost: 2, stopping: null, usageLimit: null };
  const step = { runId: "run-1", text: "Working on #11.", at: B.runMark(going) };
  assert.equal(B.stepStill(step, [{ ...going }]), step);
  assert.equal(B.stepStill(step, [{ ...going, current: 12, merged: [10, 11] }]), null, "moved on to #12 while away");
  assert.equal(B.stepStill(step, [{ ...going, cost: 2.5 }]), null, "on #11 still, but further on: its line may be old");
  assert.equal(B.stepStill(step, [{ ...going, status: "finished", current: null }]), null, "finished while away");
  assert.equal(B.stepStill(step, [{ ...going, runId: "run-2" }]), null, "its run no longer listed");
  assert.equal(B.stepStill(null, [going]), null);
});

test("changing a run task keeps its other settings, and one that can't be read is still found at Workshop's path", () => {
  const now = { name: "Night kettle", persona: null, prompt: null, run: "kettle", cron: "0 1 * * *", once: null, on: true, app: null, maxToolCalls: null, maxMinutes: 90, notifyWhenFinished: true };
  assert.deepEqual(B.runTaskSettings("kettle", "03:00", "weekdays", false, now), { ...now, cron: "0 3 * * 1-5", on: false });
  const unreadable = { path: "schedules/kettle-afk-run.yaml", settings: null, problems: ["L14: a bad cron"] };
  assert.equal(B.runTaskOf([unreadable], "kettle"), unreadable);
  assert.equal(B.runTaskOf([unreadable], "teapot"), null);
});

test("what a running ticket is doing, in one line: the step, and with a plan how far along", () => {
  assert.equal(B.doingText({ issue: 12, from: "plan", text: "Writing the tests", steps: { done: 3, total: 7 } }), "Writing the tests · 3 of 7");
  assert.equal(B.doingText({ issue: 12, from: "tool", text: "Reading files", steps: null }), "Reading files");
  assert.equal(B.doingText({ issue: null, from: "runner", text: "Running the full check", steps: null }), "Running the full check");
  assert.equal(B.doingText(null), "");
  assert.equal(B.doingText({ text: " " }), "");
});

test("a ticket's plan as steps done, going and to come, with Checking and Merging last", () => {
  const plan = { entries: [{ content: "Read the code", status: "completed" }, { content: " Write the tests ", status: "in_progress" }, { content: "", status: "pending" }, { content: "Make it boil", status: "pending" }] };
  const ticket = { issue: 12, status: "working", plan };
  const shown = (steps) => steps.map((step) => `${step.state} ${step.text}`);
  assert.deepEqual(shown(B.planSteps(ticket)), ["done Read the code", "going Write the tests", "todo Make it boil", "todo Checking", "todo Merging"]);
  // The ticket's own quick check, while its agent works.
  const checking = { issue: 12, from: "runner", text: "Checking the work", steps: null };
  assert.deepEqual(shown(B.planSteps(ticket, checking)).slice(-2), ["going Checking", "todo Merging"]);
  // The runner on another ticket, or a project chat's merge, says nothing of this one.
  assert.deepEqual(shown(B.planSteps(ticket, { ...checking, issue: 13 })).slice(-2), ["todo Checking", "todo Merging"]);
  assert.deepEqual(shown(B.planSteps(ticket, { ...checking, issue: null, text: "Merging the work" })).slice(-2), ["todo Checking", "todo Merging"]);
  // The runner's turn with it: merging, then checking the merge, never going back to Checking.
  for (const text of ["Merging the work", "Checking the work"]) {
    assert.deepEqual(shown(B.planSteps({ ...ticket, status: "checking" }, { ...checking, text })).slice(-2), ["done Checking", "going Merging"]);
  }
  assert.deepEqual(shown(B.planSteps({ ...ticket, status: "pushed" })).slice(-2), ["done Checking", "done Merging"]);
  assert.deepEqual(B.planSteps({ ...ticket, plan: null }), []);
  assert.deepEqual(B.planSteps({ ...ticket, plan: { entries: [] } }), []);
  assert.equal(B.hasPlan(ticket), true);
  assert.equal(B.hasPlan({ plan: null }), false);
});
