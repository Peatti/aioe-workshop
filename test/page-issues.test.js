// The Issues page in the apps test kit's fake host, over made-up issues (see fake-workshop.js): the project picker and
// Add, the columns, the milestones' colours and filter, blocked-by chips, a drag that changes a label and its Undo,
// and a card opening to its body and comments.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { skip } = require("./kit.js");
const { startWorkshop, githubCalls, finish } = require("./fake-workshop.js");

const WIDE = { width: 1280, height: 800 };
const options = { skip, timeout: 90_000 };

/** The numbers of the cards in a column, in order. */
async function cardsIn(frame, column) {
  const numbers = await frame.locator(`.column[data-column="${column}"] .card`).evaluateAll((cards) => cards.map((card) => Number(card.dataset.number)));
  return numbers;
}

/** Waits until every card has its blocked-by links and milestone read. */
async function boardRead(frame) {
  await frame.locator(".card").first().waitFor({ timeout: 10_000 });
  await frame.locator(".bar", { hasText: "Reading" }).waitFor({ state: "detached", timeout: 10_000 });
}


test("the board: the Queue first, the four triage columns, wontfix hidden", options, async () => {
  const { host, frame } = await startWorkshop({ viewport: WIDE });
  try {
    await boardRead(frame);
    assert.deepEqual(
      await frame.locator(".column h2").evaluateAll((heads) => heads.map((head) => head.firstChild.textContent.trim())),
      ["Queue", "Needs triage", "Ready for agent", "Ready for human", "Needs info"],
    );
    assert.deepEqual(await cardsIn(frame, "queue"), []);
    assert.deepEqual(await cardsIn(frame, "needs-triage"), [1, 6]);
    assert.deepEqual(await cardsIn(frame, "ready-for-agent"), [2]);
    assert.deepEqual(await cardsIn(frame, "ready-for-human"), [3]);
    assert.deepEqual(await cardsIn(frame, "needs-info"), [4]);
    assert.equal(await frame.getByText("Make it whistle").count(), 0, "wontfix is hidden");
    assert.equal(await frame.locator("#project").inputValue(), "kettle");
  } finally {
    await finish(host);
  }
});

test("each milestone colours its cards, and the filter shows one milestone's", options, async () => {
  const { host, frame, store } = await startWorkshop({ viewport: WIDE });
  try {
    await boardRead(frame);
    const colour = (number) => frame.locator(`.card[data-number="${number}"]`).evaluate((card) => getComputedStyle(card).borderLeftColor);
    // Issue 6's milestone comes only from search_issues, as list_issues gives none.
    assert.equal(await colour(1), await colour(2), "both in Boil");
    assert.equal(await colour(3), await colour(6), "both in Pour");
    assert.notEqual(await colour(1), await colour(3), "Boil and Pour differ");
    assert.equal(await colour(4), "rgba(0, 0, 0, 0)", "no milestone, no colour");
    assert.ok(githubCalls(store, "ui_get").length > 0, "it listed the milestones");

    await frame.locator("#milestone").selectOption({ label: "Pour" });
    assert.deepEqual([...(await cardsIn(frame, "needs-triage")), ...(await cardsIn(frame, "ready-for-human"))], [6, 3]);
    assert.deepEqual(await cardsIn(frame, "ready-for-agent"), []);
    await frame.locator("#milestone").selectOption({ label: "No milestone" });
    assert.deepEqual(await frame.locator(".card").evaluateAll((cards) => cards.map((card) => Number(card.dataset.number))), [4]);
    await frame.locator("#milestone").selectOption({ label: "All" });
    assert.equal(await frame.locator(".card").count(), 5);
  } finally {
    await finish(host);
  }
});

test("blocked-by links show as chips on the cards", options, async () => {
  const { host, frame } = await startWorkshop({ viewport: WIDE });
  try {
    await boardRead(frame);
    const chips = (number) => frame.locator(`.card[data-number="${number}"] .chip`).allTextContents();
    assert.deepEqual(await chips(2), ["Blocked by #1"]);
    assert.deepEqual(await chips(3), ["Blocked by #2", "Blocked by #1"]);
    assert.deepEqual(await chips(1), []);
  } finally {
    await finish(host);
  }
});

test("dragging a card to another column changes its label at once, and Undo puts it back", options, async () => {
  const { host, frame, store } = await startWorkshop({ viewport: WIDE });
  const { poll } = await require("./kit.js").kit();
  try {
    await boardRead(frame);
    await frame.locator('.card[data-number="1"]').dragTo(frame.locator('.column[data-column="ready-for-agent"]'));
    assert.deepEqual(await cardsIn(frame, "ready-for-agent"), [1, 2]);
    const kettle = store.issues["ada-example/kettle"];
    await poll(() => kettle.find((each) => each.number === 1).labels).toEqual(["ready-for-agent"]);
    const write = githubCalls(store, "issue_write").at(-1);
    assert.deepEqual(write.arguments, { method: "update", owner: "ada-example", repo: "kettle", issue_number: 1, labels: ["ready-for-agent"] });
    // Logged in the app's event log.
    assert.ok(host.record.messages.some((each) => each.message?.method === "notifications/message" && each.message.params.data.moved === 1));

    await frame.getByRole("status").filter({ hasText: "Moved #1 to Ready for agent" }).waitFor();
    await frame.getByRole("button", { name: "Undo" }).click();
    await poll(() => kettle.find((each) => each.number === 1).labels).toEqual(["needs-triage"]);
    assert.deepEqual(await cardsIn(frame, "needs-triage"), [1, 6]);
    assert.equal(await frame.getByRole("button", { name: "Undo" }).count(), 0);

    // A label kept beside the triage label stays.
    await frame.locator('.card[data-number="2"]').dragTo(frame.locator('.column[data-column="needs-info"]'));
    await poll(() => kettle.find((each) => each.number === 2).labels).toEqual(["enhancement", "needs-info"]);
  } finally {
    await finish(host);
  }
});

test("a move GitHub refuses puts the card back and says why", options, async () => {
  const { host, frame, store } = await startWorkshop({ viewport: WIDE });
  try {
    await boardRead(frame);
    store.failing.issue_write = "needs_sign_in";
    await frame.locator('.card[data-number="4"]').dragTo(frame.locator('.column[data-column="ready-for-agent"]'));
    await frame.getByText("GitHub needs signing in to").waitFor();
    assert.deepEqual(await cardsIn(frame, "needs-info"), [4]);
    assert.deepEqual(store.issues["ada-example/kettle"].find((each) => each.number === 4).labels, ["needs-info"]);
    assert.equal(await frame.getByRole("button", { name: "Undo" }).count(), 0);
  } finally {
    await finish(host);
  }
});

test("switching project takes Undo away, so it never changes the other repository", options, async () => {
  const store = require("./fake-workshop.js").madeUpStore();
  store.projects.push({ ...store.projects[0], name: "teapot", repo: "ada-example/teapot" });
  const { host, frame } = await startWorkshop({ viewport: WIDE, store });
  try {
    await boardRead(frame);
    await frame.locator('.card[data-number="1"]').dragTo(frame.locator('.column[data-column="needs-info"]'));
    await frame.getByRole("button", { name: "Undo" }).waitFor();
    await frame.locator("#project").selectOption("teapot");
    await frame.getByText("Choose the leaves").waitFor();
    assert.equal(await frame.getByRole("button", { name: "Undo" }).count(), 0);
    assert.deepEqual(store.issues["ada-example/teapot"][0].labels, ["ready-for-agent"]);
    assert.deepEqual(githubCalls(store, "issue_write").map((call) => call.arguments.repo), ["kettle"]);
  } finally {
    await finish(host);
  }
});

test("Undo goes after a few seconds", options, async () => {
  const { host, frame } = await startWorkshop({ viewport: WIDE });
  try {
    await boardRead(frame);
    await frame.locator('.card[data-number="4"]').dragTo(frame.locator('.column[data-column="ready-for-human"]'));
    await frame.getByRole("button", { name: "Undo" }).waitFor();
    await frame.getByRole("button", { name: "Undo" }).waitFor({ state: "detached", timeout: 10_000 });
    assert.deepEqual(await cardsIn(frame, "ready-for-human"), [3, 4]);
  } finally {
    await finish(host);
  }
});

test("a card opens to the issue's body and comments", options, async () => {
  const { host, frame } = await startWorkshop({ viewport: WIDE });
  try {
    await boardRead(frame);
    await frame.getByRole("button", { name: "#1 Fill the kettle" }).click();
    const panel = frame.getByRole("dialog", { name: "Issue #1" });
    await panel.getByText("It should fill to the line.").waitFor();
    await panel.getByText("Which line?").waitFor();
    await panel.getByText("bo-example").waitFor();
    await panel.getByRole("button", { name: "Close" }).click();
    assert.equal(await panel.count(), 0);
  } finally {
    await finish(host);
  }
});

test("Add lists the user's GitHub repositories and adds one as a project, then shows its issues", options, async () => {
  const { host, frame, store } = await startWorkshop({ viewport: WIDE });
  try {
    await boardRead(frame);
    await frame.getByRole("button", { name: "Add", exact: true }).click();
    const panel = frame.getByRole("region", { name: "Add a project" });
    await panel.getByText("ada-example/teapot").waitFor();
    assert.deepEqual(githubCalls(store, "search_repositories").at(-1).arguments, { query: "user:ada-example", perPage: 100 });
    // The project already added is marked, not offered again.
    assert.equal(await panel.locator("li", { hasText: "ada-example/kettle" }).getByRole("button").count(), 0);
    await panel.locator("li", { hasText: "ada-example/teapot" }).getByRole("button", { name: "Add" }).click();
    await frame.getByText("Choose the leaves").waitFor();
    assert.equal(await frame.locator("#project").inputValue(), "teapot");
    assert.deepEqual(store.calls.find((call) => call.method === "aioe/projects.add").params, { repo: "ada-example/teapot" });
    assert.deepEqual(await frame.locator("#project option").allTextContents(), ["kettle", "teapot"]);

    // The picker goes back to the first.
    await frame.locator("#project").selectOption("kettle");
    await frame.getByText("Fill the kettle").waitFor();
  } finally {
    await finish(host);
  }
});

test("without the projects ability, Workshop says so and calls nothing", options, async () => {
  const { startFakeHost } = await require("./kit.js").kit();
  const host = await startFakeHost({ app: require("./kit.js").APP, record: true, projects: false });
  try {
    await host.frame.getByText("needs the projects ability").waitFor({ timeout: 10_000 });
    assert.ok(!host.record.messages.some((each) => String(each.message?.method).startsWith("aioe/projects.")));
  } finally {
    await finish(host);
  }
});
