// The Issues page on a phone, in the apps test kit's fake host over made-up issues (see fake-workshop.js): one column
// at a time, swiped, opening on the Queue, and a long press that moves a ticket with a picker of columns.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { skip, kit } = require("./kit.js");
const { startWorkshop, githubCalls } = require("./fake-workshop.js");

const PHONE = { width: 390, height: 600 };
const options = { skip, timeout: 90_000 };

/** The columns wholly in view, by key. */
function inView(frame) {
  return frame.locator(".columns").evaluate((columns) => {
    const box = columns.getBoundingClientRect();
    return [...columns.querySelectorAll(".column")]
      .filter((column) => {
        const each = column.getBoundingClientRect();
        return each.left >= box.left - 1 && each.right <= box.right + 1;
      })
      .map((column) => column.dataset.column);
  });
}

async function finish(host) {
  const teardown = await host.teardown();
  assert.deepEqual(host.record.uncaught, []);
  assert.deepEqual(host.record.refused, []);
  assert.equal(teardown.answered, true, "it answered ui/resource-teardown");
}

test("on a phone, one column at a time, opening on the Queue, swiped to the next", options, async () => {
  const { host, frame } = await startWorkshop({ viewport: PHONE });
  const { poll } = await kit();
  try {
    await frame.locator(".card").first().waitFor({ state: "attached", timeout: 10_000 });
    // Polled: the stylesheet may come after the first drawing.
    await poll(() => inView(frame), { timeout: 5000 }).toEqual(["queue"]);
    assert.equal(await frame.locator('.tabs [aria-current="true"]').innerText().then((text) => text.split(" ")[0]), "Queue");

    // A swipe is a scroll of the columns, snapped to the next column.
    await frame.locator(".columns").evaluate((columns) => columns.scrollBy({ left: columns.clientWidth * 0.6 }));
    await poll(() => inView(frame), { timeout: 3000 }).toEqual(["needs-triage"]);
    await poll(() => frame.locator('.tabs [aria-current="true"]').getAttribute("data-tab")).toBe("1");

    // The tabs bring a column into view too.
    await frame.getByRole("button", { name: /^Needs info/ }).click();
    await poll(() => inView(frame), { timeout: 3000 }).toEqual(["needs-info"]);
    assert.equal(await frame.locator('.card[draggable="true"]').count(), 0, "no dragging on a phone");
  } finally {
    await finish(host);
  }
});

test("on a phone, a long press on a ticket moves it with a picker of columns", options, async () => {
  const { host, frame, store } = await startWorkshop({ viewport: PHONE });
  const { poll } = await kit();
  try {
    await frame.locator(".card").first().waitFor({ state: "attached", timeout: 10_000 });
    await poll(() => inView(frame), { timeout: 5000 }).toEqual(["queue"]);
    await frame.getByRole("button", { name: /^Needs triage/ }).click();
    await poll(() => inView(frame), { timeout: 3000 }).toEqual(["needs-triage"]);
    const card = frame.locator('.card[data-number="1"]');
    await card.hover();
    await host.page.mouse.down();
    await new Promise((resolve) => setTimeout(resolve, 800));
    await host.page.mouse.up();

    const picker = frame.getByRole("dialog", { name: "Move #1" });
    await picker.waitFor();
    assert.equal(await frame.getByRole("dialog", { name: "Issue #1" }).count(), 0, "the long press opened nothing else");
    assert.deepEqual(await picker.getByRole("button").allTextContents(), ["Needs triage", "Ready for agent", "Ready for human", "Needs info", "Cancel"]);
    assert.equal(await picker.getByRole("button", { name: "Needs triage" }).isDisabled(), true, "its own column");

    await picker.getByRole("button", { name: "Ready for human" }).click();
    await poll(() => store.issues["ada-example/kettle"].find((each) => each.number === 1).labels).toEqual(["ready-for-human"]);
    assert.deepEqual(githubCalls(store, "issue_write").at(-1).arguments.labels, ["ready-for-human"]);
    assert.equal(await picker.count(), 0);
    await frame.getByRole("button", { name: "Undo" }).waitFor();
    // Still on the column it was moved from.
    assert.deepEqual(await inView(frame), ["needs-triage"]);

    // A short tap still opens the card.
    await frame.getByRole("button", { name: "#6 Warm the pot" }).click();
    await frame.getByRole("dialog", { name: "Issue #6" }).waitFor();
  } finally {
    await finish(host);
  }
});
