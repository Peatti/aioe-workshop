// Grilling on a phone, in the apps test kit's fake host with Workshop's own chat beside it (see fake-workshop.js):
// Accept and Discuss float at the bottom right of the frame, just above the shell's chat bar, so a long question is
// answered without scrolling; the page scrolls its last option and the own-answer box clear of them; Keep it joins
// them for a reopened decision, and a card answered in the chat has Discuss alone; while the box is typed in they sit
// under it. A wide screen keeps them at the card's end.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { skip, kit } = require("./kit.js");
const { startWorkshop, finish } = require("./fake-workshop.js");

const PHONE = { width: 390, height: 600 };
const WIDE = { width: 1400, height: 900 };
const options = { skip, timeout: 90_000 };
const CHAT = "chat-grill-1";

const long = "The kettle keeps its boil times between boils, and a long question needs room to say why. ".repeat(12);
const storage = {
  question: "Where are the boil times kept?",
  context: long,
  options: [
    { label: "In a file", hint: "Nothing to run, and a few dozen times fit." },
    { label: "In SQLite", hint: "Queries, at the cost of a dependency." },
    { label: "In the kettle's flash", hint: "No host needed, but little room." },
  ],
  pick: "In a file",
  why: "The kettle keeps a few dozen times at most.",
  other: true,
};
const units = { question: "Which units?", context: long, options: ["Celsius", "Fahrenheit"], pick: "Celsius" };
/** A card the page can't answer: no options, so it is answered in the chat. */
const name = { question: "What is the kettle called?", context: long, mode: "free" };
const choice = (id, fields) => ({ kind: "card_shown", card: { id, type: "choice", fields }, changed: false });

/** Workshop started, with the Grilling page open on a chat beside it holding `events`. */
async function grilling({ viewport = PHONE, events = [] } = {}) {
  const started = await startWorkshop({ viewport });
  const { host, frame } = started;
  await frame.locator(".card").first().waitFor({ timeout: 10_000 });
  await host.showChat({ sessionId: CHAT, events });
  await frame.getByRole("button", { name: /^Grilling/ }).click();
  return started;
}

const current = (frame) => frame.getByRole("region", { name: "Current question" });
const posts = (host) => host.record.posts.map((post) => post.text);

/** A box on the page, as the frame's window sees it. */
const box = (locator) =>
  locator.evaluate((element) => {
    const { top, bottom, left, right } = element.getBoundingClientRect();
    return { top, bottom, left, right };
  });

/** The frame's window: its size, how far it is scrolled, and how far it can be. */
const viewport = (frame) =>
  frame.locator("body").evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    scrolled: window.scrollY,
    most: document.documentElement.scrollHeight - window.innerHeight,
  }));

/** How the card's buttons are placed: `fixed` floating, `static` in the page. */
const position = (frame) => current(frame).locator(".choice-actions").evaluate((element) => getComputedStyle(element).position);

/** Scrolled to the end of the page: whether the last option and the own-answer box are in view and clear of the buttons. */
async function clearAtTheEnd(frame) {
  await frame.locator("body").evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const view = await viewport(frame);
  if (view.scrolled !== view.most) return false;
  const actions = await box(current(frame).locator(".choice-actions"));
  const last = await box(current(frame).locator(".option").last());
  const answer = await box(current(frame).getByRole("textbox", { name: /Your own answer/ }));
  return answer.bottom <= view.height && !overlap(last, actions) && !overlap(answer, actions);
}

const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** The card's buttons, by name, in order. */
const buttons = (frame) => current(frame).locator(".choice-actions button").allInnerTexts();

/** Whether the card's buttons float, at the bottom right of the frame, within it, without its being scrolled. */
async function floating(frame) {
  const view = await viewport(frame);
  const actions = await box(current(frame).locator(".choice-actions"));
  return (await position(frame)) === "fixed" && actions.bottom <= view.height && actions.bottom >= view.height - 24 && actions.right <= view.width && actions.right >= view.width - 24 && actions.top >= 0;
}

test("on a phone, Accept and Discuss float in view on a long card, and the last option and the box scroll clear of them", options, async () => {
  const { host, frame } = await grilling({ events: [choice("c1", storage), choice("c2", units)] });
  const { poll } = await kit();
  try {
    await current(frame).getByRole("heading", { name: "Where are the boil times kept?" }).waitFor();
    // Polled: the stylesheet may come after the first drawing.
    await poll(() => floating(frame)).toBe(true);
    const start = await viewport(frame);
    assert.equal(start.scrolled, 0);
    assert.ok(start.most > 0, "the card is longer than the phone's screen");
    assert.deepEqual(await buttons(frame), ["Accept", "Discuss"]);
    const last = current(frame).locator(".option").last();
    assert.ok((await box(last)).top > start.height, "the last option is out of view at first");

    // At the end of the scroll, the last option and the box are clear of the buttons.
    await poll(() => clearAtTheEnd(frame)).toBe(true);

    // Accept, scrolled to the top again, works from where it floats.
    await frame.locator("body").evaluate(() => window.scrollTo(0, 0));
    await current(frame).getByRole("radio", { name: /In SQLite/ }).check();
    await frame.locator("body").evaluate(() => window.scrollTo(0, 0));
    await current(frame).getByRole("button", { name: "Accept" }).click();
    await current(frame).getByRole("heading", { name: "Which units?" }).waitFor();
    await poll(() => floating(frame)).toBe(true);
    assert.deepEqual(posts(host), []);
  } finally {
    await finish(host);
  }
});

test("on a phone, Keep it floats with them for a reopened decision, and a card answered in the chat has Discuss alone", options, async () => {
  const events = [choice("c1", storage), { kind: "card_answered", cardId: "c1", answer: "In SQLite", text: "In SQLite" }, choice("c2", name)];
  const { host, frame } = await grilling({ events });
  const { poll } = await kit();
  try {
    await current(frame).getByRole("heading", { name: "What is the kettle called?" }).waitFor();
    await poll(() => floating(frame)).toBe(true);
    assert.deepEqual(await buttons(frame), ["Discuss"]);
    assert.equal((await viewport(frame)).scrolled, 0);

    await frame.getByRole("button", { name: "Decided (1)" }).click();
    await frame.getByRole("dialog", { name: "Decided" }).getByRole("button", { name: /Where are the boil times kept\?/ }).click();
    await current(frame).getByRole("heading", { name: "Where are the boil times kept?" }).waitFor();
    await poll(() => floating(frame)).toBe(true);
    assert.deepEqual(await buttons(frame), ["Accept", "Discuss", "Keep it"]);
    await poll(() => clearAtTheEnd(frame)).toBe(true);
    await frame.locator("body").evaluate(() => window.scrollTo(0, 0));

    // Keep it, tapped where it floats, goes back to the question still open.
    await current(frame).getByRole("button", { name: "Keep it" }).click();
    await current(frame).getByRole("heading", { name: "What is the kettle called?" }).waitFor();
    assert.deepEqual(posts(host), []);
  } finally {
    await finish(host);
  }
});

test("on a phone, while the own answer is typed, the buttons sit under its box, and Accept there takes it", options, async () => {
  const { host, frame } = await grilling({ events: [choice("c1", storage), choice("c2", units)] });
  const { poll } = await kit();
  try {
    await poll(() => floating(frame)).toBe(true);
    const field = current(frame).getByRole("textbox", { name: /Your own answer/ });
    await field.fill("In the lid");
    await poll(() => position(frame)).toBe("static");
    const answer = await box(field);
    const actions = await box(current(frame).locator(".choice-actions"));
    assert.equal(overlap(answer, actions), false, "the buttons don't cover the box");
    assert.ok(actions.top >= answer.bottom && actions.top - answer.bottom < 40, "the buttons are just under the box");

    // A press on Accept keeps the box's focus, so they stay where they are, and the press lands.
    await current(frame).getByRole("button", { name: "Accept" }).click();
    await current(frame).getByRole("heading", { name: "Which units?" }).waitFor();
    assert.deepEqual(posts(host), []);
    // Once the box is left, they float again.
    await frame.getByRole("heading", { name: "Which units?" }).click();
    await poll(() => floating(frame)).toBe(true);
    await current(frame).getByRole("button", { name: "Back" }).click();
    await poll(() => current(frame).getByRole("textbox", { name: /Your own answer/ }).inputValue()).toBe("In the lid");
  } finally {
    await finish(host);
  }
});

test("on a wide screen, Accept and Discuss stay at the card's end", options, async () => {
  const { host, frame } = await grilling({ viewport: WIDE, events: [choice("c1", storage)] });
  try {
    await current(frame).getByRole("heading", { name: "Where are the boil times kept?" }).waitFor();
    const { poll } = await kit();
    // Read in one go, and polled: a redraw between finding the buttons and reading them would read a detached copy.
    await poll(() =>
      frame.locator("body").evaluate(() => {
        const card = document.querySelector('[aria-label="Current question"]');
        const actions = card?.querySelector(".choice-actions");
        const answer = card?.querySelector("#own-answer");
        if (!actions || !answer) return null;
        const [where, box, own] = [actions, card, answer].map((each) => each.getBoundingClientRect());
        return {
          position: getComputedStyle(actions).position,
          underTheBox: where.top >= own.bottom,
          insideTheCard: where.bottom <= box.bottom,
          atTheLeft: where.left - box.left < 40,
        };
      }),
    ).toEqual({ position: "static", underTheBox: true, insideTheCard: true, atTheLeft: true });
    assert.deepEqual(await buttons(frame), ["Accept", "Discuss"]);
  } finally {
    await finish(host);
  }
});
