// Workshop's grilling logic (grill.js), with no page: a Choice card's pick and options, its answers read back from the
// chat's events into the Decided list, reopening, the drafts the AI writes, and editing a tickets draft.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const G = require("../grill.js");

const choice = (id, fields, changed = false) => ({ kind: "card_shown", card: { id, type: "choice", fields }, changed });
const storage = {
  question: "Where are the boil times kept?",
  options: [{ label: "In a file", hint: "Nothing to run" }, { label: "In SQLite", hint: "Queries, but a dependency" }, "In memory"],
  pick: "In a file",
  why: "The kettle keeps a few dozen times at most.",
  other: true,
};
const units = { question: "Which units?", options: ["Celsius", "Fahrenheit"], pick: "Celsius" };

test("a Choice card's options, its groups' after its own, and its pick, ticked already", () => {
  assert.deepEqual(G.choiceOptions(storage).map((each) => each.label), ["In a file", "In SQLite", "In memory"]);
  assert.equal(G.choiceOptions(storage)[1].hint, "Queries, but a dependency");
  assert.deepEqual(G.choiceOptions({ options: ["A"], groups: [{ label: "More", options: ["B"] }] }).map((each) => each.label), ["A", "B"]);
  assert.deepEqual(G.pickOf(storage), ["In a file"]);
  assert.deepEqual(G.pickOf({ ...storage, pick: "Not an option" }), []);
  assert.deepEqual(G.pickOf({ mode: "several", options: ["A", "B", "C"], pick: ["C", "A"] }), ["C", "A"]);
  assert.deepEqual(G.startingChoice({ id: "c1", fields: storage }), { picked: ["In a file"], own: "" });
  assert.ok(G.answersHere(storage));
  assert.ok(!G.answersHere({ question: "Rank them", mode: "order", options: ["A", "B"] }));
});

test("Accept sends the pick, or the user's own words in its place, saying which card it answers", () => {
  const card = { id: "c1", fields: storage };
  assert.equal(G.chosenAnswer(card, ["In a file"], ""), "In a file");
  assert.equal(G.chosenAnswer(card, ["In a file"], "  In the kettle's own flash  "), "In the kettle's own flash");
  assert.equal(G.chosenAnswer({ id: "c2", fields: { mode: "several", options: ["A", "B", "C"] } }, ["C", "A"], ""), "A, C");
  assert.equal(G.chosenAnswer(card, [], ""), "");
  const message = G.answerMessage(card, "In SQLite");
  assert.equal(message, "Answer to card c1, “Where are the boil times kept?”:\nIn SQLite");
  assert.deepEqual(G.readAnswerMessage(message), { cardId: "c1", answer: "In SQLite" });
  assert.equal(G.readAnswerMessage("Just a thought"), null);
});

test("the Decided list is read from the chat: answers in the chat, Accept's messages, and those just sent", () => {
  const events = [
    { kind: "user_message", text: "Grill me", fromApp: "workshop" },
    choice("c1", storage),
    { kind: "card_answered", cardId: "c1", answer: "In SQLite", text: "In SQLite" },
    choice("c2", units),
    { kind: "user_message", text: G.answerMessage({ id: "c2", fields: units }, "Fahrenheit"), fromApp: "workshop" },
    choice("c3", { question: "Whistle?", options: ["Yes", "No"] }),
    { kind: "card_shown", card: { id: "n1", type: "notice", fields: { text: "Hi" } }, changed: false },
  ];
  const read = G.readGrilling(events);
  assert.deepEqual(read.cards.map((card) => card.id), ["c1", "c2", "c3"]);
  assert.deepEqual(read.decided, [
    { id: "c1", question: "Where are the boil times kept?", answer: "In SQLite" },
    { id: "c2", question: "Which units?", answer: "Fahrenheit" },
  ]);
  assert.deepEqual(read.open, ["c3"]);

  // An answer just sent, before the chat gives it back, is decided too; a later one replaces an earlier.
  const sent = G.readGrilling(events, { c3: { answer: "No", at: events.length }, c1: { answer: "In a file", at: events.length } });
  assert.deepEqual(sent.open, []);
  assert.equal(sent.answers.c1.answer, "In a file");

  // A user's message that only looks like an answer, typed in the chat, decides nothing.
  const typed = G.readGrilling([choice("c1", storage), { kind: "user_message", text: G.answerMessage({ id: "c1", fields: storage }, "Mine"), fromApp: null }]);
  assert.deepEqual(typed.open, ["c1"]);

  // A card the AI changed after its answer is open again, with its new fields.
  const changed = G.readGrilling([...events, choice("c1", { ...storage, question: "Where, then?" }, true)]);
  assert.ok(changed.open.includes("c1"));
  assert.equal(changed.cards[0].fields.question, "Where, then?");
});

test("a reopened decision comes back with its answer ticked, or in the user's own words", () => {
  const card = { id: "c1", fields: storage };
  assert.deepEqual(G.startingChoice(card, "In SQLite"), { picked: ["In SQLite"], own: "" });
  assert.deepEqual(G.startingChoice(card, "Somewhere else"), { picked: [], own: "Somewhere else" });
  assert.deepEqual(G.startingChoice({ id: "c2", fields: { mode: "several", options: ["A", "B", "C"] } }, "A, C"), { picked: ["A", "C"], own: "" });
});

test("the spec's and the tickets' drafts are read from the AI's latest fenced block, after the ask", () => {
  const events = [
    { kind: "agent_message", text: "Old:\n```spec\n# Old spec\nOld text\n```" },
    { kind: "user_message", text: G.SPEC_REQUEST, fromApp: "workshop" },
    { kind: "agent_message", text: "Here it is.\n\n```spec\n# Boil times\n\nThe kettle keeps its boil times.\n\n## Decisions\n- In a file\n```\nEdit away." },
  ];
  assert.deepEqual(G.draftOf(events, "spec", 1), { at: 2, spec: { title: "Boil times", body: "The kettle keeps its boil times.\n\n## Decisions\n- In a file" } });
  assert.equal(G.draftOf(events.slice(0, 2), "spec", 1), null);
  assert.equal(G.draftOf(events, "tickets"), null);

  const tickets = JSON.stringify([
    { title: "Keep boil times in a file", body: "A file of times.", blockedBy: [] },
    { title: "Show the last boil", body: "On the screen.", blockedBy: [1, "#4"] },
    { title: "Warn when it's slow", blockedBy: ["2", 9] },
  ]);
  const drafted = G.draftOf([{ kind: "agent_message", text: "```tickets\n" + tickets + "\n```" }], "tickets");
  assert.deepEqual(drafted.tickets, [
    { key: "t1", title: "Keep boil times in a file", body: "A file of times.", blockedBy: [] },
    { key: "t2", title: "Show the last boil", body: "On the screen.", blockedBy: ["t1", 4] },
    { key: "t3", title: "Warn when it's slow", body: "", blockedBy: ["t2"] },
  ]);
  assert.match(G.draftOf([{ kind: "agent_message", text: "```tickets\nnot json\n```" }], "tickets").error, /aren't JSON/);
});

test("a tickets draft is edited: links typed by place, moved, taken out, and checked before it can be OK'd", () => {
  let tickets = [
    { key: "t1", title: "One", body: "", blockedBy: [] },
    { key: "t2", title: "Two", body: "", blockedBy: ["t1", 4] },
    { key: "t3", title: "Three", body: "", blockedBy: [] },
  ];
  assert.equal(G.blockedByText(tickets[1], tickets), "1, #4");
  assert.deepEqual(G.readBlockedByText("1, 2 #7", tickets), { blockedBy: ["t1", "t2", 7] });
  assert.match(G.readBlockedByText("5", tickets).error, /from 1 to 3/);
  assert.deepEqual(G.ticketProblems(tickets), []);

  // Ticket 1 moved down: ticket 2, blocked by it, now comes first, before it.
  tickets = G.moveTicket(tickets, "t1", 1);
  assert.deepEqual(tickets.map((each) => each.key), ["t2", "t1", "t3"]);
  assert.equal(G.blockedByText(tickets[0], tickets), "2, #4");
  assert.deepEqual(G.ticketProblems(tickets), ["Ticket 1 is blocked by ticket 2, which is queued after it: move it up, or take the link out."]);
  assert.deepEqual(G.moveTicket(tickets, "t2", -1), tickets);

  tickets = G.removeTicket(tickets, "t1");
  assert.deepEqual(tickets[0].blockedBy, [4]);
  assert.deepEqual(G.ticketProblems([{ key: "t1", title: " ", body: "", blockedBy: ["t1"] }]), ["Ticket 1 has no title.", "Ticket 1 is blocked by itself."]);
  assert.deepEqual(G.ticketProblems([]), ["There are no tickets."]);
});

test("the number of an issue GitHub made, from its number or its address", () => {
  assert.equal(G.createdNumber({ id: "123", url: "https://github.com/ada-example/kettle/issues/12" }), 12);
  assert.equal(G.createdNumber({ number: 7 }), 7);
  assert.equal(G.createdNumber({ id: "123" }), null);
});

test("Cut tickets names the spec once published, and asks for cuts that leave the checks green", () => {
  assert.match(G.ticketsRequest({ number: 12, title: "Boil times" }), /the spec, #12,/);
  assert.match(G.ticketsRequest(null), /what we decided/);
  assert.match(G.ticketsRequest(null), /leave the checks green/);
  assert.match(G.startMessage("ada-example/kettle", " Boil times \n"), /^Grill me about this, for ada-example\/kettle, one question at a time:\n\nBoil times$/);
});
