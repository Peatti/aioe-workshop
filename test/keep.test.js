// What Workshop keeps of a grilling in the brain (keep.js): the notes' paths and format, read leniently, and what
// publishing a tickets draft still has to do, so nothing is made twice.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const K = require("../keep.js");

const kettle = { name: "kettle", repo: "ada-example/kettle" };
const ticket = (key, title, blockedBy = [], body = "") => ({ key, title, body, blockedBy });

test("a grilling's note is at workshop/grilling/<chat>, an idea's at workshop/ideas/<project>, as path parts", () => {
  assert.equal(K.chatPath("chat-grill-1"), "workshop/grilling/chat-grill-1");
  assert.equal(K.chatPath("Chat 7/../x"), "workshop/grilling/chat-7-x");
  assert.equal(K.ideaPath("kettle"), "workshop/ideas/kettle");
  assert.equal(K.ideaPath("___"), "workshop/ideas/unnamed");
  assert.equal(K.issueUrl("ada-example/kettle", 7), "https://github.com/ada-example/kettle/issues/7");
});

test("a grilling's record is written in its note's block and read back, keeping the rest of the note as it was", () => {
  const kept = {
    idea: "Keep the boil times",
    project: kettle,
    spec: { number: 7, repo: "ada-example/kettle", title: "Boil times", body: "In a file.", from: 3 },
    drafts: {
      spec: { project: kettle, title: "Boil times", body: "In a file.", from: 3, number: 7 },
      tickets: { project: kettle, from: 5, tickets: [ticket("t1", "Keep them"), ticket("t2", "Show them", ["t1", 2])], published: { t1: { number: 8, title: "Keep them", body: "" } }, linked: [], queued: [] },
    },
  };
  const made = K.grillingNote(kept, "", "chat-grill-1");
  assert.match(made, /^---\ntitle: "Grilling: Keep the boil times"\nchat: "chat-grill-1"\n---\n# Grilling: Keep the boil times\n/);
  assert.deepEqual(K.readGrillingNote(made), { record: K.recordOf(kept) });

  // The user's own words around the block stay when it is written again.
  const edited = made.replace("# Grilling: Keep the boil times", "# Grilling: Keep the boil times\n\nMy own note.");
  const again = K.grillingNote({ ...kept, idea: "Keep boil times" }, edited, "chat-grill-1");
  assert.match(again, /My own note\./);
  // A part of the block another app or agent added stays too.
  const theirs = again.replace('"idea":', '"theirs": "kept",\n  "idea":');
  assert.match(K.grillingNote(kept, theirs, "chat-grill-1"), /"theirs": "kept"/);
  assert.equal(K.readGrillingNote(again).record.idea, "Keep boil times");
});

test("a grilling's note is read leniently: what can't be read is left out, and a block that isn't JSON starts afresh", () => {
  const block = (json) => "# Mine\n\n```workshop-grilling\n" + json + "\n```\n";
  const read = K.readGrillingNote(block(JSON.stringify({
    idea: 4,
    project: { name: "kettle", repo: "not a repo" },
    spec: { number: "7", repo: "ada-example/kettle" },
    drafts: {
      spec: { title: "Boil times", extra: true },
      tickets: { tickets: [{ key: "t1", title: "Keep them", blockedBy: ["t9", 0, 12, null] }, { title: "No key" }, { key: "t1", title: "Twice" }], published: { t1: { number: 8 }, t7: { number: 9 } }, linked: [4, "8<7"], queued: ["8", 8] },
    },
    round: { c1: { answer: "In a file", at: 3 }, c2: { answer: "", at: 4 }, c3: { answer: "Celsius" } },
    unknown: "ignored",
  })));
  assert.equal(read.unreadable, undefined);
  assert.deepEqual(read.record, {
    idea: "",
    project: null,
    spec: null,
    drafts: {
      spec: { project: null, title: "Boil times", body: "", from: null },
      tickets: { project: null, from: null, tickets: [ticket("t1", "Keep them", ["t9", 12])], published: { t1: { number: 8, title: "", body: "" } }, linked: ["8<7"], queued: [8] },
    },
    round: { c1: { answer: "In a file", at: 3 } },
  });
  assert.deepEqual(K.readGrillingNote(block("{ not json")), { record: K.recordOf(null), unreadable: true });
  assert.deepEqual(K.readGrillingNote(""), { record: K.recordOf(null), unreadable: false });
  assert.equal(K.recordText({}), K.recordText(K.recordOf(null)));
});

test("an idea's note holds the idea as its text", () => {
  const made = K.ideaNote("  Keep the boil times\nin a file  ", "ada-example/kettle");
  assert.equal(K.readIdeaNote(made), "Keep the boil times\nin a file");
  assert.equal(K.readIdeaNote(K.ideaNote("", "ada-example/kettle")), "");
  assert.equal(K.readIdeaNote("Just words"), "Just words");
});

test("publishing tickets has left only what isn't done: those not made, those edited, links not made, issues not queued", () => {
  const draft = {
    tickets: [ticket("t1", "Keep them"), ticket("t2", "Show them", ["t1"]), ticket("t3", "Warn", ["t2", 4])],
    published: {},
    linked: [],
    queued: [],
  };
  const none = K.ticketWork(draft);
  assert.deepEqual([none.make.map((t) => t.key), none.update, none.links.length, none.queue, none.done], [["t1", "t2", "t3"], [], 3, [], false]);

  // Cut off after the first was made: only the rest are left to make.
  const part = { ...draft, published: { t1: { number: 7, title: "Keep them", body: "" } } };
  assert.deepEqual(K.ticketWork(part).make.map((t) => t.key), ["t2", "t3"]);
  assert.deepEqual(K.ticketWork(part).queue, [7]);

  const all = {
    ...draft,
    published: { t1: { number: 7, title: "Keep them", body: "" }, t2: { number: 8, title: "Show them", body: "" }, t3: { number: 9, title: "Warn", body: "" } },
    linked: [K.linkId(8, 7), K.linkId(9, 8), K.linkId(9, 4)],
    queued: [7, 8, 9],
  };
  assert.equal(K.ticketWork(all).done, true);
  // An edit to a published ticket's title (spaces aside) or text is an update, not a new ticket.
  assert.equal(K.ticketWork({ ...all, tickets: all.tickets.map((t) => (t.key === "t2" ? { ...t, title: " Show them " } : t)) }).done, true);
  const edited = K.ticketWork({ ...all, tickets: all.tickets.map((t) => (t.key === "t2" ? { ...t, body: "On the screen." } : t)) });
  assert.deepEqual([edited.make, edited.update.map((t) => t.key)], [[], ["t2"]]);
  // One added: made, linked and queued; nothing else.
  const added = K.ticketWork({ ...all, tickets: [...all.tickets, ticket(K.newKey(all.tickets), "Log", ["t1"])] });
  assert.deepEqual([added.make.map((t) => t.key), added.update, added.links.map((l) => l.ticket.key), added.queue], [["t4"], [], ["t4"], []]);
});

test("the AI's new tickets, as an update, take the places of those in the draft, keeping their keys and the published ones' links", () => {
  const draft = {
    tickets: [ticket("t1", "Keep them"), ticket("t2", "Show them", ["t1"]), ticket("t5", "Mine")],
    published: { t1: { number: 7, title: "Keep them", body: "" }, t2: { number: 8, title: "Show them", body: "" } },
  };
  const ai = [ticket("t1", "Keep them in a file"), ticket("t2", "Show the last", []), ticket("t3", "Warn", ["t2"]), ticket("t4", "Log", ["t3", 12])];
  assert.deepEqual(K.ticketsUpdatedFrom(draft, ai), [
    ticket("t1", "Keep them in a file"),
    ticket("t2", "Show the last", ["t1"]),
    ticket("t5", "Warn", ["t2"]),
    ticket("t4", "Log", ["t5", 12]),
  ]);
  // Fewer than were published: the published ones beyond stay, as they are on GitHub.
  assert.deepEqual(K.ticketsUpdatedFrom(draft, [ticket("t1", "One")]).map((t) => [t.key, t.title]), [["t1", "One"], ["t2", "Show them"]]);
});
