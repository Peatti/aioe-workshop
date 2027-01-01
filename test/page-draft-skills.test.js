// Write spec and To tickets run the user's `to-spec` and `to-tickets` skills (apps spec 0.13, `_meta["aioe/skill"]`),
// in the apps test kit's fake host with Workshop's own chat beside it (see fake-workshop.js): each names its skill and
// says to publish nothing, with and without a spec published; the skill's question comes as a Choice card, answered as
// in grilling, then the draft, and its answer doesn't bring the summary back; and a chat not given the skill sends
// nothing, says which is missing, and goes on without it when asked. The fake host neither echoes what the app sends
// nor runs turns: the tests send those events.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { skip, kit } = require("./kit.js");
const { startWorkshop, finish } = require("./fake-workshop.js");

const WIDE = { width: 1400, height: 900 };
const options = { skip, timeout: 90_000 };
const CHAT = "chat-grill-1";

const storage = { question: "Where are the boil times kept?", options: ["In a file", "In SQLite"], pick: "In a file" };
const seams = { question: "Which seams should the tests go through?", options: ["The page", "The file"], pick: "The page" };
const choice = (id, fields) => ({ kind: "card_shown", card: { id, type: "choice", fields }, changed: false });
const ended = { kind: "turn_ended", stopReason: "end_turn" };
const echo = (text, skill = null) => ({ kind: "user_message", text, fromApp: "workshop", ...(skill ? { skill } : {}) });
const agent = (text) => ({ kind: "agent_message", text });
const answered = (cardId, answer) => ({ kind: "card_answered", cardId, answer, text: answer });
const SUMMARY = { agreed: [{ topic: "Storage", text: "Boil times in a file." }], assumed: [] };
const DONE = [echo("Grill me"), choice("c1", storage), ended, answered("c1", "In a file"), agent("Done.\n\n```summary\n" + JSON.stringify(SUMMARY) + "\n```"), ended];
const SPEC = "The draft.\n\n```spec\n# Boil times\n\nThe kettle keeps its boil times in a file.\n```";
const TICKETS = '```tickets\n[{ "title": "Keep boil times in a file", "body": "", "blockedBy": [] }]\n```';

/** Workshop started, with the Grilling page open on a chat beside it holding `events`. */
async function grilling({ events = DONE, ...rest } = {}) {
  const started = await startWorkshop({ viewport: WIDE, ...rest });
  await started.frame.locator(".card").first().waitFor({ timeout: 10_000 });
  await started.host.showChat({ sessionId: CHAT, events });
  await started.frame.getByRole("button", { name: /^Grilling/ }).click();
  return started;
}

const summary = (frame) => frame.getByRole("region", { name: "Summary" });
const current = (frame) => frame.getByRole("region", { name: "Current question" });
const missing = (frame) => frame.getByRole("region", { name: "Skill missing" });

test("Write spec runs to-spec and To tickets runs to-tickets, each saying to publish nothing, without a spec and with one", options, async () => {
  const { host, frame } = await grilling();
  const { poll } = await kit();
  try {
    await summary(frame).getByRole("button", { name: "To tickets" }).click();
    await poll(() => host.record.posts.length).toBe(1);
    const first = host.record.posts[0];
    assert.equal(first.skill, "to-tickets");
    assert.match(first.text, /^Cut what we decided into tickets, with the to-tickets skill,/);
    assert.match(first.text, /Publish nothing.*whatever the skill says about publishing or labels/);
    await host.sendChatEvent(echo(first.text, "to-tickets"));
    await host.sendChatEvent(agent(TICKETS));
    await host.sendChatEvent(ended);
    const ticketsDraft = frame.getByRole("dialog", { name: "Tickets draft" });
    await ticketsDraft.waitFor();
    await ticketsDraft.getByRole("button", { name: "Close" }).click();

    await summary(frame).getByRole("button", { name: "Write spec" }).click();
    await poll(() => host.record.posts.length).toBe(2);
    const second = host.record.posts[1];
    assert.equal(second.skill, "to-spec");
    assert.match(second.text, /with the to-spec skill/);
    assert.match(second.text, /Publish nothing.*whatever the skill says about publishing or labels/);
    await host.sendChatEvent(echo(second.text, "to-spec"));
    await host.sendChatEvent(agent(SPEC));
    await host.sendChatEvent(ended);
    const specDraft = frame.getByRole("dialog", { name: "Spec draft" });
    await specDraft.getByRole("button", { name: "OK, publish the spec" }).click();
    await specDraft.getByText("Published as #7 in ada-example/kettle.").waitFor();

    // With the spec published, To tickets names it, and still runs to-tickets.
    await specDraft.getByRole("button", { name: "To tickets" }).click();
    await poll(() => host.record.posts.length).toBe(3);
    const third = host.record.posts[2];
    assert.equal(third.skill, "to-tickets");
    assert.match(third.text, /^Cut the spec, #7, into tickets, with the to-tickets skill,/);
    assert.match(third.text, /Publish nothing/);
  } finally {
    await finish(host);
  }
});

test("the skill's question comes as a Choice card, answered as in grilling, then the draft; its answer doesn't bring the summary back", options, async () => {
  const { host, frame } = await grilling();
  const { poll } = await kit();
  try {
    await summary(frame).getByRole("button", { name: "Write spec" }).click();
    await poll(() => host.record.posts.length).toBe(1);
    await host.sendChatEvent(echo(host.record.posts[0].text, "to-spec"));
    await host.sendChatEvent(choice("s1", seams));
    await frame.getByText("Preparing the questions: 1 so far…").waitFor();
    assert.equal(await summary(frame).count(), 0);
    await host.sendChatEvent(ended);

    // Answered as in grilling: the card up, the AI's pick ticked, Accept sends it.
    await current(frame).getByRole("heading", { name: "Which seams should the tests go through?" }).waitFor();
    await current(frame).getByRole("button", { name: "Accept" }).click();
    await poll(() => host.record.posts.length).toBe(2);
    const answer = host.record.posts[1];
    assert.match(answer.text, /^Answer to card s1, “Which seams should the tests go through\?”:\nThe page/);
    assert.equal(answer.skill, null);
    await host.sendChatEvent(echo(answer.text));

    // The summary stays away while the draft is written.
    await frame.getByText("The AI is writing the spec.").waitFor();
    assert.equal(await summary(frame).count(), 0);
    assert.equal(await current(frame).count(), 0);
    assert.equal(await frame.getByRole("button", { name: "Wrap up" }).count(), 0);
    await poll(() => frame.locator("aside.decided .decisions li").allInnerTexts()).toEqual(["Where are the boil times kept?\nIn a file", "Which seams should the tests go through?\nThe page"]);

    await host.sendChatEvent(agent(SPEC));
    await host.sendChatEvent(ended);
    const draft = frame.getByRole("dialog", { name: "Spec draft" });
    await draft.waitFor();
    assert.equal(await draft.getByRole("textbox", { name: "Title" }).inputValue(), "Boil times");
    // Once the draft has come, the summary is back for the next step.
    await summary(frame).waitFor();
  } finally {
    await finish(host);
  }
});

test("a chat not given the skill sends nothing, says which is missing, and goes on without it when asked", options, async () => {
  const { host, frame } = await grilling({ skills: ["to-tickets"] });
  const { poll } = await kit();
  try {
    await summary(frame).getByRole("button", { name: "Write spec" }).click();
    await missing(frame).waitFor();
    assert.match(await missing(frame).innerText(), /This chat wasn't given the to-spec skill, so Workshop sent nothing\./);
    await frame.locator("#said").getByText("This chat wasn't given the to-spec skill, so Workshop sent nothing.").waitFor();
    assert.equal(host.record.posts.length, 0);
    // Not asked, so still Write spec, not Writing the spec.
    await summary(frame).getByRole("button", { name: "Write spec" }).waitFor();

    await missing(frame).getByRole("button", { name: "Go on without it" }).click();
    await poll(() => host.record.posts.length).toBe(1);
    const sent = host.record.posts[0];
    assert.equal(sent.skill, null);
    assert.match(sent.text, /^Write the spec from what we decided, as a draft for me to edit in Workshop/);
    assert.doesNotMatch(sent.text, /skill/);
    assert.match(sent.text, /Publish nothing/);
    await poll(() => missing(frame).count()).toBe(0);
    await host.sendChatEvent(echo(sent.text));
    await host.sendChatEvent(agent(SPEC));
    await host.sendChatEvent(ended);
    await frame.getByRole("dialog", { name: "Spec draft" }).waitFor();
    await frame.getByRole("dialog", { name: "Spec draft" }).getByRole("button", { name: "Close" }).click();

    // To tickets, whose skill the chat was given, runs it.
    await summary(frame).getByRole("button", { name: "To tickets" }).click();
    await poll(() => host.record.posts.length).toBe(2);
    assert.equal(host.record.posts[1].skill, "to-tickets");
    assert.equal(await missing(frame).count(), 0);
  } finally {
    await finish(host);
  }
});

test("Not now puts the missing skill's offer away, sending nothing", options, async () => {
  const { host, frame } = await grilling({ skills: [] });
  try {
    await summary(frame).getByRole("button", { name: "To tickets" }).click();
    await missing(frame).getByText("to-tickets").waitFor();
    await missing(frame).getByRole("button", { name: "Not now" }).click();
    await missing(frame).waitFor({ state: "detached" });
    assert.equal(host.record.posts.length, 0);
  } finally {
    await finish(host);
  }
});
