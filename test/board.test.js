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
