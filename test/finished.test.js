// The Run finished card's logic (finished.js) and its note (keep.js): which runs it shows, its heading as the run came
// out, what the run did, and what to do now, only what applies and in order; and the note kept of what was dismissed.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const F = require("../finished.js");
const K = require("../keep.js");

/** A finished run, made up, as `read_run` gives it; `overrides` changes any of it. */
function finished(overrides = {}) {
  return {
    runId: "run-1",
    project: "kettle",
    status: "finished",
    stopped: false,
    queuedAt: "2027-01-01T01:00:00.000Z",
    startedAt: "2027-01-01T01:00:00.000Z",
    endedAt: "2027-01-01T01:27:00.000Z",
    merged: [2, 4],
    failed: [],
    heldBack: [],
    pushed: "abc1234",
    pushedUrl: "https://github.com/ada-example/kettle/commit/abc1234",
    end: { outcome: "pushed", reason: null },
    cost: 12.45,
    tickets: [
      { issue: 2, title: "Switch it on", status: "pushed", reason: null, sessionId: "s-2", did: "The kettle now switches on by itself." },
      { issue: 4, title: "Pour into the cup", status: "pushed", reason: null, sessionId: "s-4", did: null },
    ],
    fullCheck: { tests: { passed: 49, failed: 0, skipped: 11 }, output: "" },
    parentsDone: [],
    parentsUnread: null,
    ...overrides,
  };
}

const keys = (steps) => steps.map((step) => step.key);

test("the heading says plainly how the run came out", () => {
  assert.equal(F.heading(finished()), "Run finished: 2 of 2 tickets done, pushed to GitHub");
  assert.equal(F.outcome(finished()), "done");
  const partial = finished({ failed: [3], heldBack: [5] });
  assert.equal(F.heading(partial), "Run finished: 2 of 4 tickets done, 1 failed, 1 held back, pushed to GitHub");
  assert.equal(F.outcome(partial), "partial");
  const nothing = finished({ merged: [], failed: [3], pushed: null, pushedUrl: null, end: { outcome: "nothing_merged", reason: null } });
  assert.equal(F.heading(nothing), "Run finished: nothing merged, 1 failed");
  assert.equal(F.outcome(nothing), "nothing");
  const pushFailed = finished({ pushed: null, pushedUrl: null, end: { outcome: "push_failed", reason: "the remote refused it" } });
  assert.equal(F.heading(pushFailed), "Run finished, but the push failed: 2 of 2 tickets done, not on GitHub yet");
  assert.equal(F.outcome(pushFailed), "push-failed");
  assert.equal(F.heading(finished({ stopped: true, merged: [2] })), "Run stopped: 1 of 1 ticket done, pushed to GitHub");
  assert.equal(F.heading(finished({ status: "running", end: null, endedAt: null })), "Trying the push again");
});

test("what it did: a line per ticket merged, its did or else its title; time and tests", () => {
  const lines = F.didLines(finished({ tickets: [...finished().tickets, { issue: 3, title: "Wait", status: "failed", reason: "no", sessionId: "s-3", did: null }] }));
  assert.deepEqual(lines.map(({ issue, text, sessionId }) => ({ issue, text, sessionId })), [
    { issue: 2, text: "The kettle now switches on by itself.", sessionId: "s-2" },
    { issue: 4, text: "Pour into the cup", sessionId: "s-4" },
  ]);
  assert.equal(F.took(finished()), "27 minutes");
  assert.equal(F.took(finished({ endedAt: "2027-01-01T02:05:00.000Z" })), "1 hour 5 minutes");
  assert.equal(F.took(finished({ endedAt: "2027-01-01T01:00:20.000Z" })), "under a minute");
  assert.deepEqual(F.testsOf(finished()), { passed: 49, failed: 0, skipped: 11 });
  assert.equal(F.testsOf(finished({ fullCheck: null })), null);
});

test("what to do now: only what applies, in order", () => {
  const all = finished({
    pushed: null,
    pushedUrl: null,
    end: { outcome: "push_failed", reason: "the remote refused it" },
    failed: [3],
    heldBack: [5],
    tickets: [
      ...finished().tickets,
      { issue: 5, title: "Whistle", status: "held_back", reason: "It broke the full check", sessionId: "s-5" },
      { issue: 3, title: "Wait", status: "failed", reason: "Over its budget", sessionId: "s-3" },
    ],
    parentsDone: [{ issue: 10, title: "Boil times" }],
  });
  const steps = F.steps(all, { app: { name: "kettle-app", title: "Kettle", updateWaiting: true } });
  // The app's update waits for the push to go through.
  assert.deepEqual(keys(steps), ["push", "issue-5", "issue-3", "tests", "close-10"]);
  assert.equal(steps[0].action, "retry");
  assert.match(steps[0].text, /The push failed: the remote refused it\./);
  assert.equal(steps[1].text, "was held back: It broke the full check");
  assert.equal(steps[2].text, "failed: Over its budget");
  assert.equal(steps[3].text, "Check the skipped tests: 49 passed, 11 didn't run");
  assert.equal(steps[4].text, "Close the spec, #10, as all its tickets are done");

  const pushed = F.steps(finished({ parentsDone: [{ issue: 10, title: "Boil times" }] }), { app: { name: "kettle-app", title: "Kettle", updateWaiting: true } });
  assert.deepEqual(keys(pushed), ["tests", "app", "close-10"]);
  assert.deepEqual([pushed[1].text, pushed[1].action, pushed[1].done], ["Update your Kettle app", "update", false]);
  const updated = F.steps(finished(), { app: { name: "kettle-app", title: "Kettle", updateWaiting: false }, done: new Set(["app"]) });
  assert.deepEqual([updated[1].action, updated[1].done], ["open", true]);
  // An app with no update waiting, never updated from here, is nothing to do.
  assert.deepEqual(keys(F.steps(finished(), { app: { name: "kettle-app", title: "Kettle", updateWaiting: false } })), ["tests"]);

  assert.deepEqual(F.steps(finished({ fullCheck: { tests: { passed: 60, failed: 0, skipped: 0 } } })), [], "nothing needs the user");
});

test("done steps are ticked off in place; a push that went through when tried again is ticked", () => {
  const run = finished({ parentsDone: [{ issue: 10, title: "Boil times" }] });
  const steps = F.steps(run, { done: new Set(["tests", "close-10"]) });
  assert.deepEqual(steps.map((step) => [step.key, step.done]), [["tests", true], ["close-10", true]]);
  const retried = F.steps(run, { retried: true });
  assert.deepEqual([retried[0].key, retried[0].done, retried[0].action], ["push", true, null]);
  // Kept, after a reload or on another device.
  assert.deepEqual(F.steps(run, { done: new Set(["push"]) })[0].key, "push");
  const going = F.steps(finished({ status: "running", end: null, endedAt: null }), { retried: true });
  assert.deepEqual(going.map((step) => [step.key, step.going]), [["push", true]]);
});

test("a run from before the new facts reads as far as it can", () => {
  const old = finished({ tickets: finished().tickets.map(({ did, ...rest }) => rest), fullCheck: { output: "" } });
  delete old.pushedUrl;
  delete old.parentsDone;
  delete old.parentsUnread;
  assert.deepEqual(F.didLines(old).map((line) => line.text), ["Switch it on", "Pour into the cup"]);
  assert.equal(F.testsOf(old), null);
  assert.deepEqual(F.steps(old, { app: null }), []);
  assert.equal(F.heading(old), "Run finished: 2 of 2 tickets done, pushed to GitHub");
});

test("the card shows the runs finished since it was dismissed, the newest first, and a push being tried again", () => {
  const a = finished({ runId: "a", endedAt: "2027-01-01T01:00:00.000Z" });
  const b = finished({ runId: "b", endedAt: "2027-01-01T03:00:00.000Z" });
  const c = finished({ runId: "c", endedAt: "2027-01-01T02:00:00.000Z" });
  const live = { runId: "d", status: "running", end: null, endedAt: null };
  const all = F.toShow([live, b, c, a]);
  assert.equal(all.newest.runId, "b");
  assert.deepEqual(all.rest.map((run) => run.runId), ["c", "a"]);
  const since = F.toShow([live, b, c, a], "2027-01-01T02:00:00.000Z");
  assert.deepEqual([since.newest.runId, since.rest.length], ["b", 0]);
  assert.equal(F.toShow([a], "2027-01-01T01:00:00.000Z").newest, null);
  const trying = F.toShow([{ ...a, status: "running", end: null, endedAt: null }, b], "2027-01-01T05:00:00.000Z", new Set(["a"]));
  assert.equal(trying.newest.runId, "a");
  assert.equal(F.latestEnd([a, b, c, live]), "2027-01-01T03:00:00.000Z");
});

test("See which: the skipped tests named in the check's output, without the summaries' counts", () => {
  const output = ["✔ boils (2ms)", "﹣ whistles # SKIP needs a kettle", "↓ pours later", "ℹ skipped 2", "# todo 0", "Tests  49 passed | 2 skipped (51)"].join("\n");
  assert.deepEqual(F.skippedLines(output), ["﹣ whistles # SKIP needs a kettle", "↓ pours later"]);
  assert.deepEqual(F.skippedLines(undefined), []);
});

test("the runs note keeps what was dismissed and the steps done, merged with another device's", () => {
  assert.equal(K.runsPath("Kettle Two"), "workshop/runs/kettle-two");
  const first = K.runsNote({ dismissed: "2027-01-01T01:00:00.000Z", done: { "run-1": ["tests"] } }, null, "kettle");
  assert.match(first, /^---\ntitle: "Finished runs of kettle"\n---\n# Finished runs of kettle\n/);
  assert.deepEqual(K.readRunsNote(first), { dismissed: "2027-01-01T01:00:00.000Z", done: { "run-1": ["tests"] } });
  const merged = K.mergeRuns(K.readRunsNote(first), { dismissed: "2027-01-01T00:30:00.000Z", done: { "run-1": ["close-10"], "run-2": ["app"] } });
  assert.deepEqual(merged, { dismissed: "2027-01-01T01:00:00.000Z", done: { "run-1": ["tests", "close-10"], "run-2": ["app"] } });
  // The rest of the note, and parts of the block Workshop doesn't know, are kept.
  const edited = first.replace("# Finished runs of kettle", "# Finished runs of kettle\n\nMy own line.").replace('"done"', '"mine": 1,\n  "done"');
  const again = K.runsNote(merged, edited, "kettle");
  assert.match(again, /My own line\./);
  assert.match(again, /"mine": 1/);
  assert.deepEqual(K.readRunsNote(again), merged);
  assert.deepEqual(K.readRunsNote("no block here"), { dismissed: null, done: {} });
  assert.deepEqual(K.readRunsNote("```workshop-runs\nnot json\n```"), { dismissed: null, done: {} });
});
