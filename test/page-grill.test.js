// Grilling in the apps test kit's fake host, with Workshop's own chat beside it (see fake-workshop.js): a Choice card
// with its pick ticked and Accept, the user's own answer, Discuss, reopening a decision from the Decided list (a sheet
// on a phone), starting a grilling chat in the project, and Write spec and Cut tickets publishing nothing until the
// user OKs the draft, then publishing and queuing the tickets in order.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { skip, kit } = require("./kit.js");
const { readIdeaNote } = require("../keep.js");
const { madeUpStore, startWorkshop, githubCalls, projectCalls, finish, project, note } = require("./fake-workshop.js");

const WIDE = { width: 1400, height: 900 };
const PHONE = { width: 390, height: 844 };
const options = { skip, timeout: 90_000 };
const CHAT = "chat-grill-1";

const storage = {
  question: "Where are the boil times kept?",
  options: [
    { label: "In a file", hint: "Nothing to run, and a few dozen times fit." },
    { label: "In SQLite", hint: "Queries, at the cost of a dependency." },
  ],
  pick: "In a file",
  why: "The kettle keeps a few dozen times at most.",
  other: true,
};
const units = { question: "Which units?", options: ["Celsius", "Fahrenheit"], pick: "Celsius", why: "The kettle is sold in Europe." };
const choice = (id, fields) => ({ kind: "card_shown", card: { id, type: "choice", fields }, changed: false });

/** Workshop started, with the board read and the Grilling page open on a chat beside it holding `events`. */
async function grilling({ viewport = WIDE, events = [] } = {}) {
  const started = await startWorkshop({ viewport });
  const { host, frame } = started;
  await frame.locator(".card").first().waitFor({ timeout: 10_000 });
  await host.showChat({ sessionId: CHAT, events });
  await frame.getByRole("button", { name: /^Grilling/ }).click();
  return started;
}

const current = (frame) => frame.getByRole("region", { name: "Current question" });
const decided = (frame) => frame.locator("aside.decided .decisions li");
const posts = (host) => host.record.posts.map((post) => post.text);

test("the question is a large Choice card with the pick ticked and each option's reason; Accept sends it, and it is decided", options, async () => {
  const { host, frame } = await grilling({ events: [{ kind: "user_message", text: "Grill me", fromApp: "workshop" }, choice("c1", storage)] });
  const { poll } = await kit();
  try {
    const card = current(frame);
    await card.getByRole("heading", { name: "Where are the boil times kept?" }).waitFor();
    assert.equal(await card.getByRole("radio", { name: /In a file/ }).isChecked(), true);
    assert.equal(await card.getByRole("radio", { name: /In SQLite/ }).isChecked(), false);
    assert.match(await card.innerText(), /Recommended/);
    assert.match(await card.innerText(), /Queries, at the cost of a dependency\./);
    assert.match(await card.innerText(), /Why In a file: The kettle keeps a few dozen times at most\./);
    assert.match(await frame.getByRole("button", { name: /^Grilling/ }).innerText(), /1/);
    assert.equal(await decided(frame).count(), 0);

    await card.getByRole("button", { name: "Accept" }).click();
    await poll(() => posts(host)).toEqual(["Answer to card c1, “Where are the boil times kept?”:\nIn a file"]);
    assert.equal(host.record.posts[0].chat, CHAT);
    await poll(() => decided(frame).allInnerTexts()).toEqual(["Where are the boil times kept?\nIn a file"]);
    await frame.getByText("Nothing open.").waitFor();

    // The next question comes up as the AI asks it.
    await host.sendChatEvent(choice("c2", units));
    await current(frame).getByRole("heading", { name: "Which units?" }).waitFor();
    assert.equal(await current(frame).getByRole("radio", { name: "Celsius" }).isChecked(), true);
  } finally {
    await finish(host);
  }
});

test("the user's own answer goes in place of the pick, and an answer given in the chat is decided too", options, async () => {
  const { host, frame } = await grilling({ events: [choice("c1", storage), choice("c2", units)] });
  const { poll } = await kit();
  try {
    await current(frame).getByRole("textbox", { name: /Your own answer/ }).fill("In the kettle's own flash");
    await current(frame).getByRole("button", { name: "Accept" }).click();
    await poll(() => posts(host)).toEqual(["Answer to card c1, “Where are the boil times kept?”:\nIn the kettle's own flash"]);
    await current(frame).getByRole("heading", { name: "Which units?" }).waitFor();

    // Answered in the chat instead: decided, and nothing is sent from here.
    await host.sendChatEvent({ kind: "card_answered", cardId: "c2", answer: "Fahrenheit", text: "Fahrenheit" });
    await poll(() => decided(frame).allInnerTexts()).toEqual(["Where are the boil times kept?\nIn the kettle's own flash", "Which units?\nFahrenheit"]);
    assert.equal(host.record.posts.length, 1);
  } finally {
    await finish(host);
  }
});

test("Discuss brings the chat beside Workshop, sending nothing, and the question stays up", options, async () => {
  const { host, frame } = await grilling({ events: [choice("c1", storage)] });
  const { poll } = await kit();
  try {
    await current(frame).getByRole("button", { name: "Discuss" }).click();
    await poll(() => host.record.shows.map((show) => show.chat)).toEqual([CHAT]);
    await frame.getByText("Discuss it in the chat beside Workshop.").waitFor();
    assert.deepEqual(host.record.posts, []);
    assert.equal(await current(frame).getByRole("heading", { name: "Where are the boil times kept?" }).count(), 1);
  } finally {
    await finish(host);
  }
});

test("tapping a decision reopens it with its answer ticked, and Accept changes it", options, async () => {
  const events = [choice("c1", storage), { kind: "card_answered", cardId: "c1", answer: "In SQLite", text: "In SQLite" }, choice("c2", units)];
  const { host, frame } = await grilling({ events });
  const { poll } = await kit();
  try {
    await current(frame).getByRole("heading", { name: "Which units?" }).waitFor();
    await decided(frame).getByRole("button", { name: /Where are the boil times kept\?/ }).click();
    const card = current(frame);
    await card.getByRole("heading", { name: "Where are the boil times kept?" }).waitFor();
    assert.match(await card.innerText(), /Decided before: In SQLite/);
    assert.equal(await card.getByRole("radio", { name: /In SQLite/ }).isChecked(), true);

    await card.getByRole("radio", { name: /In a file/ }).check();
    await card.getByRole("button", { name: "Accept" }).click();
    await poll(() => posts(host)).toEqual(["Answer to card c1, “Where are the boil times kept?”:\nIn a file"]);
    await poll(() => decided(frame).allInnerTexts()).toEqual(["Where are the boil times kept?\nIn a file"]);
    // Back to the question still open.
    await current(frame).getByRole("heading", { name: "Which units?" }).waitFor();
  } finally {
    await finish(host);
  }
});

test("on a phone the Decided list is a sheet, and a decision tapped there reopens it", options, async () => {
  const events = [choice("c1", storage), { kind: "card_answered", cardId: "c1", answer: "In SQLite", text: "In SQLite" }, choice("c2", units)];
  const { host, frame } = await grilling({ viewport: PHONE, events });
  try {
    await current(frame).getByRole("heading", { name: "Which units?" }).waitFor();
    assert.equal(await frame.locator("aside.decided").count(), 0);
    await frame.getByRole("button", { name: "Decided (1)" }).click();
    const sheet = frame.getByRole("dialog", { name: "Decided" });
    await sheet.getByRole("button", { name: /Where are the boil times kept\?/ }).click();
    await sheet.waitFor({ state: "detached" });
    await current(frame).getByRole("heading", { name: "Where are the boil times kept?" }).waitFor();
    assert.equal(await current(frame).getByRole("radio", { name: /In SQLite/ }).isChecked(), true);
  } finally {
    await finish(host);
  }
});

test("with no chat beside it, Start grilling starts a project chat of Workshop's in the project picked", options, async () => {
  const { host, frame } = await startWorkshop({ viewport: WIDE });
  const { poll } = await kit();
  try {
    await frame.locator(".card").first().waitFor({ timeout: 10_000 });
    await frame.getByRole("button", { name: /^Grilling/ }).click();
    const start = frame.getByRole("button", { name: "Start grilling" });
    assert.equal(await start.isDisabled(), true);
    await frame.getByRole("textbox", { name: "What do you want to build?" }).fill("Keep the boil times");
    await start.click();
    await poll(() => posts(host)).toEqual(["Grill me about this, for ada-example/kettle, one question at a time:\n\nKeep the boil times"]);
    assert.equal(host.record.started.length, 1);
    const sent = host.record.messages.filter((each) => each.from === "app").map((each) => each.message).find((message) => message?.method === "ui/message");
    assert.deepEqual(sent.params._meta, { "aioe/project": "kettle" });

    // The chat it started is beside Workshop: its first card comes here.
    await host.sendChatEvent(choice("c1", storage));
    await current(frame).getByRole("heading", { name: "Where are the boil times kept?" }).waitFor();
    // Its note keeps the project and the idea it started with; the idea typed for the project is emptied.
    const started = host.record.started[0].chat;
    await poll(() => note(host, `workshop/grilling/${started}`) ?? "").toMatch(/"idea": "Keep the boil times",\n  "project": \{\n    "name": "kettle",\n    "repo": "ada-example\/kettle"/);
    await poll(() => readIdeaNote(note(host, "workshop/ideas/kettle") ?? "")).toBe("");
  } finally {
    await finish(host);
  }
});

const SPEC = "Here's the draft.\n\n```spec\n# Boil times\n\nThe kettle keeps its boil times in a file.\n```";
const TICKETS =
  "```tickets\n" +
  JSON.stringify([
    { title: "Keep boil times in a file", body: "A file of times.", blockedBy: [] },
    { title: "Show the last boil", body: "On the screen.", blockedBy: [1] },
    { title: "Warn when a boil is slow", body: "After two minutes.", blockedBy: [2, "#2"] },
  ]) +
  "\n```";

test("Write spec makes a draft to edit, and only the user's OK publishes it", options, async () => {
  const events = [choice("c1", storage), { kind: "card_answered", cardId: "c1", answer: "In a file", text: "In a file" }];
  const { host, frame, store } = await grilling({ events });
  const { poll } = await kit();
  try {
    await frame.getByRole("button", { name: "Write spec" }).click();
    await poll(() => posts(host).length).toBe(1);
    assert.match(posts(host)[0], /```spec block/);
    await frame.getByRole("button", { name: "Writing the spec…" }).waitFor();

    await host.sendChatEvent({ kind: "agent_message", text: SPEC });
    const draft = frame.getByRole("dialog", { name: "Spec draft" });
    await draft.waitFor();
    assert.equal(await draft.getByRole("textbox", { name: "Title" }).inputValue(), "Boil times");
    assert.equal(await draft.getByRole("textbox", { name: "Text" }).inputValue(), "The kettle keeps its boil times in a file.");
    await draft.getByRole("textbox", { name: "Title" }).fill("Keeping boil times");
    await draft.getByRole("textbox", { name: "Text" }).fill("The kettle keeps its last boil times in a file.");
    // Drafted and edited: nothing is on GitHub yet.
    assert.deepEqual(githubCalls(store, "issue_write"), []);

    // Closed and opened again, it keeps the user's edits; still nothing published.
    await draft.getByRole("button", { name: "Close" }).click();
    await draft.waitFor({ state: "detached" });
    await frame.getByRole("button", { name: "The spec draft" }).click();
    assert.equal(await draft.getByRole("textbox", { name: "Title" }).inputValue(), "Keeping boil times");
    assert.deepEqual(githubCalls(store, "issue_write"), []);

    await draft.getByRole("button", { name: "OK, publish the spec" }).click();
    // Where the draft was: published, linked, with Cut tickets next, and no second OK.
    await draft.getByText("Published as #7 in ada-example/kettle.").waitFor();
    assert.equal(await draft.getByRole("link", { name: "#7" }).getAttribute("href"), "https://github.com/ada-example/kettle/issues/7");
    await draft.getByRole("button", { name: "Cut tickets" }).waitFor();
    assert.equal(await draft.getByRole("button", { name: "Published" }).isDisabled(), true);
    const writes = githubCalls(store, "issue_write");
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].arguments, { method: "create", owner: "ada-example", repo: "kettle", title: "Keeping boil times", body: "The kettle keeps its last boil times in a file." });
    const made = store.issues["ada-example/kettle"].at(-1);
    assert.equal(made.number, 7);
    await frame.getByText("Published the spec as #7 in ada-example/kettle.").waitFor();
    // The AI is told, with no turn started.
    await poll(() => host.record.contexts.map((each) => each.params.content?.[0]?.text)).toEqual(["The user OK'd the spec draft, and Workshop published it as #7."]);
    assert.equal(posts(host).length, 1);
  } finally {
    await finish(host);
  }
});

test("Cut tickets makes a draft of titles, blocked-by links and queue order; the OK publishes, links and queues them in order", options, async () => {
  const { host, frame, store } = await grilling({ events: [] });
  const { poll } = await kit();
  try {
    await frame.getByRole("button", { name: "Cut tickets" }).click();
    await poll(() => posts(host).length).toBe(1);
    assert.match(posts(host)[0], /```tickets block/);
    await host.sendChatEvent({ kind: "agent_message", text: TICKETS });
    const draft = frame.getByRole("dialog", { name: "Tickets draft" });
    await draft.waitFor();
    const titles = () => draft.locator("[data-ticket-title]").evaluateAll((inputs) => inputs.map((input) => input.value));
    assert.deepEqual(await titles(), ["Keep boil times in a file", "Show the last boil", "Warn when a boil is slow"]);
    assert.equal(await draft.locator('[data-ticket-blocked="t3"]').inputValue(), "2, #2");

    // Moving the first ticket down breaks the order its link needs: no OK until it is put right.
    await draft.getByRole("button", { name: "Move ticket 1 down" }).click();
    assert.deepEqual(await titles(), ["Show the last boil", "Keep boil times in a file", "Warn when a boil is slow"]);
    await draft.getByText("Ticket 1 is blocked by ticket 2, which is queued after it").waitFor();
    assert.equal(await draft.getByRole("button", { name: "OK, publish and queue" }).isDisabled(), true);
    await draft.getByRole("button", { name: "Move ticket 2 up" }).click();
    assert.deepEqual(await titles(), ["Keep boil times in a file", "Show the last boil", "Warn when a boil is slow"]);

    // Edited: a title, and a link taken out.
    await draft.getByRole("textbox", { name: "Ticket 2's title" }).fill("Show the last boil time");
    await draft.locator('[data-ticket-blocked="t3"]').fill("2");
    assert.deepEqual(githubCalls(store, "issue_write"), []);
    assert.deepEqual(projectCalls(store, "changeQueue"), []);

    await draft.getByRole("button", { name: "OK, publish and queue" }).click();
    await draft.getByText("Published as #7, #8, #9, and queued in that order.").waitFor();
    assert.deepEqual(await draft.locator(".published-list li").allInnerTexts(), ["#7 Keep boil times in a file queued", "#8 Show the last boil time queued", "#9 Warn when a boil is slow queued"]);
    assert.equal(await draft.getByRole("button", { name: "Published" }).isDisabled(), true);
    const made = githubCalls(store, "issue_write").map((call) => call.arguments);
    assert.deepEqual(made.map((each) => [each.method, each.title, each.labels]), [
      ["create", "Keep boil times in a file", ["ready-for-agent"]],
      ["create", "Show the last boil time", ["ready-for-agent"]],
      ["create", "Warn when a boil is slow", ["ready-for-agent"]],
    ]);
    assert.deepEqual(
      githubCalls(store, "issue_dependency_write").map(({ arguments: a }) => [a.issue_number, a.type, a.related_issue_number]),
      [[8, "blocked_by", 7], [9, "blocked_by", 8]],
    );
    assert.deepEqual(projectCalls(store, "changeQueue"), [{ project: "kettle", change: { action: "add", issues: [7, 8, 9] } }]);
    assert.deepEqual(store.queues.kettle.tickets.map((each) => each.issue), [7, 8, 9]);
    await frame.getByText("Published #7, #8, #9 and queued them in that order.").waitFor();

    // On the Issues page they are in the Queue, in order.
    await draft.getByRole("button", { name: "Close" }).click();
    await frame.getByRole("button", { name: "Issues" }).click();
    await poll(() => frame.locator('.column[data-column="queue"] .card').evaluateAll((cards) => cards.map((card) => Number(card.dataset.number)))).toEqual([7, 8, 9]);
  } finally {
    await finish(host);
  }
});

test("a draft the user never OKs publishes nothing, and Cut tickets names the spec once it is published", options, async () => {
  const { host, frame, store } = await grilling({ events: [] });
  const { poll } = await kit();
  try {
    await frame.getByRole("button", { name: "Write spec" }).click();
    await host.sendChatEvent({ kind: "agent_message", text: SPEC });
    await frame.getByRole("dialog", { name: "Spec draft" }).getByRole("button", { name: "OK, publish the spec" }).click();
    await frame.getByText("Published the spec as #7 in ada-example/kettle.").waitFor();

    // Cut tickets is the next step, where the draft was.
    await frame.getByRole("dialog", { name: "Spec draft" }).getByRole("button", { name: "Cut tickets" }).click();
    await poll(() => posts(host).length).toBe(2);
    assert.match(posts(host)[1], /the spec, #7,/);
    await host.sendChatEvent({ kind: "agent_message", text: TICKETS });
    const draft = frame.getByRole("dialog", { name: "Tickets draft" });
    await draft.waitFor();
    await draft.getByRole("button", { name: "Close" }).click();
    await draft.waitFor({ state: "detached" });
    // Only the spec was published; no ticket, no link, nothing queued.
    assert.equal(githubCalls(store, "issue_write").length, 1);
    assert.deepEqual(githubCalls(store, "issue_dependency_write"), []);
    assert.deepEqual(projectCalls(store, "changeQueue"), []);

    // Opened again and OK'd, each is a sub-issue of the spec.
    await frame.getByRole("button", { name: "The tickets draft" }).click();
    await draft.getByRole("button", { name: "OK, publish and queue" }).click();
    await draft.getByText("Published as #8, #9, #10, and queued in that order.").waitFor();
    assert.deepEqual(githubCalls(store, "issue_write").slice(1).map((call) => call.arguments.parent_issue_number), [7, 7, 7]);
  } finally {
    await finish(host);
  }
});

test("a draft publishes to the project it was written for, even with another picked by the OK", options, async () => {
  const store = madeUpStore();
  store.projects.push(project("teapot", "ada-example/teapot"));
  const started = await startWorkshop({ viewport: WIDE, store });
  const { host, frame } = started;
  const { poll } = await kit();
  try {
    await frame.locator(".card").first().waitFor({ timeout: 10_000 });
    await host.showChat({ sessionId: CHAT, events: [] });
    await frame.getByRole("button", { name: /^Grilling/ }).click();
    await frame.getByRole("button", { name: "Write spec" }).click();
    await host.sendChatEvent({ kind: "agent_message", text: SPEC });
    const draft = frame.getByRole("dialog", { name: "Spec draft" });
    await draft.waitFor();
    assert.match(await draft.innerText(), /ada-example\/kettle/);
    await frame.locator("#project").selectOption("teapot");
    await poll(() => frame.locator("#project").inputValue()).toBe("teapot");
    await draft.getByRole("button", { name: "OK, publish the spec" }).click();
    await frame.getByText("Published the spec as #7 in ada-example/kettle.").waitFor();
    assert.deepEqual(githubCalls(store, "issue_write").map((call) => call.arguments.repo), ["kettle"]);
  } finally {
    await finish(host);
  }
});
