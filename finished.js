// The Run finished card, with no page and no host: which finished runs it shows, its heading, what the run did, and
// what to do now, in order. A classic script: the page loads it as `window.WorkshopFinished`, and the tests `require` it.
//
// A run's facts are the engine's (session interface 0.53.0, E24.24): each merged ticket's `did`, the run's `pushedUrl`,
// `parentsDone` and `parentsUnread`, and its full check's `tests`. A run from before them has none, and reads as far as
// it can: a ticket's title for its `did`, no commit link, no spec to close.
(function (root, make) {
  if (typeof module === "object" && module.exports) module.exports = make();
  else root.WorkshopFinished = make();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const list = (value) => (Array.isArray(value) ? value : []);
  const count = (value) => list(value).length;
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  /** Whether a run has finished: ended, with how. */
  const hasEnded = (run) => run?.status === "finished" && !!run.end && typeof run.endedAt === "string";

  /** The later of two ISO 8601 times, either `null`. */
  function later(a, b) {
    if (typeof a !== "string") return typeof b === "string" ? b : null;
    if (typeof b !== "string") return a;
    return Date.parse(b) > Date.parse(a) ? b : a;
  }

  /**
   * The runs the card shows: those finished since the user last dismissed it (`dismissed`, the latest end dismissed, or
   * `null` for never), and a run whose push is being tried again (`retrying`, run IDs) while it goes. The newest first,
   * in full; the rest one line each.
   */
  function toShow(runs, dismissed = null, retrying = new Set()) {
    const since = typeof dismissed === "string" ? Date.parse(dismissed) : -Infinity;
    const trying = list(runs).filter((run) => retrying.has(run?.runId) && (run.status === "running" || run.status === "waiting"));
    const ended = list(runs)
      .filter((run) => hasEnded(run) && Date.parse(run.endedAt) > since)
      .sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt));
    const shown = [...trying, ...ended];
    return { newest: shown[0] ?? null, rest: shown.slice(1) };
  }

  /** The latest end among runs, to dismiss them: `null` when none has ended. */
  const latestEnd = (runs) => list(runs).reduce((at, run) => (hasEnded(run) ? later(at, run.endedAt) : at), null);

  /**
   * How a run came out, for the card's look and heading: `retrying` (its push tried again, going), `push-failed`,
   * `nothing` (nothing merged), `partial` (pushed, with tickets failed or held back) or `done`.
   */
  function outcome(run) {
    if (!hasEnded(run)) return "retrying";
    if (run.end.outcome === "push_failed") return "push-failed";
    if (run.end.outcome === "nothing_merged" || count(run.merged) === 0) return "nothing";
    return count(run.failed) + count(run.heldBack) > 0 ? "partial" : "done";
  }

  /** The card's heading: plainly different when tickets failed or were held back, nothing merged, or the push failed. */
  function heading(run) {
    const merged = count(run.merged);
    const total = merged + count(run.failed) + count(run.heldBack);
    const others = [count(run.failed) ? `${count(run.failed)} failed` : "", count(run.heldBack) ? `${count(run.heldBack)} held back` : ""].filter(Boolean).join(", ");
    const verb = run.stopped ? "Run stopped" : "Run finished";
    const done = `${merged} of ${plural(total, "ticket")} done`;
    switch (outcome(run)) {
      case "retrying":
        return "Trying the push again";
      case "push-failed":
        return `${verb}, but the push failed: ${done}, not on GitHub yet`;
      case "nothing":
        return `${verb}: nothing merged${others ? `, ${others}` : ""}`;
      case "partial":
        return `${verb}: ${done}, ${others}, pushed to GitHub`;
      default:
        return `${verb}: ${done}, pushed to GitHub`;
    }
  }

  /** How long a run took, start to end, in words: "27 minutes", "1 hour 5 minutes"; `""` when not known. */
  function took(run) {
    const ms = Date.parse(run?.endedAt) - Date.parse(run?.startedAt ?? run?.queuedAt);
    if (!Number.isFinite(ms) || ms < 0) return "";
    const minutes = Math.round(ms / 60_000);
    if (minutes < 1) return "under a minute";
    if (minutes < 60) return plural(minutes, "minute");
    const hours = Math.floor(minutes / 60);
    return `${plural(hours, "hour")}${minutes % 60 ? ` ${plural(minutes % 60, "minute")}` : ""}`;
  }

  /** What the run did: a line for each ticket merged, in order, its `did` or else its title. */
  function didLines(run) {
    return list(run?.tickets)
      .filter((ticket) => ticket?.status === "merged" || ticket?.status === "pushed")
      .map((ticket) => ({ issue: ticket.issue, text: text(ticket.did) || text(ticket.title) || `#${ticket.issue}`, sessionId: ticket.sessionId ?? null, ticket }));
  }

  const whole = (value) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null);

  /** The run's tests, from its full check: `{ passed, failed, skipped }`, or `null` when it didn't say. */
  function testsOf(run) {
    const tests = run?.fullCheck?.tests;
    const [passed, failed, skipped] = [whole(tests?.passed), whole(tests?.failed), whole(tests?.skipped)];
    return passed === null || skipped === null ? null : { passed, failed: failed ?? 0, skipped };
  }

  /**
   * The lines of a check's output that name a test skipped or to do, as far as its output tells (`node --test`'s
   * `# SKIP`, Vitest's `↓`, and the like), leaving out the summaries' counts; at most 40.
   */
  function skippedLines(output) {
    return text(output)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /\b(skip|skipped|todo)\b|^[↓﹣]/i.test(line))
      .filter((line) => !/^\W*(skip|skipped|todo)\s+\d+\s*$/i.test(line) && !/\bpassed\b/i.test(line))
      .slice(0, 40);
  }

  /**
   * What to do now, only what applies, in order: the push that failed, with Try again; each ticket that failed or was
   * held back, and why; the tests skipped; the project's app to update, then open; each spec whose tickets are all done,
   * to close. Each `{ key, text, action, done, ... }`; `action` the button: `retry`, `issue`, `which`, `update`, `open`
   * or `close`, or `null`. `done` steps are ticked off in place. Empty: nothing needs the user.
   *
   * `app` is the project's app (`Project.app`), or `null`; `done` the keys of steps the user has done (`app`: pressed
   * Update; `push`: pressed Try again); `retried` whether the user tried this run's push again here, so a push that
   * went through then is ticked, not gone.
   */
  function steps(run, { app = null, done = new Set(), retried = false } = {}) {
    const all = [];
    const how = outcome(run);
    if (how === "retrying") all.push({ key: "push", text: "Trying the push again…", action: null, done: false, going: true });
    else if (how === "push-failed") {
      const why = text(run.end.reason).replace(/[.!]+$/, "");
      all.push({ key: "push", text: `The push failed${why ? `: ${why}` : ""}. What merged is kept here, not on GitHub yet.`, action: "retry", done: false });
    } else if ((retried || done.has("push")) && run.end.outcome === "pushed") all.push({ key: "push", text: "The push failed, and went through when tried again.", action: null, done: true });

    for (const ticket of list(run?.tickets)) {
      if (ticket?.status !== "failed" && ticket?.status !== "held_back") continue;
      const key = `issue-${ticket.issue}`;
      const why = text(ticket.reason);
      const what = ticket.status === "failed" ? "failed" : "was held back";
      all.push({ key, issue: ticket.issue, title: text(ticket.title), text: `${what}${why ? `: ${why}` : ""}`, action: "issue", done: done.has(key) });
    }

    const tests = hasEnded(run) ? testsOf(run) : null;
    if (tests && tests.skipped > 0) {
      all.push({ key: "tests", text: `Check the skipped tests: ${tests.passed} passed, ${tests.skipped} didn't run`, action: "which", done: done.has("tests") });
    }

    // Only an update waiting is a step; once the user pressed Update and it no longer waits, it is ticked, with Open.
    if (app && typeof app.name === "string" && hasEnded(run) && run.end.outcome === "pushed" && (app.updateWaiting === true || done.has("app"))) {
      const title = text(app.title) || app.name;
      const updated = app.updateWaiting !== true;
      all.push({ key: "app", text: `Update your ${title} app`, action: updated ? "open" : "update", done: updated, app: app.name });
    }

    for (const parent of list(run?.parentsDone)) {
      if (!whole(parent?.issue)) continue;
      const key = `close-${parent.issue}`;
      all.push({ key, issue: parent.issue, title: text(parent.title), text: `Close the spec, #${parent.issue}, as all its tickets are done`, action: "close", done: done.has(key) });
    }
    return all;
  }

  /** A key that changes whenever the run read whole would: read it again when its summary's differs. */
  const readKey = (run) => [run?.runId, run?.status, run?.endedAt ?? "", run?.end?.outcome ?? "", run?.pushed ?? "", count(run?.merged), count(run?.failed), count(run?.heldBack)].join("|");

  return { hasEnded, later, toShow, latestEnd, outcome, heading, took, didLines, testsOf, skippedLines, steps, readKey };
});
