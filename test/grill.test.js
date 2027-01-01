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
    { kind: "turn_ended", stopReason: "end_turn" },
    { kind: "card_answered", cardId: "c1", answer: "In SQLite", text: "In SQLite" },
    choice("c2", units),
    { kind: "user_message", text: G.answerMessage({ id: "c2", fields: units }, "Fahrenheit"), fromApp: "workshop" },
    choice("c3", { question: "Whistle?", options: ["Yes", "No"] }),
    { kind: "card_shown", card: { id: "n1", type: "notice", fields: { text: "Hi" } }, changed: false },
    { kind: "turn_ended", stopReason: "end_turn" },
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
    { kind: "user_message", text: G.specRequest(), fromApp: "workshop" },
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

test("To tickets names the spec once published, and asks for cuts that leave the checks green", () => {
  assert.match(G.ticketsRequest({ number: 12, title: "Boil times" }), /the spec, #12,/);
  assert.match(G.ticketsRequest(null), /what we decided/);
  assert.match(G.ticketsRequest(null), /leave the checks green/);
  const start = G.startMessage("ada-example/kettle", " Boil times \n");
  assert.match(start, /^Grill me about this, for ada-example\/kettle, in rounds: ask every question you can without guessing at an answer still to come, each as its own Choice card, all in this turn, then wait for the round's answers\./);
  assert.match(start, /\n\nBoil times$/);
});

test("Write spec and To tickets name their skill, with Workshop's rules on top: a draft in a block, and publish nothing", () => {
  assert.deepEqual(G.SKILLS, { spec: "to-spec", tickets: "to-tickets" });
  const spec = G.specRequest();
  const withSpec = G.ticketsRequest({ number: 12, title: "Boil times" });
  const withoutSpec = G.ticketsRequest(null);
  for (const [message, skill, block] of [[spec, "to-spec", "spec"], [withSpec, "to-tickets", "tickets"], [withoutSpec, "to-tickets", "tickets"]]) {
    assert.match(message, new RegExp(`with the ${skill} skill`));
    assert.match(message, /Workshop's rules come first, whatever the skill says/);
    assert.match(message, /Publish nothing.*whatever the skill says about publishing or labels/);
    assert.match(message, new RegExp(`one \`\`\`${block} block`));
    // The skill's questions as Choice cards, before the draft; the draft read through; nothing else in the chat.
    assert.match(message, /the skill's questions too .*each as its own Choice card.*then wait for my answers\. Then write the draft/);
    assert.match(message, /Read your draft through before you send it/);
    assert.match(message, new RegExp(`Put nothing in the chat but the \`\`\`${block} block and one short line`));
  }
  assert.match(spec, /the test seams/);
  assert.match(withoutSpec, /the tickets' size/);
  assert.match(withSpec, /^Cut the spec, #12, into tickets, with the to-tickets skill,/);
  assert.match(withoutSpec, /^Cut what we decided into tickets, with the to-tickets skill,/);

  // Without the skill, in Workshop's own words: the same rules, no skill named.
  for (const message of [G.specRequest(null), G.ticketsRequest(null, null), G.ticketsRequest({ number: 12 }, null)]) {
    assert.doesNotMatch(message, /skill/);
    assert.match(message, /Publish nothing/);
    assert.match(message, /Choice card/);
  }
});

test("a round's answers go in one message, which reads back as each card's answer; one answer alone as before", () => {
  const c1 = { id: "c1", fields: storage };
  const c2 = { id: "c2", fields: { ...units, question: "Which\nunits?" } };
  const message = G.roundMessage([{ card: c1, answer: "In the kettle's flash\nnot a file" }, { card: c2, answer: "Celsius" }]);
  assert.equal(message, "Answers to this round:\n\nAnswer to card c1, “Where are the boil times kept?”:\nIn the kettle's flash\nnot a file\n\nAnswer to card c2, “Which units?”:\nCelsius");
  assert.deepEqual(G.readAnswers(message), [{ cardId: "c1", answer: "In the kettle's flash\nnot a file" }, { cardId: "c2", answer: "Celsius" }]);
  assert.equal(G.roundMessage([{ card: c1, answer: "In SQLite" }]), G.answerMessage(c1, "In SQLite"));
  assert.deepEqual(G.readAnswers(G.answerMessage(c1, "In SQLite")), [{ cardId: "c1", answer: "In SQLite" }]);
  assert.deepEqual(G.readAnswers("Grill me about this"), []);
  // A message from before rounds whose question ran over lines still reads.
  assert.deepEqual(G.readAnswers("Answer to card c2, “Which\nunits?”:\nCelsius"), [{ cardId: "c2", answer: "Celsius" }]);

  // Read from the chat, both are decided.
  const read = G.readGrilling([choice("c1", storage), choice("c2", units), { kind: "user_message", text: message, fromApp: "workshop" }, { kind: "turn_ended" }]);
  assert.deepEqual(read.decided.map((each) => [each.id, each.answer]), [["c1", "In the kettle's flash\nnot a file"], ["c2", "Celsius"]]);
  assert.deepEqual(read.open, []);
});

test("the cards the AI shows while its turn runs wait, and come up together as a round once it ends", () => {
  const start = { kind: "user_message", text: G.startMessage("ada-example/kettle", "Boil times"), fromApp: "workshop" };
  const whistle = { question: "Whistle?", options: ["Yes", "No"], pick: "Yes" };
  const order = { question: "Rank them", mode: "order", options: ["A", "B"] };
  const writing = [start, choice("c1", storage), choice("c2", units)];
  const preparing = G.readGrilling(writing);
  assert.equal(preparing.preparing, true);
  assert.deepEqual(preparing.waiting, ["c1", "c2"]);
  assert.deepEqual(preparing.open, []);
  assert.deepEqual(preparing.round, []);
  assert.equal(G.turnRunningFrom(writing), 0);

  // The turn ends: the round is every card up and open that Workshop's card answers.
  const ended = [...writing, choice("c3", order), choice("c4", whistle), { kind: "turn_ended", stopReason: "end_turn" }];
  const round = G.readGrilling(ended);
  assert.equal(round.preparing, false);
  assert.deepEqual(round.waiting, []);
  assert.deepEqual(round.open, ["c1", "c2", "c3", "c4"]);
  assert.deepEqual(round.round, ["c1", "c2", "c4"]);

  // Answers held in the round are kept apart from those sent: nothing is decided until the round goes.
  const held = G.readGrilling(ended, {}, { c1: { answer: "In SQLite", at: ended.length }, c2: { answer: " ", at: ended.length }, c9: { answer: "Yes", at: 1 } });
  assert.deepEqual(held.held, { c1: { answer: "In SQLite", at: ended.length } });
  assert.deepEqual(held.decided, []);
  assert.deepEqual(held.round, ["c1", "c2", "c4"]);

  // Discussed mid-round: the cards up stay up while the AI answers; one it changes drops its held answer, one it adds
  // waits for the turn to end, then joins the round.
  const discussed = [...ended, { kind: "user_message", text: "Why a file?", fromApp: null }, { ...choice("c1", { ...storage, pick: "In SQLite" }), changed: true }, choice("c5", { question: "Keep how many?", options: ["10", "100"] })];
  const mid = G.readGrilling(discussed, {}, { c1: { answer: "In SQLite", at: ended.length }, c2: { answer: "Celsius", at: ended.length } });
  assert.equal(mid.preparing, true);
  assert.deepEqual(mid.waiting, ["c5"]);
  assert.deepEqual(mid.round, ["c1", "c2", "c4"]);
  assert.deepEqual(mid.held, { c2: { answer: "Celsius", at: ended.length } });
  const after = G.readGrilling([...discussed, { kind: "turn_failed", reason: "cancelled" }], {}, { c2: { answer: "Celsius", at: ended.length } });
  assert.deepEqual(after.round, ["c1", "c2", "c4", "c5"]);
  assert.equal(after.preparing, false);

  // A chat from before rounds, one answer per message, still reads.
  const old = [
    start, choice("c1", storage), { kind: "turn_ended" },
    { kind: "user_message", text: G.answerMessage({ id: "c1", fields: storage }, "In a file"), fromApp: "workshop" }, choice("c2", units), { kind: "turn_ended" },
    { kind: "user_message", text: G.answerMessage({ id: "c2", fields: units }, "Celsius"), fromApp: "workshop" }, { kind: "turn_ended" },
  ];
  assert.deepEqual(G.readGrilling(old).decided.map((each) => each.answer), ["In a file", "Celsius"]);
  assert.deepEqual(G.readGrilling(old).open, []);
});

const agent = (text) => ({ kind: "agent_message", text });
const SUMMARY = {
  agreed: [
    { topic: "Tab", text: "A new tab, separate from Brews. Called Timer." },
    { topic: "Sound", text: "A beep when the water boils." },
  ],
  assumed: ["There's no volume control beyond Off."],
};
const summaryMessage = (value) => `Here's where we landed.\n\n\`\`\`summary\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}\n\`\`\`\n\nSay if anything should change.`;

test("the AI's summary is read from its latest ```summary block: a row per topic, and what it assumed", () => {
  assert.equal(G.readSummary([]), null);
  assert.equal(G.readSummary([agent("No summary here.")]), null);
  const events = [choice("c1", storage), { kind: "turn_ended" }, agent(summaryMessage(SUMMARY)), { kind: "turn_ended" }];
  assert.deepEqual(G.readSummary(events), { at: 2, ...SUMMARY });

  // A new block replaces it; words alone in an agreed row, and blank ones, are read as they can be.
  const changed = { agreed: [{ topic: "Tab", text: "Called Kettle." }, "Celsius only.", { topic: "", text: "" }], assumed: ["", "No sound"] };
  const later = [...events, { kind: "user_message", text: "Call it Kettle", fromApp: "workshop" }, agent(summaryMessage(changed))];
  assert.deepEqual(G.readSummary(later), { at: 5, agreed: [{ topic: "Tab", text: "Called Kettle." }, { topic: "", text: "Celsius only." }], assumed: ["No sound"] });
});

test("a summary block that can't be read is kept as its text, to show plainly", () => {
  const broken = G.readSummary([agent(summaryMessage("{ agreed: [ Tab: a new tab"))]);
  assert.equal(broken.at, 0);
  assert.match(broken.error, /isn't JSON/);
  assert.equal(broken.text, "{ agreed: [ Tab: a new tab");
  assert.match(G.readSummary([agent(summaryMessage({ agreed: "all of it" }))]).error, /isn't one Workshop can read/);
  assert.match(G.readSummary([agent(summaryMessage({ agreed: [], assumed: [] }))]).error, /empty/);
  const open = G.readSummary([agent("Sum up:\n```summary\n{\"agreed\": [")]);
  assert.match(open.error, /isn't closed/);
  assert.equal(open.text, '{"agreed": [');
});

test("Wrap up asks for the summary now; a reply to it with no block and no question is shown plainly once its turn ends", () => {
  assert.match(G.WRAP_UP_REQUEST, /```summary block holding JSON/);
  assert.match(G.WRAP_UP_REQUEST, /"assumed"/);
  const wrap = { kind: "user_message", text: G.WRAP_UP_REQUEST, fromApp: "workshop" };
  const replied = [choice("c1", storage), { kind: "turn_ended" }, wrap, agent("We agreed on a file, and Celsius.")];
  assert.equal(G.readSummary(replied), null);
  assert.deepEqual(G.readSummary([...replied, { kind: "turn_ended" }]), { at: 3, error: "The AI answered Wrap up with no summary Workshop can read.", text: "We agreed on a file, and Celsius." });
  // A reply that asks more questions first isn't a summary.
  assert.equal(G.readSummary([...replied, choice("c2", units), { kind: "turn_ended" }]), null);
  // A reply with a block is read as one; an earlier summary stands when the reply adds nothing.
  assert.deepEqual(G.readSummary([wrap, agent(summaryMessage(SUMMARY)), { kind: "turn_ended" }]), { at: 1, ...SUMMARY });
  const before = [agent(summaryMessage(SUMMARY)), { kind: "turn_ended" }, wrap, { kind: "turn_ended" }];
  assert.deepEqual(G.readSummary(before), { at: 0, ...SUMMARY });
});

test("Wrap up carries the round's answers given so far, which read back as decided, and its turn is known while it runs", () => {
  const entries = [{ card: { id: "c1", fields: storage }, answer: "In a file" }];
  assert.equal(G.wrapUpMessage([]), G.WRAP_UP_REQUEST);
  const message = G.wrapUpMessage(entries);
  assert.ok(message.endsWith(`\n\n${G.WRAP_UP_REQUEST}`));
  assert.deepEqual(G.readAnswers(message), [{ cardId: "c1", answer: "In a file" }]);
  const events = [choice("c1", storage), choice("c2", units), { kind: "turn_ended" }, { kind: "user_message", text: message, fromApp: "workshop" }];
  assert.deepEqual(G.readGrilling(events).decided.map((each) => each.answer), ["In a file"]);
  assert.equal(G.wrappingUp(events), true);
  assert.equal(G.wrappingUp([...events, { kind: "turn_ended" }]), false);
  assert.equal(G.wrappingUp([{ kind: "user_message", text: "Why a file?", fromApp: null }]), false);
  // Answered with no block, the reply is shown plainly, as for Wrap up alone.
  assert.equal(G.readSummary([...events, agent("Done: a file."), { kind: "turn_ended" }]).text, "Done: a file.");
});
