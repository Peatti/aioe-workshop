// Grilling in the apps test kit's fake host, with Workshop's own chat beside it (see fake-workshop.js): a Choice card
// with its pick ticked and Accept, rounds of cards answered one after another and sent in one message, going back,
// the user's own answer, Discuss, reopening a decision from the Decided list (a sheet on a phone), starting a grilling
// chat in the project, and Write spec and Cut tickets publishing nothing until the user OKs the draft, then publishing
// and queuing the tickets in order. The fake host doesn't echo what the app sends, nor run turns: the tests send the
// chat's `user_message` and `turn_ended` events as the engine would.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { skip, kit } = require("./kit.js");
const { readIdeaNote } = require("../keep.js");
const { madeUpStore, startWorkshop, githubCalls, projectCalls, finish, project, note, reload } = require("./fake-workshop.js");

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
const whistle = { question: "Should it whistle?", options: ["Yes", "No"], pick: "Yes" };
const limit = { question: "How many boil times are kept?", options: ["10", "100"], pick: "10" };
const choice = (id, fields, changed = false) => ({ kind: "card_shown", card: { id, type: "choice", fields }, changed });
const ended = { kind: "turn_ended", stopReason: "end_turn" };
/** The chat's message for what Workshop sent, as the engine gives it back. */
const echo = (text) => ({ kind: "user_message", text, fromApp: "workshop" });

/** Workshop started, with the board read and the Grilling page open on a chat beside it holding `events`. */
async function grilling({ viewport = WIDE, events = [], store = madeUpStore() } = {}) {
  const started = await startWorkshop({ viewport, store });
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
  const { host, frame } = await grilling({ events: [echo("Grill me"), choice("c1", storage), ended] });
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
    // A round of one shows no "1 of 1".
    assert.equal(await frame.locator(".progress").count(), 0);

    // The next question comes up once the AI's turn ends.
    await host.sendChatEvent(echo(posts(host)[0]));
    await host.sendChatEvent(choice("c2", units));
    await frame.getByText("Preparing the questions: 1 so far…").waitFor();
    assert.equal(await current(frame).count(), 0);
    await host.sendChatEvent(ended);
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
    await current(frame).getByRole("heading", { name: "Which units?" }).waitFor();
    assert.deepEqual(posts(host), []);

    // Answered in the chat instead: decided, and the rest of the round, all answered now, goes on the user's press.
    await host.sendChatEvent({ kind: "card_answered", cardId: "c2", answer: "Fahrenheit", text: "Fahrenheit" });
    await frame.getByText("The question is answered, and not sent yet.").waitFor();
    assert.deepEqual(posts(host), []);
    await frame.getByRole("button", { name: "Send the answers" }).click();
    await poll(() => posts(host)).toEqual(["Answer to card c1, “Where are the boil times kept?”:\nIn the kettle's own flash"]);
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

test("a round comes up once the AI's turn ends; Accept moves straight to the next, and the answers go together after the last", options, async () => {
  const { host, frame } = await grilling({ events: [echo("Grill me"), choice("c1", storage), choice("c2", units)] });
  const { poll } = await kit();
  try {
    // While the AI writes the round, the page says so, with how many so far.
    await frame.getByText("Preparing the questions: 2 so far…").waitFor();
    await host.sendChatEvent(choice("c3", whistle));
    await frame.getByText("Preparing the questions: 3 so far…").waitFor();
    assert.equal(await current(frame).count(), 0);
    await host.sendChatEvent(ended);

    const card = current(frame);
    await card.getByRole("heading", { name: "Where are the boil times kept?" }).waitFor();
    assert.equal(await card.locator(".progress .of").innerText(), "1 of 3");
    assert.match(await frame.getByRole("button", { name: /^Grilling/ }).innerText(), /3/);
    await card.getByRole("radio", { name: /In SQLite/ }).check();
    await card.getByRole("button", { name: "Accept" }).click();
    await card.getByRole("heading", { name: "Which units?" }).waitFor();
    assert.equal(await card.locator(".progress .of").innerText(), "2 of 3");
    await card.getByRole("button", { name: "Accept" }).click();
    await card.getByRole("heading", { name: "Should it whistle?" }).waitFor();
    assert.deepEqual(posts(host), []);

    // Back to change an answer is one tap: Back, or the question's place in the round, its answer ticked.
    await card.getByRole("button", { name: "Question 1 of 3, answered: In SQLite" }).click();
    await card.getByRole("heading", { name: "Where are the boil times kept?" }).waitFor();
    assert.equal(await card.getByRole("radio", { name: /In SQLite/ }).isChecked(), true);
    await card.getByRole("radio", { name: /In a file/ }).check();
    await card.getByRole("button", { name: "Accept" }).click();
    // Straight on to the question not answered yet.
    await card.getByRole("heading", { name: "Should it whistle?" }).waitFor();
    await card.getByRole("button", { name: "Back" }).click();
    await card.getByRole("heading", { name: "Which units?" }).waitFor();
    assert.equal(await card.getByRole("radio", { name: "Celsius" }).isChecked(), true);
    await card.getByRole("radio", { name: "Fahrenheit" }).check();
    await card.getByRole("button", { name: "Accept" }).click();
    await card.getByRole("heading", { name: "Should it whistle?" }).waitFor();
    assert.deepEqual(posts(host), []);
    assert.equal(await decided(frame).count(), 0);

    // After the last, one message with the round's answers.
    await card.getByRole("button", { name: "Accept" }).click();
    await poll(() => posts(host)).toEqual([
      "Answers to this round:\n\n" +
        "Answer to card c1, “Where are the boil times kept?”:\nIn a file\n\n" +
        "Answer to card c2, “Which units?”:\nFahrenheit\n\n" +
        "Answer to card c3, “Should it whistle?”:\nYes",
    ]);
    assert.equal(host.record.posts[0].chat, CHAT);
    await poll(() => decided(frame).allInnerTexts()).toEqual(["Where are the boil times kept?\nIn a file", "Which units?\nFahrenheit", "Should it whistle?\nYes"]);

    // The second round: the engine gives the message back, the AI asks what depends on those answers.
    await host.sendChatEvent(echo(posts(host)[0]));
    await host.sendChatEvent(choice("c4", limit));
    await host.sendChatEvent(choice("c5", { question: "Where does the file go?", options: ["Beside the firmware", "On the card"], pick: "On the card" }));
    await frame.getByText("Preparing the questions: 2 so far…").waitFor();
    await host.sendChatEvent(ended);
    await card.getByRole("heading", { name: "How many boil times are kept?" }).waitFor();
    assert.equal(await card.locator(".progress .of").innerText(), "1 of 2");
    // The first round's answers, read back from the chat, are still decided.
    assert.equal(await decided(frame).count(), 3);
    await card.getByRole("button", { name: "Accept" }).click();
    await card.getByRole("button", { name: "Accept" }).click();
    await poll(() => posts(host).length).toBe(2);
    assert.equal(posts(host)[1], "Answers to this round:\n\nAnswer to card c4, “How many boil times are kept?”:\n10\n\nAnswer to card c5, “Where does the file go?”:\nOn the card");
  } finally {
    await finish(host);
  }
});

test("Discuss mid-round keeps the answers so far; a card the AI changes or adds joins the round", options, async () => {
  const { host, frame } = await grilling({ events: [echo("Grill me"), choice("c1", storage), choice("c2", units), choice("c3", whistle), ended] });
  const { poll } = await kit();
  try {
    const card = current(frame);
    await card.getByRole("button", { name: "Accept" }).click();
    await card.getByRole("heading", { name: "Which units?" }).waitFor();
    await card.getByRole("button", { name: "Discuss" }).click();
    await poll(() => host.record.shows.map((show) => show.chat)).toEqual([CHAT]);

    // The user talks it over in the chat; the AI changes the first card, already answered, and adds one.
    await host.sendChatEvent({ kind: "user_message", text: "Why not SQLite?", fromApp: null });
    await host.sendChatEvent(choice("c1", { ...storage, pick: "In SQLite", why: "Queries matter after all." }, true));
    await host.sendChatEvent(choice("c4", limit));
    // The round stays up while the AI answers: the card it added waits.
    await card.getByRole("heading", { name: "Which units?" }).waitFor();
    await frame.getByText("Preparing the questions: 1 so far…").waitFor();
    assert.equal(await card.locator(".progress .of").innerText(), "2 of 3");
    await host.sendChatEvent(ended);
    await poll(() => card.locator(".progress .of").innerText()).toBe("2 of 4");

    await card.getByRole("button", { name: "Accept" }).click();
    await card.getByRole("heading", { name: "Should it whistle?" }).waitFor();
    await card.getByRole("button", { name: "Accept" }).click();
    await card.getByRole("heading", { name: "How many boil times are kept?" }).waitFor();
    await card.getByRole("button", { name: "Accept" }).click();
    // The changed card's answer no longer stands: it comes up again, with the AI's new pick.
    await card.getByRole("heading", { name: "Where are the boil times kept?" }).waitFor();
    assert.equal(await card.getByRole("radio", { name: /In SQLite/ }).isChecked(), true);
    assert.deepEqual(posts(host), []);
    await card.getByRole("button", { name: "Accept" }).click();
    await poll(() => posts(host)).toEqual([
      "Answers to this round:\n\n" +
        "Answer to card c1, “Where are the boil times kept?”:\nIn SQLite\n\n" +
        "Answer to card c2, “Which units?”:\nCelsius\n\n" +
        "Answer to card c3, “Should it whistle?”:\nYes\n\n" +
        "Answer to card c4, “How many boil times are kept?”:\n10",
    ]);
  } finally {
    await finish(host);
  }
});

test("a round answered while the AI still writes goes once its turn ends; one refused waits for Send the answers", options, async () => {
  const store = madeUpStore();
  const { host, frame } = await grilling({ store, events: [echo("Grill me"), choice("c1", storage), choice("c2", units), ended] });
  const { poll } = await kit();
  try {
    const card = current(frame);
    await card.getByRole("button", { name: "Accept" }).click();
    // The user asks something in the chat; the AI is still answering when the round is done.
    await host.sendChatEvent({ kind: "user_message", text: "Is Kelvin an option?", fromApp: null });
    await card.getByRole("button", { name: "Accept" }).click();
    await frame.getByText("All 2 questions are answered, and not sent yet. The AI is still writing").waitFor();
    assert.equal(await frame.getByRole("button", { name: "Send the answers" }).isDisabled(), true);
    assert.deepEqual(posts(host), []);
    // The turn ends, and the round goes, but the engine says the chat is still busy: the answers wait for the user.
    store.postsBusy = 1;
    await host.sendChatEvent(ended);
    await frame.getByText("The AI is still answering, so Workshop can't send the round's answers yet.", { exact: false }).waitFor();
    assert.deepEqual(posts(host), []);
    // Nothing is sent again by itself as the chat goes on.
    await host.sendChatEvent({ kind: "agent_message", text: "Kelvin is for labs." });
    await host.sendChatEvent(ended);
    assert.deepEqual(posts(host), []);
    await frame.getByRole("button", { name: "Send the answers" }).click();
    await poll(() => posts(host)).toEqual(["Answers to this round:\n\nAnswer to card c1, “Where are the boil times kept?”:\nIn a file\n\nAnswer to card c2, “Which units?”:\nCelsius"]);
    await poll(() => decided(frame).count()).toBe(2);
  } finally {
    await finish(host);
  }
});

test("a card the AI changes after its answer was sent is open again, in a round of its own", options, async () => {
  const events = [choice("c1", storage), choice("c2", units), echo("Answers to this round:\n\nAnswer to card c1, “Where are the boil times kept?”:\nIn a file\n\nAnswer to card c2, “Which units?”:\nCelsius"), ended];
  const { host, frame } = await grilling({ events });
  const { poll } = await kit();
  try {
    await frame.getByText("Nothing open.").waitFor();
    assert.equal(await decided(frame).count(), 2);
    await host.sendChatEvent({ kind: "user_message", text: "Actually, we sell in the US too.", fromApp: null });
    await host.sendChatEvent(choice("c2", { ...units, pick: "Fahrenheit" }, true));
    await host.sendChatEvent(ended);
    await current(frame).getByRole("heading", { name: "Which units?" }).waitFor();
    assert.equal(await current(frame).getByRole("radio", { name: "Fahrenheit" }).isChecked(), true);
    assert.deepEqual(await decided(frame).allInnerTexts(), ["Where are the boil times kept?\nIn a file"]);
    await current(frame).getByRole("button", { name: "Accept" }).click();
    await poll(() => posts(host)).toEqual(["Answer to card c2, “Which units?”:\nFahrenheit"]);
    await poll(() => decided(frame).allInnerTexts()).toEqual(["Where are the boil times kept?\nIn a file", "Which units?\nFahrenheit"]);
  } finally {
    await finish(host);
  }
});

test("a round's answers not sent yet survive closing Workshop, kept in the chat's note", options, async () => {
  const { host, frame } = await grilling({ events: [echo("Grill me"), choice("c1", storage), choice("c2", units), choice("c3", whistle), ended] });
  const { poll } = await kit();
  try {
    const card = current(frame);
    await card.getByRole("radio", { name: /In SQLite/ }).check();
    await card.getByRole("button", { name: "Accept" }).click();
    await card.getByRole("heading", { name: "Which units?" }).waitFor();
    await poll(() => note(host, `workshop/grilling/${CHAT}`) ?? "").toMatch(/"round": \{\n    "c1": \{\n      "answer": "In SQLite"/);

    await reload(host, CHAT);
    await frame.getByRole("button", { name: /^Grilling/ }).click();
    const again = current(host.frame);
    await again.getByRole("heading", { name: "Which units?" }).waitFor();
    assert.equal(await again.locator(".progress .of").innerText(), "2 of 3");
    await again.getByRole("button", { name: "Question 1 of 3, answered: In SQLite" }).waitFor();
    await again.getByRole("button", { name: "Accept" }).click();
    await again.getByRole("button", { name: "Accept" }).click();
    await poll(() => posts(host).length).toBe(1);
    assert.match(posts(host)[0], /Answer to card c1, “Where are the boil times kept\?”:\nIn SQLite\n\nAnswer to card c2/);
    // Sent, the note holds no round's answers.
    await poll(() => note(host, `workshop/grilling/${CHAT}`) ?? "").toMatch(/"round": \{\}/);
  } finally {
    await finish(host);
  }
});

test("a chat from before rounds, one answer per message, still reads", options, async () => {
  const events = [
    echo("Grill me about this, for ada-example/kettle, one question at a time:\n\nKeep the boil times"),
    choice("c1", storage),
    ended,
    echo("Answer to card c1, “Where are the boil times kept?”:\nIn SQLite"),
    choice("c2", units),
    ended,
    echo("Answer to card c2, “Which units?”:\nFahrenheit"),
    choice("c3", whistle),
    ended,
  ];
  const { host, frame } = await grilling({ events });
  try {
    await current(frame).getByRole("heading", { name: "Should it whistle?" }).waitFor();
    assert.deepEqual(await decided(frame).allInnerTexts(), ["Where are the boil times kept?\nIn SQLite", "Which units?\nFahrenheit"]);
    assert.equal(await frame.locator(".progress").count(), 0);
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
    await poll(() => posts(host).length).toBe(1);
    assert.match(posts(host)[0], /^Grill me about this, for ada-example\/kettle, in rounds: ask every question you can without guessing at an answer still to come, each as its own Choice card, all in this turn, then wait for the round's answers\. [^\n]*\n\nKeep the boil times$/);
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
