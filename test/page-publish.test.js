// Publishing a grilling's drafts in the apps test kit's fake host (see fake-workshop.js), and what Workshop keeps of
// it in its brain branch, `workshop`: a published draft shows it, is never published twice, and OK'ing it again updates
// what was published; the AI's new draft after a publish asks whether it updates it; the drafts, the spec published,
// how far publishing got and the idea typed before Start grilling survive a reload; and without the branch, Workshop
// works on, saying that drafts won't be kept.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { skip, kit } = require("./kit.js");
const { madeUpStore, startWorkshop, reload, note, githubCalls, projectCalls, finish } = require("./fake-workshop.js");

const WIDE = { width: 1400, height: 900 };
const options = { skip, timeout: 120_000 };
const CHAT = "chat-grill-1";
const NOTE = "workshop/grilling/chat-grill-1";

const SPEC = "Here's the draft.\n\n```spec\n# Boil times\n\nThe kettle keeps its boil times in a file.\n```";
const SPEC_AGAIN = "Better:\n\n```spec\n# Boil times, kept\n\nThe kettle keeps its last ten boil times in a file.\n```";
const tickets = (list) => "```tickets\n" + JSON.stringify(list) + "\n```";
const TICKETS = tickets([
  { title: "Keep boil times in a file", body: "A file of times.", blockedBy: [] },
  { title: "Show the last boil", body: "On the screen.", blockedBy: [1] },
  { title: "Warn when a boil is slow", body: "After two minutes.", blockedBy: [2] },
]);

/** Workshop started, with the board read and the Grilling page open on the chat beside it. */
async function grilling({ store = madeUpStore(), events = [], ...rest } = {}) {
  const started = await startWorkshop({ viewport: WIDE, store, ...rest });
  await started.frame.locator(".card").first().waitFor({ timeout: 10_000 });
  await started.host.showChat({ sessionId: CHAT, events });
  await openGrilling(started.frame);
  return started;
}

async function openGrilling(frame) {
  await frame.getByRole("button", { name: /^Grilling/ }).click();
  await frame.getByRole("button", { name: "Write spec" }).waitFor();
}

/** Closed and opened again, as a reload does, back on the Grilling page. */
async function reopenWorkshop(host, frame) {
  await reload(host, CHAT);
  await openGrilling(frame);
}

/** Waits until Workshop's note for the chat holds `words`. */
async function kept(host, words) {
  const { poll } = await kit();
  await poll(() => (note(host, NOTE) ?? "").includes(words)).toBe(true);
}

const issuesOf = (store) => store.issues["ada-example/kettle"];
const posts = (host) => host.record.posts.map((post) => post.text);

test("a published spec shows it, survives a reload as published, and OK'ing it again updates it, making nothing new", options, async () => {
  const { host, frame, store } = await grilling();
  const { poll } = await kit();
  try {
    await frame.getByRole("button", { name: "Write spec" }).click();
    await host.sendChatEvent({ kind: "agent_message", text: SPEC });
    const draft = frame.getByRole("dialog", { name: "Spec draft" });
    await draft.getByRole("button", { name: "OK, publish the spec" }).click();
    await draft.getByText("Published as #7 in ada-example/kettle.").waitFor();
    await kept(host, '"number": 7');

    await reopenWorkshop(host, frame);
    // The spec is remembered, and its draft opens as published, with the text published, and nothing to OK.
    await frame.getByText("Spec: ada-example/kettle#7 Boil times").waitFor();
    await frame.getByRole("button", { name: "The spec draft" }).click();
    await draft.getByText("Published as #7 in ada-example/kettle.").waitFor();
    assert.equal(await draft.getByRole("textbox", { name: "Title" }).inputValue(), "Boil times");
    assert.equal(await draft.getByRole("button", { name: "Published" }).isDisabled(), true);

    // Edited, OK updates #7.
    await draft.getByRole("textbox", { name: "Text" }).fill("The kettle keeps its boil times in a small file.");
    await draft.getByRole("button", { name: "OK, update #7" }).click();
    await frame.getByText("Updated the spec, #7, in ada-example/kettle.").waitFor();
    assert.deepEqual(githubCalls(store, "issue_write").map((call) => [call.arguments.method, call.arguments.issue_number ?? null]), [["create", null], ["update", 7]]);
    assert.equal(issuesOf(store).at(-1).body, "The kettle keeps its boil times in a small file.");
    assert.equal(issuesOf(store).length, 7);

    // The AI's new draft asks first; it updates #7.
    await frame.getByRole("button", { name: "Write spec" }).click();
    await host.sendChatEvent({ kind: "agent_message", text: SPEC_AGAIN });
    const ask = frame.getByRole("dialog", { name: "New spec draft" });
    await ask.getByText("Does the new draft update #7, or is it a new spec?").waitFor();
    await ask.getByRole("button", { name: "It updates #7" }).click();
    assert.equal(await draft.getByRole("textbox", { name: "Title" }).inputValue(), "Boil times, kept");
    await draft.getByRole("button", { name: "OK, update #7" }).click();
    await draft.getByRole("button", { name: "Published" }).waitFor();
    assert.equal(issuesOf(store).length, 7);
    assert.equal(issuesOf(store).at(-1).title, "Boil times, kept");

    // After the reload, Cut tickets still names the spec, and its tickets are its sub-issues.
    await draft.getByRole("button", { name: "Cut tickets" }).click();
    await poll(() => posts(host).at(-1)).toMatch(/the spec, #7,/);
    await host.sendChatEvent({ kind: "agent_message", text: TICKETS });
    await frame.getByRole("dialog", { name: "Tickets draft" }).getByRole("button", { name: "OK, publish and queue" }).click();
    await frame.getByText("Published #8, #9, #10 and queued them in that order.").waitFor();
    assert.deepEqual(issuesOf(store).slice(7).map((each) => each.parent), [7, 7, 7]);
  } finally {
    await finish(host);
  }
});

test("published tickets survive a reload: reopened, they show as published and queued, and OK'ing edits updates them, making only the one added", options, async () => {
  const { host, frame, store } = await grilling();
  const { poll } = await kit();
  try {
    await frame.getByRole("button", { name: "Cut tickets" }).click();
    await host.sendChatEvent({ kind: "agent_message", text: TICKETS });
    const draft = frame.getByRole("dialog", { name: "Tickets draft" });
    await draft.getByRole("button", { name: "OK, publish and queue" }).click();
    await draft.getByText("Published as #7, #8, #9, and queued in that order.").waitFor();
    await kept(host, '"queued": [\n        7,\n        8,\n        9\n      ]');

    await reopenWorkshop(host, frame);
    await frame.getByRole("button", { name: "The tickets draft" }).click();
    await draft.getByText("Published as #7, #8, #9, and queued in that order.").waitFor();
    assert.deepEqual(await draft.locator(".published-list a").allInnerTexts(), ["#7", "#8", "#9"]);
    assert.equal(await draft.getByRole("button", { name: "Published" }).isDisabled(), true);

    // One edited, one added: OK updates the one, makes the other, and queues only it.
    await draft.getByRole("textbox", { name: "Ticket 2's title" }).fill("Show the last boil time");
    await draft.getByRole("button", { name: "Add a ticket" }).click();
    await draft.getByRole("textbox", { name: "Ticket 4's title" }).fill("Log each boil");
    await draft.locator('[data-ticket-blocked="t4"]').fill("1");
    await draft.getByRole("button", { name: "OK, publish and queue" }).click();
    await frame.getByText("Published #10 and queued them in that order.").waitFor();
    assert.deepEqual(githubCalls(store, "issue_write").map((call) => [call.arguments.method, call.arguments.issue_number ?? call.arguments.title]), [
      ["create", "Keep boil times in a file"],
      ["create", "Show the last boil"],
      ["create", "Warn when a boil is slow"],
      ["create", "Log each boil"],
      ["update", 8],
    ]);
    assert.equal(issuesOf(store).find((each) => each.number === 8).title, "Show the last boil time");
    assert.deepEqual(issuesOf(store).find((each) => each.number === 10).blockedBy, [7]);
    assert.deepEqual(projectCalls(store, "changeQueue").map((call) => call.change.issues), [[7, 8, 9], [10]]);

    // New tickets from the AI ask first; they update those, in order, and nothing is made again.
    await draft.getByRole("button", { name: "Close" }).click();
    await frame.getByRole("button", { name: "Cut tickets" }).click();
    await host.sendChatEvent({ kind: "agent_message", text: tickets([{ title: "Keep boil times in one file", body: "A file of times.", blockedBy: [] }]) });
    const ask = frame.getByRole("dialog", { name: "New tickets draft" });
    await ask.getByText("#7, #8, #9, #10 are published already.").waitFor();
    await ask.getByRole("button", { name: "They update those" }).click();
    assert.equal(await draft.getByRole("textbox", { name: "Ticket 1's title" }).inputValue(), "Keep boil times in one file");
    assert.equal(await draft.locator("[data-ticket-title]").count(), 4);
    await draft.getByRole("button", { name: "OK, update them" }).click();
    await frame.getByText("Updated the tickets on GitHub.").waitFor();
    assert.equal(issuesOf(store).length, 10);
    assert.equal(issuesOf(store).find((each) => each.number === 7).title, "Keep boil times in one file");
    await poll(() => projectCalls(store, "changeQueue").length).toBe(2);
  } finally {
    await finish(host);
  }
});

test("publishing tickets cut off part-way carries on after a reload from where it got, making nothing twice", options, async () => {
  const store = madeUpStore();
  store.createsLeft = 1;
  const { host, frame } = await grilling({ store });
  try {
    await frame.getByRole("button", { name: "Cut tickets" }).click();
    await host.sendChatEvent({ kind: "agent_message", text: TICKETS });
    const draft = frame.getByRole("dialog", { name: "Tickets draft" });
    await draft.getByRole("button", { name: "OK, publish and queue" }).click();
    await draft.getByText("Published so far: #7; OK again carries on from there").waitFor();
    assert.equal(issuesOf(store).length, 7);
    await kept(host, '"number": 7');

    await reopenWorkshop(host, frame);
    store.createsLeft = null;
    await frame.getByRole("button", { name: "The tickets draft" }).click();
    await draft.getByText("Published so far: 1 of 3.").waitFor();
    await draft.getByRole("button", { name: "OK, publish and queue" }).click();
    await draft.getByText("Published as #7, #8, #9, and queued in that order.").waitFor();
    assert.deepEqual(issuesOf(store).slice(6).map((each) => [each.number, each.title]), [
      [7, "Keep boil times in a file"],
      [8, "Show the last boil"],
      [9, "Warn when a boil is slow"],
    ]);
    assert.deepEqual(issuesOf(store).slice(6).map((each) => each.blockedBy), [[], [7], [8]]);
    assert.deepEqual(projectCalls(store, "changeQueue").map((call) => call.change.issues), [[7, 8, 9]]);
  } finally {
    await finish(host);
  }
});

test("draft edits and the idea typed before Start grilling are kept across a reload", options, async () => {
  const { host, frame } = await startWorkshop({ viewport: WIDE });
  try {
    await frame.locator(".card").first().waitFor({ timeout: 10_000 });
    await frame.getByRole("button", { name: /^Grilling/ }).click();
    await frame.getByRole("textbox", { name: "What do you want to build?" }).fill("Keep the boil times");
    const { poll } = await kit();
    await poll(() => note(host, "workshop/ideas/kettle") ?? "").toMatch(/Keep the boil times/);
    await reload(host);
    await frame.getByRole("button", { name: /^Grilling/ }).click();
    await poll(() => frame.getByRole("textbox", { name: "What do you want to build?" }).inputValue()).toBe("Keep the boil times");

    await host.showChat({ sessionId: CHAT, events: [] });
    await frame.getByRole("button", { name: "Write spec" }).click();
    await host.sendChatEvent({ kind: "agent_message", text: SPEC });
    const draft = frame.getByRole("dialog", { name: "Spec draft" });
    await draft.getByRole("textbox", { name: "Title" }).fill("Keeping boil times");
    await kept(host, '"title": "Keeping boil times"');

    await reopenWorkshop(host, frame);
    await frame.getByRole("button", { name: "The spec draft" }).click();
    assert.equal(await draft.getByRole("textbox", { name: "Title" }).inputValue(), "Keeping boil times");
  } finally {
    await finish(host);
  }
});

test("without its brain branch granted, Workshop still publishes, and says that drafts won't be kept", options, async () => {
  const store = madeUpStore();
  store.brainGranted = false;
  const { host, frame } = await grilling({ store });
  try {
    await frame.getByText("Workshop hasn't been granted its brain branch, workshop, so drafts won't be kept once Workshop closes. Grant it in Workshop's details.").waitFor();
    await frame.getByRole("button", { name: "Write spec" }).click();
    await host.sendChatEvent({ kind: "agent_message", text: SPEC });
    const draft = frame.getByRole("dialog", { name: "Spec draft" });
    await draft.getByRole("button", { name: "OK, publish the spec" }).click();
    await draft.getByText("Published as #7 in ada-example/kettle.").waitFor();
    await draft.getByText("drafts won't be kept").waitFor();
    assert.equal(note(host, NOTE), null);
    // Still published once: reopened in the same session it shows as published.
    await draft.getByRole("button", { name: "Close" }).click();
    await frame.getByRole("button", { name: "The spec draft" }).click();
    assert.equal(await draft.getByRole("button", { name: "Published" }).isDisabled(), true);
    assert.equal(issuesOf(store).length, 7);
  } finally {
    await finish(host);
  }
});

test("a write the brain declines is said, and Workshop works on", options, async () => {
  const { host, frame, store } = await grilling({ brainScript: { rules: [{ do: "outcome", outcome: "declined", reason: "the brain is read-only today" }] } });
  try {
    await frame.getByRole("button", { name: "Write spec" }).click();
    await host.sendChatEvent({ kind: "agent_message", text: SPEC });
    const draft = frame.getByRole("dialog", { name: "Spec draft" });
    await draft.getByRole("textbox", { name: "Title" }).fill("Keeping boil times");
    await draft.getByText("The brain declined to keep Workshop's note (the brain is read-only today), so drafts won't be kept once Workshop closes.").waitFor();
    await draft.getByRole("button", { name: "OK, publish the spec" }).click();
    await draft.getByText("Published as #7 in ada-example/kettle.").waitFor();
    assert.equal(issuesOf(store).at(-1).title, "Keeping boil times");
  } finally {
    await finish(host);
  }
});

test("the AI's new spec after a publish: Not now leaves it and asks again on reopening; a new spec publishes as a new issue", options, async () => {
  const { host, frame, store } = await grilling();
  try {
    await frame.getByRole("button", { name: "Write spec" }).click();
    await host.sendChatEvent({ kind: "agent_message", text: SPEC });
    const draft = frame.getByRole("dialog", { name: "Spec draft" });
    await draft.getByRole("button", { name: "OK, publish the spec" }).click();
    await draft.getByText("Published as #7 in ada-example/kettle.").waitFor();

    await frame.getByRole("button", { name: "Write spec" }).click();
    await host.sendChatEvent({ kind: "agent_message", text: SPEC_AGAIN });
    const ask = frame.getByRole("dialog", { name: "New spec draft" });
    await ask.getByRole("button", { name: "Not now" }).click();
    await ask.waitFor({ state: "detached" });
    assert.equal(await draft.count(), 0);

    await frame.getByRole("button", { name: "The spec draft" }).click();
    await ask.getByRole("button", { name: "It's a new spec" }).click();
    assert.equal(await draft.getByRole("textbox", { name: "Title" }).inputValue(), "Boil times, kept");
    await draft.getByRole("button", { name: "OK, publish the spec" }).click();
    await draft.getByText("Published as #8 in ada-example/kettle.").waitFor();
    assert.deepEqual(issuesOf(store).slice(6).map((each) => [each.number, each.title]), [[7, "Boil times"], [8, "Boil times, kept"]]);
    await frame.getByText("Spec: ada-example/kettle#8 Boil times, kept").waitFor({ state: "attached" });
  } finally {
    await finish(host);
  }
});
