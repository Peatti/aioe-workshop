// The end of grilling, in the apps test kit's fake host with Workshop's own chat beside it (see fake-workshop.js): the
// AI's ```summary block is a card where the questions were, a row per topic, then "I assumed" above Write spec and To
// tickets; a new block updates it in place; questions asked after it come up first, and it returns after them; a block
// that can't be read shows its text plainly with the buttons; Wrap up asks for it before then; a wide screen has a box
// to ask for a change, and a phone the shell's chat bar; it survives a reload; and an old chat with no block can still
// reach both steps. The fake host neither echoes what the app sends nor runs turns: the tests send those events.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { skip, kit } = require("./kit.js");
const { WRAP_UP_REQUEST } = require("../grill.js");
const { startWorkshop, finish, reload } = require("./fake-workshop.js");

const WIDE = { width: 1400, height: 900 };
const PHONE = { width: 390, height: 844 };
const options = { skip, timeout: 90_000 };
const CHAT = "chat-grill-1";

const storage = { question: "Where are the boil times kept?", options: ["In a file", "In SQLite"], pick: "In a file" };
const units = { question: "Which units?", options: ["Celsius", "Fahrenheit"], pick: "Celsius" };
const choice = (id, fields) => ({ kind: "card_shown", card: { id, type: "choice", fields }, changed: false });
const ended = { kind: "turn_ended", stopReason: "end_turn" };
const echo = (text) => ({ kind: "user_message", text, fromApp: "workshop" });
const agent = (text) => ({ kind: "agent_message", text });
const answered = (cardId, answer) => ({ kind: "card_answered", cardId, answer, text: answer });

const SUMMARY = {
  agreed: [
    { topic: "Storage", text: "Boil times in a file, the last ten." },
    { topic: "Units", text: "Celsius only." },
  ],
  assumed: ["There's no way to clear the times beyond deleting the file."],
};
const summaryMessage = (value) => `That covers it.\n\n\`\`\`summary\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}\n\`\`\`\n\nSay if anything should change.`;
/** A grilling done: two questions answered, then the AI's summary. */
const DONE = [echo("Grill me"), choice("c1", storage), choice("c2", units), ended, answered("c1", "In a file"), answered("c2", "Celsius"), agent(summaryMessage(SUMMARY)), ended];

/** Workshop started, with the Grilling page open on a chat beside it holding `events`. */
async function grilling({ viewport = WIDE, events = [] } = {}) {
  const started = await startWorkshop({ viewport });
  const { host, frame } = started;
  await frame.locator(".card").first().waitFor({ timeout: 10_000 });
  await host.showChat({ sessionId: CHAT, events });
  await frame.getByRole("button", { name: /^Grilling/ }).click();
  return started;
}

const card = (frame) => frame.getByRole("region", { name: "Summary" });
const current = (frame) => frame.getByRole("region", { name: "Current question" });
const rows = (frame) => card(frame).locator(".agreed .row").allInnerTexts();
const posts = (host) => host.record.posts.map((post) => post.text);
/** The class names (else tag names) of the card's parts, in the order they are on the page. */
const parts = (frame) => card(frame).evaluate((section) => [...section.children].map((each) => each.className || each.tagName.toLowerCase()));

test("the AI's summary is a card where the questions were: a row per topic, then I assumed just above Write spec and To tickets", options, async () => {
  const { host, frame } = await grilling({ events: DONE });
  const { poll } = await kit();
  try {
    await card(frame).waitFor();
    await poll(() => rows(frame)).toEqual(["Storage\nBoil times in a file, the last ten.", "Units\nCelsius only."]);
    const assumed = card(frame).getByRole("region", { name: "I assumed" });
    assert.deepEqual(await assumed.locator("li").allInnerTexts(), ["There's no way to clear the times beyond deleting the file."]);
    // The rows, then I assumed, then the buttons; the box to ask for a change after them, on a wide screen.
    const order = await parts(frame);
    assert.ok(order.indexOf("agreed") < order.indexOf("assumed"));
    assert.equal(order[order.indexOf("assumed") + 1], "actions summary-actions");
    await card(frame).getByRole("button", { name: "Write spec" }).waitFor();
    await card(frame).getByRole("button", { name: "To tickets" }).waitFor();
    // They moved here: no Wrap up, no second Write spec, and no question.
    assert.equal(await frame.getByRole("button", { name: "Write spec" }).count(), 1);
    assert.equal(await frame.getByRole("button", { name: "Wrap up" }).count(), 0);
    assert.equal(await current(frame).count(), 0);
    assert.equal(await frame.locator("aside.decided .decisions li").count(), 2);
  } finally {
    await finish(host);
  }
});

test("Write spec and To tickets on the card ask the AI for their drafts", options, async () => {
  const { host, frame } = await grilling({ events: DONE });
  const { poll } = await kit();
  try {
    await card(frame).getByRole("button", { name: "Write spec" }).click();
    await poll(() => posts(host).length).toBe(1);
    assert.match(posts(host)[0], /```spec block/);
    await host.sendChatEvent(echo(posts(host)[0]));
    await host.sendChatEvent(agent("```spec\n# Boil times\n\nIn a file.\n```"));
    await host.sendChatEvent(ended);
    const spec = frame.getByRole("dialog", { name: "Spec draft" });
    await spec.waitFor();
    await spec.getByRole("button", { name: "Close" }).click();
    await spec.waitFor({ state: "detached" });

    // The summary is still there for the next step.
    await card(frame).getByRole("button", { name: "To tickets" }).click();
    await poll(() => posts(host).length).toBe(2);
    assert.match(posts(host)[1], /^Cut what we decided into tickets/);
    await host.sendChatEvent(echo(posts(host)[1]));
    await host.sendChatEvent(agent('```tickets\n[{ "title": "Keep boil times in a file", "body": "", "blockedBy": [] }]\n```'));
    await frame.getByRole("dialog", { name: "Tickets draft" }).waitFor();
  } finally {
    await finish(host);
  }
});

test("a change asked for on the card goes into the chat, and the new summary updates the card in place", options, async () => {
  const { host, frame } = await grilling({ events: DONE });
  const { poll } = await kit();
  try {
    await card(frame).waitFor();
    const send = card(frame).getByRole("button", { name: "Send" });
    assert.equal(await send.isDisabled(), true);
    await card(frame).getByRole("textbox", { name: "Ask for a change" }).fill("Keep twenty boil times, not ten.");
    await send.click();
    await poll(() => posts(host)).toEqual(["Keep twenty boil times, not ten."]);
    // Emptied once the message is sent, which the host answers just after recording it.
    await poll(() => card(frame).getByRole("textbox", { name: "Ask for a change" }).inputValue()).toBe("");

    // While the AI answers, the card stays, saying so; its new block replaces the rows.
    await host.sendChatEvent(echo(posts(host)[0]));
    await frame.getByText("The AI is answering.").waitFor();
    await card(frame).waitFor();
    await host.sendChatEvent(agent(summaryMessage({ ...SUMMARY, agreed: [{ topic: "Storage", text: "Boil times in a file, the last twenty." }, SUMMARY.agreed[1]] })));
    await poll(() => rows(frame)).toEqual(["Storage\nBoil times in a file, the last twenty.", "Units\nCelsius only."]);
    await host.sendChatEvent(ended);
    await poll(() => frame.getByText("The AI is answering.").count()).toBe(0);
    assert.equal(await card(frame).count(), 1);
  } finally {
    await finish(host);
  }
});

test("questions the AI asks after the summary come up, and the summary returns after them", options, async () => {
  const { host, frame } = await grilling({ events: DONE });
  const { poll } = await kit();
  try {
    await card(frame).waitFor();
    await card(frame).getByRole("textbox", { name: "Ask for a change" }).fill("Should it whistle?");
    await card(frame).getByRole("button", { name: "Send" }).click();
    await poll(() => posts(host).length).toBe(1);
    await host.sendChatEvent(echo(posts(host)[0]));
    await host.sendChatEvent(choice("c3", { question: "Should it whistle?", options: ["Yes", "No"], pick: "Yes" }));
    await frame.getByText("Preparing the questions: 1 so far…").waitFor();
    await host.sendChatEvent(ended);

    await current(frame).getByRole("heading", { name: "Should it whistle?" }).waitFor();
    assert.equal(await card(frame).count(), 0);
    await current(frame).getByRole("button", { name: "Accept" }).click();
    await poll(() => posts(host).length).toBe(2);
    // Answered, the summary returns while the AI writes its next one.
    await card(frame).waitFor();
    await host.sendChatEvent(echo(posts(host)[1]));
    await host.sendChatEvent(agent(summaryMessage({ ...SUMMARY, agreed: [...SUMMARY.agreed, { topic: "Whistle", text: "It whistles." }] })));
    await host.sendChatEvent(ended);
    await poll(() => rows(frame)).toEqual(["Storage\nBoil times in a file, the last ten.", "Units\nCelsius only.", "Whistle\nIt whistles."]);
  } finally {
    await finish(host);
  }
});

test("a summary block that can't be read shows its text plainly, with both buttons", options, async () => {
  const { host, frame } = await grilling({ events: [choice("c1", storage), answered("c1", "In a file"), agent(summaryMessage("Storage: a file\nUnits: Celsius")), ended] });
  try {
    await card(frame).waitFor();
    await card(frame).getByText("The AI's summary isn't JSON Workshop can read. Here it is as the AI wrote it.").waitFor();
    assert.equal(await card(frame).locator(".plain-summary").innerText(), "Storage: a file\nUnits: Celsius");
    await card(frame).getByRole("button", { name: "Write spec" }).waitFor();
    await card(frame).getByRole("button", { name: "To tickets" }).waitFor();
  } finally {
    await finish(host);
  }
});

test("before the summary, Wrap up is one quiet button that asks the AI to summarise now, with the round's answers given so far", options, async () => {
  const { host, frame } = await grilling({ events: [choice("c1", storage), choice("c2", units), ended] });
  const { poll } = await kit();
  try {
    // All through the questions, only Wrap up: Write spec and To tickets wait for the summary.
    await current(frame).getByRole("heading", { name: "Where are the boil times kept?" }).waitFor();
    const wrap = frame.getByRole("button", { name: "Wrap up" });
    assert.match(await wrap.getAttribute("class"), /quiet-button/);
    assert.equal(await frame.getByRole("button", { name: "Write spec" }).count(), 0);
    assert.equal(await frame.getByRole("button", { name: "To tickets" }).count(), 0);

    // Half-way through the round: the answer given goes with Wrap up, and is decided.
    await current(frame).getByRole("button", { name: "Accept" }).click();
    await current(frame).getByRole("heading", { name: "Which units?" }).waitFor();
    await wrap.click();
    const sent = `Answer to card c1, “Where are the boil times kept?”:\nIn a file\n\n${WRAP_UP_REQUEST}`;
    await poll(() => posts(host)).toEqual([sent]);
    await poll(() => frame.locator("aside.decided .decisions li").allInnerTexts()).toEqual(["Where are the boil times kept?\nIn a file"]);
    await host.sendChatEvent(echo(sent));
    await frame.getByRole("button", { name: "Wrapping up…" }).waitFor();
    assert.equal(await frame.getByRole("button", { name: "Wrapping up…" }).isDisabled(), true);

    // The question left open, the AI settles itself: its summary takes the card's place.
    await host.sendChatEvent(agent(summaryMessage(SUMMARY)));
    await host.sendChatEvent(ended);
    await card(frame).waitFor();
    assert.equal(await current(frame).count(), 0);
    assert.equal(await frame.getByRole("button", { name: /^Wrap/ }).count(), 0);
    assert.equal(await frame.getByRole("button", { name: /^Grilling/ }).innerText(), "Grilling");
  } finally {
    await finish(host);
  }
});

test("Wrap up answered with no block shows the AI's reply plainly, with both buttons", options, async () => {
  const { host, frame } = await grilling({ events: [choice("c1", storage), answered("c1", "In a file"), ended] });
  const { poll } = await kit();
  try {
    await frame.getByRole("button", { name: "Wrap up" }).click();
    await poll(() => posts(host).length).toBe(1);
    await host.sendChatEvent(echo(WRAP_UP_REQUEST));
    await host.sendChatEvent(agent("We agreed to keep the times in a file."));
    await frame.getByText("Summing up what you agreed…").waitFor();
    await host.sendChatEvent(ended);
    await card(frame).locator(".plain-summary").getByText("We agreed to keep the times in a file.").waitFor();
    await card(frame).getByRole("button", { name: "To tickets" }).waitFor();
  } finally {
    await finish(host);
  }
});

test("on a phone the card has no box of its own, the shell's chat bar is there; a wide screen has one", options, async () => {
  const { host, frame } = await grilling({ viewport: PHONE, events: DONE });
  const { poll } = await kit();
  try {
    await card(frame).waitFor();
    assert.equal(await card(frame).getByRole("textbox").count(), 0);
    await card(frame).getByText("To change it, say so in the chat bar below").waitFor();
    await poll(() => rows(frame)).toEqual(["Storage\nBoil times in a file, the last ten.", "Units\nCelsius only."]);
    await card(frame).getByRole("button", { name: "Write spec" }).waitFor();
    await card(frame).getByRole("button", { name: "To tickets" }).waitFor();
    // The topic sits above its text on a phone.
    const [topic, words] = await card(frame).locator(".agreed .row").first().evaluate((row) => [...row.children].map((each) => each.getBoundingClientRect().top));
    assert.ok(words > topic);
  } finally {
    await finish(host);
  }
  const wide = await grilling({ viewport: WIDE, events: DONE });
  try {
    await card(wide.frame).getByRole("textbox", { name: "Ask for a change" }).waitFor();
  } finally {
    await finish(wide.host);
  }
});

test("the summary survives a reload: it is read from the chat again", options, async () => {
  const { host, frame } = await grilling({ events: DONE });
  const { poll } = await kit();
  try {
    await card(frame).waitFor();
    await reload(host, CHAT);
    await frame.getByRole("button", { name: /^Grilling/ }).click();
    await card(frame).waitFor();
    await poll(() => rows(frame)).toEqual(["Storage\nBoil times in a file, the last ten.", "Units\nCelsius only."]);
    await card(frame).getByRole("region", { name: "I assumed" }).waitFor();
  } finally {
    await finish(host);
  }
});

test("an old chat with no summary block still reaches Write spec and To tickets", options, async () => {
  const events = [choice("c1", storage), ended, echo("Answer to card c1, “Where are the boil times kept?”:\nIn a file"), agent("I think we're done. Press Write spec when you're ready."), ended];
  const { host, frame } = await grilling({ events });
  const { poll } = await kit();
  try {
    await frame.getByText("Nothing open.").waitFor();
    assert.equal(await card(frame).count(), 0);
    await frame.getByRole("button", { name: "Wrap up" }).waitFor();
    await frame.getByRole("button", { name: "Write spec" }).click();
    await poll(() => posts(host).length).toBe(1);
    assert.match(posts(host)[0], /```spec block/);
    await host.sendChatEvent(echo(posts(host)[0]));
    await host.sendChatEvent(ended);
    await frame.getByRole("button", { name: "To tickets" }).click();
    await poll(() => posts(host).length).toBe(2);
    assert.match(posts(host)[1], /```tickets block/);
  } finally {
    await finish(host);
  }
});
