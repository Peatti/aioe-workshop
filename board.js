// Workshop's board logic, with no page and no host: the Issues page's columns, which column an issue is in, the labels a
// move gives it, the milestones' colours and filter, the Queue's order, schedule and runs as words, and reading what
// GitHub's MCP server answers (connectors/mcpproxy's "What Workshop needs"). A classic script: the page loads it as `window.WorkshopBoard`, and the tests `require` it.
(function (root, make) {
  if (typeof module === "object" && module.exports) module.exports = make();
  else root.WorkshopBoard = make();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** The five triage labels (ADR-0025). */
  const TRIAGE_LABELS = ["needs-triage", "needs-info", "ready-for-agent", "ready-for-human", "wontfix"];

  /** The Issues page's columns, in order: the Queue pinned first, then one per triage label shown (`wontfix` hidden). */
  const COLUMNS = [
    { key: "queue", title: "Queue", label: null },
    { key: "needs-triage", title: "Needs triage", label: "needs-triage" },
    { key: "ready-for-agent", title: "Ready for agent", label: "ready-for-agent" },
    { key: "ready-for-human", title: "Ready for human", label: "ready-for-human" },
    { key: "needs-info", title: "Needs info", label: "needs-info" },
  ];

  /** The columns a ticket can be moved to by its label. The Queue is the engine's, not a label's. */
  const LABEL_COLUMNS = COLUMNS.filter((column) => column.label !== null);

  /** Milestone colours, in order; a project with more milestones goes round again. */
  const MILESTONE_COLOURS = ["#2f6fd6", "#c2410c", "#15803d", "#9333ea", "#b45309", "#0e7490", "#be185d", "#4d7c0f"];

  /** The filter's value for issues with no milestone, and for every issue. */
  const NO_MILESTONE = "\u0000none";
  const ALL_MILESTONES = "";

  const labelNames = (labels) =>
    (Array.isArray(labels) ? labels : []).flatMap((label) => {
      if (typeof label === "string") return [label];
      const name = label && typeof label === "object" ? label.name : undefined;
      return typeof name === "string" ? [name] : [];
    });

  /**
   * The column an issue is in, by its triage label: `null` for one marked `wontfix`, hidden. One with no triage label
   * has not been triaged, so it is in Needs triage. With more than one, the first column's wins.
   */
  function columnOf(issue) {
    const labels = labelNames(issue.labels);
    if (labels.includes("wontfix")) return null;
    const column = LABEL_COLUMNS.find((each) => labels.includes(each.label));
    return column ? column.key : "needs-triage";
  }

  /** The issue's labels once moved to `columnKey`: every other triage label taken off, that column's put on. */
  function relabel(labels, columnKey) {
    const column = LABEL_COLUMNS.find((each) => each.key === columnKey);
    if (!column) throw new Error(`A ticket can't be moved to ${columnKey} by its label.`);
    const kept = labelNames(labels).filter((label) => !TRIAGE_LABELS.includes(label));
    return [...kept, column.label];
  }

  /**
   * The issues in each column, in the board's order, filtered by milestone: `{ [columnKey]: issue[] }`. The Queue holds
   * the queue's tickets (`{ issue, budget, model, effort, unseen, ... }` each, the engine's `queuedTicket`) in its order,
   * whatever the filter, so its places are the engine's: each as its issue with `ticket` added, or, for one the board
   * doesn't hold (closed, or not read), a stand-in with `missing` set. A queued issue is in the Queue only.
   */
  function arrange(issues, milestone = ALL_MILESTONES, tickets = []) {
    const columns = Object.fromEntries(COLUMNS.map((column) => [column.key, []]));
    const queued = new Set(tickets.map((ticket) => ticket.issue));
    for (const issue of issues) {
      if (queued.has(issue.number)) continue;
      const key = columnOf(issue);
      if (key === null || !inMilestone(issue, milestone)) continue;
      columns[key].push(issue);
    }
    for (const key of Object.keys(columns)) columns[key].sort((a, b) => a.number - b.number);
    const byNumber = new Map(issues.map((issue) => [issue.number, issue]));
    columns.queue = tickets.map((ticket) => {
      const issue = byNumber.get(ticket.issue);
      return issue ? { ...issue, ticket } : { number: ticket.issue, title: `#${ticket.issue}`, body: "", open: true, labels: [], milestone: null, blockedBy: [], missing: true, ticket };
    });
    return columns;
  }

  function inMilestone(issue, milestone) {
    if (milestone === ALL_MILESTONES) return true;
    if (milestone === NO_MILESTONE) return !issue.milestone;
    return issue.milestone === milestone;
  }

  /** Each milestone's colour, by its title, in the order of the milestones given (by number). */
  function milestoneColours(milestones) {
    const sorted = [...milestones].sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
    return Object.fromEntries(sorted.map((milestone, at) => [milestone.title, MILESTONE_COLOURS[at % MILESTONE_COLOURS.length]]));
  }

  // ---- The Queue.

  /** The label a run picks tickets by (session interface `READY_LABEL`). */
  const READY_LABEL = "ready-for-agent";

  /** The labels a ticket gets when queued: `ready-for-agent` in place of any other triage label, or as they are. */
  function queueLabels(labels) {
    const names = labelNames(labels);
    return names.includes(READY_LABEL) ? names : relabel(names, READY_LABEL);
  }

  /**
   * Where a queued ticket goes when dropped at `before` (the place, from 0, of the ticket it lands before; the queue's
   * length for the end), as the engine's `move` counts it: without the ticket. `null` when it stays where it is.
   */
  function moveTo(order, issue, before) {
    const from = order.indexOf(issue);
    if (from === -1) return null;
    const to = before > from ? before - 1 : before;
    return to === from ? null : Math.max(0, Math.min(to, order.length - 1));
  }

  /** The latest change an agent made that added the issue, not undone, from the queue's changes (newest first). */
  function agentAdd(changes, issue) {
    return (
      changes.find(
        (change) => change.by === "agent" && !change.undone && change.edit?.action === "add" && Array.isArray(change.edit.issues) && change.edit.issues.includes(issue),
      ) ?? null
    );
  }

  /** A ticket's budget, model and effort, in words: `$15`, `$4.50 · opus · high`. */
  function ticketTerms(ticket) {
    return [money(ticket.budget), ticket.model, ticket.effort].filter((each) => typeof each === "string" && each !== "").join(" · ");
  }

  /** US dollars, as `$15` or `$4.50`; empty for none. */
  function money(dollars) {
    if (typeof dollars !== "number" || !Number.isFinite(dollars)) return "";
    return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
  }

  // ---- The schedule: a scheduled task that is a run of the project (library spec 0.8's L16), set from the clock.

  /** How often the clock's schedule runs: every day, or Monday to Friday. */
  const SCHEDULE_DAYS = [
    { key: "daily", title: "Every day", field: "*" },
    { key: "weekdays", title: "Weekdays", field: "1-5" },
  ];

  /** The library path of a project's run task, when Workshop makes one. */
  const schedulePath = (project) => `schedules/${project.replace(/[^A-Za-z0-9._-]/g, "-")}-afk-run.yaml`;

  /** The cron for a time of day (`HH:MM`) and a `SCHEDULE_DAYS` key. */
  function scheduleCron(time, days) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(time));
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error(`${time} is not a time of day.`);
    const field = SCHEDULE_DAYS.find((each) => each.key === days)?.field;
    if (!field) throw new Error(`${days} is not a choice of days.`);
    return `${Number(match[2])} ${Number(match[1])} * * ${field}`;
  }

  /** The clock's time and days for a cron it can set, or `null` for any other cron. */
  function readCron(cron) {
    const match = /^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/.exec(String(cron ?? "").trim());
    if (!match) return null;
    const days = SCHEDULE_DAYS.find((each) => each.field === match[3] || (each.key === "weekdays" && match[3] === "MON-FRI"));
    if (!days || Number(match[2]) > 23 || Number(match[1]) > 59) return null;
    return { time: `${match[2].padStart(2, "0")}:${match[1].padStart(2, "0")}`, days: days.key };
  }

  /**
   * A run task's settings as the clock sets them: the project's run, at a time on the days, on or paused. Given the
   * task's settings now, only its time and whether it is on change.
   */
  function runTaskSettings(project, time, days, on, now = null) {
    const fresh = { name: `${project} AFK run`, persona: null, prompt: null, run: project, app: null, maxToolCalls: null, maxMinutes: null };
    return { ...fresh, ...(now ?? {}), persona: null, prompt: null, run: project, cron: scheduleCron(time, days), once: null, on: on === true };
  }

  /** The project's run task, among `aioe/projects.schedule`'s, or the one at Workshop's path for it if unreadable; or `null`. */
  function runTaskOf(tasks, project) {
    const all = Array.isArray(tasks) ? tasks : [];
    return all.find((task) => task?.settings?.run === project) ?? all.find((task) => task?.settings === null && task.path === schedulePath(project)) ?? null;
  }

  /** A run task in words, for beside the clock: "Weekdays at 02:00", "Paused", "Not scheduled". */
  function scheduleText(task) {
    if (!task) return "Not scheduled";
    if (!task.settings) return "Its schedule can't be read";
    const read = readCron(task.settings.cron);
    const when = read ? `${SCHEDULE_DAYS.find((each) => each.key === read.days).title} at ${read.time}` : task.settings.once ? `Once, at ${task.settings.once.replace("T", " ")}` : `At ${task.settings.cron}`;
    if (!task.settings.on) return `${when}, paused`;
    if (task.confirmed === false) return `${when}, waiting to be confirmed`;
    return when;
  }

  // ---- Runs.

  /** Whether a run is going or waiting: the live one. */
  const isLive = (run) => run?.status === "running" || run?.status === "waiting";

  /** The project's live run among `aioe/projects.runs`' (newest first), or `null`. */
  const liveRun = (runs) => (Array.isArray(runs) ? runs : []).find(isLive) ?? null;

  /** A run's state in words. */
  function runState(run) {
    if (run.status === "waiting") return "Waiting in line";
    if (run.status === "running") {
      if (run.usageLimit) return `Waiting for Claude's usage limit${run.usageLimit.until ? ` until ${run.usageLimit.until}` : ""}`;
      const stopping = run.stopping === "now" ? ", stopping" : run.stopping === "after_ticket" ? ", stopping after this ticket" : "";
      return `${run.current !== null && run.current !== undefined ? `Working on #${run.current}` : "Running"}${stopping}`;
    }
    const end = run.end;
    if (!end) return "Finished";
    const stopped = run.stopped ? "Stopped. " : "";
    if (end.outcome === "pushed") return `${stopped}Pushed`;
    if (end.outcome === "nothing_merged") return `${stopped}Nothing merged${end.reason ? `: ${end.reason}` : ""}`;
    return `${stopped}Push failed${end.reason ? `: ${end.reason}` : ""}`;
  }

  /** How many tickets a run merged, held back and failed, in words. */
  function runCounts(run) {
    const count = (list) => (Array.isArray(list) ? list.length : 0);
    return `${count(run.merged)} merged, ${count(run.heldBack)} held back, ${count(run.failed)} failed`;
  }

  /** A share from 0 to 1 as a whole percentage, `12%`. */
  const percent = (share) => `${Math.round((Number.isFinite(share) ? share : 0) * 100)}%`;

  /** Seconds in words: `45s`, `3m 05s`. */
  function duration(seconds) {
    const whole = Math.max(0, Math.round(Number(seconds) || 0));
    return whole < 60 ? `${whole}s` : `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, "0")}s`;
  }

  /** A run's check time in words: `3m 05s of checks, 12% of the run`. */
  function checkTimeText(checkTime) {
    if (!checkTime) return "";
    return `${duration(checkTime.seconds)} of checks, ${percent(checkTime.share)} of the run`;
  }

  /** A run's tickets by what came of them: `{ merged, heldBack, failed, other }`, each in the order taken. */
  function ticketsByOutcome(tickets) {
    const groups = { merged: [], heldBack: [], failed: [], other: [] };
    for (const ticket of Array.isArray(tickets) ? tickets : []) {
      if (ticket.status === "merged" || ticket.status === "pushed") groups.merged.push(ticket);
      else if (ticket.status === "held_back") groups.heldBack.push(ticket);
      else if (ticket.status === "failed") groups.failed.push(ticket);
      else groups.other.push(ticket);
    }
    return groups;
  }

  /**
   * Where a run is, as far as its summary tells: its ticket, what it has merged, failed and held back, its cost, and
   * whether it is stopping or waiting. Two runs at the same mark have told of no step between them.
   */
  function runMark(run) {
    const count = (list) => (Array.isArray(list) ? list.length : 0);
    return [run.status, run.current ?? null, count(run.merged), count(run.failed), count(run.heldBack), run.cost ?? null, run.stopping ?? null, run.usageLimit ? 1 : 0].join("|");
  }

  /**
   * The live run's last step's line (`{ runId, text, at }`, `at` the run's `runMark` when told), if it is still true
   * of the runs read since: its run still live, and where it was. Else `null`, so a run read again after a reconnect
   * never has a line from before under it.
   */
  function stepStill(step, runs) {
    if (!step) return null;
    const run = runs.find((each) => each?.runId === step.runId);
    return run && isLive(run) && runMark(run) === step.at ? step : null;
  }

  /** A step of a run's progress (`aioe/notifications/run-progress`'s `step`), in words. */
  function stepText(step) {
    const issues = (list) => (Array.isArray(list) ? list.map((n) => `#${n}`).join(", ") : "");
    switch (step?.step) {
      case "waiting_in_line":
        return "Waiting in line for another project's run.";
      case "started":
        return "Started.";
      case "ticket_picked":
        return `Working on #${step.issue}.`;
      case "checking":
        return step.check === "full" ? "Running the full check." : `Checking ${issues(step.issues)}.`;
      case "merged":
        return `Merged ${issues(step.issues)}.`;
      case "failed":
        return `#${step.issue} failed: ${step.reason}`;
      case "stacked":
        return `#${step.issue} waits for #${step.finishedBy}, built on top of it.`;
      case "held_back":
        return `#${step.issue} held back: ${step.reason}`;
      case "usage_limit":
        return `Waiting for Claude's usage limit${step.until ? ` until ${step.until}` : ""}.`;
      case "chat_merge":
        return "Merging a project chat between tickets.";
      case "pushing":
        return "Pushing.";
      case "finished":
        return "Finished.";
      default:
        return "";
    }
  }

  // ---- What a running ticket is doing (session interface 0.50.0, E24.21).

  /** What the runner says while it merges a ticket (the engine's `RUNNER_DOING.merging`). */
  const MERGING_DOING = "Merging the work";

  /**
   * A run's `doing` in one line: the step or phrase, and with a plan how far along it is, "Writing the tests · 3 of 7",
   * 3 being the steps done. `""` for none.
   */
  function doingText(doing) {
    if (!doing || typeof doing.text !== "string" || doing.text.trim() === "") return "";
    const steps = doing.steps;
    return `${doing.text}${steps && Number.isFinite(steps.done) && Number.isFinite(steps.total) && steps.total > 0 ? ` · ${steps.done} of ${steps.total}` : ""}`;
  }

  /** Whether a run's ticket has a plan: one step or more. */
  const hasPlan = (ticket) => Array.isArray(ticket?.plan?.entries) && ticket.plan.entries.length > 0;

  /**
   * A run's ticket's plan as steps, each `{ text, state }`, `state` `done`, `going` or `todo`: its agent's, then
   * Checking and Merging, the runner's. `doing` is the run's, for whether the runner is checking or merging it now.
   * Empty for a ticket with no plan.
   */
  function planSteps(ticket, doing = null) {
    if (!hasPlan(ticket)) return [];
    const state = (status) => (status === "completed" ? "done" : status === "in_progress" ? "going" : "todo");
    const steps = ticket.plan.entries
      .filter((entry) => typeof entry?.content === "string" && entry.content.trim() !== "")
      .map((entry) => ({ text: entry.content.trim(), state: state(entry.status) }));
    const runner = doing?.from === "runner" && doing.issue === ticket.issue;
    const merging = runner && doing.text === MERGING_DOING;
    const done = ["merged", "pushed", "held_back"].includes(ticket.status);
    const checking = done || merging ? "done" : ticket.status === "checking" || runner ? "going" : "todo";
    return [...steps, { text: "Checking", state: checking }, { text: "Merging", state: done ? "done" : merging ? "going" : "todo" }];
  }

  // ---- What GitHub's MCP server answers, read leniently: an MCP CallToolResult, its value as structured content or
  // JSON text, and the lists in it under whatever key.

  /** The value of a connector's CallToolResult: its structured content, or its text read as JSON (or as text). */
  function toolValue(result) {
    if (!result || typeof result !== "object") return null;
    if (result.structuredContent !== undefined) return result.structuredContent;
    const text = (Array.isArray(result.content) ? result.content : [])
      .flatMap((part) => (part && part.type === "text" && typeof part.text === "string" ? [part.text] : []))
      .join("\n");
    if (text === "") return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  /** The text a failed CallToolResult gives, for saying why. */
  function toolError(result) {
    if (!result || !result.isError) return null;
    const value = toolValue(result);
    return typeof value === "string" && value !== "" ? value : "GitHub didn't say why.";
  }

  const record = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : null);

  /** The first list in an answer: the answer itself, or a list under any of `keys`, or any list in it. */
  function listIn(value, keys = []) {
    if (Array.isArray(value)) return value;
    const object = record(value);
    if (!object) return [];
    for (const key of keys) if (Array.isArray(object[key])) return object[key];
    return Object.values(object).find(Array.isArray) ?? [];
  }

  const isOpen = (state) => typeof state !== "string" || state.toLowerCase() === "open";
  const titleOf = (milestone) => (typeof milestone === "string" ? milestone : record(milestone)?.title ?? null);

  /** An issue as the board keeps it, from any of GitHub's tools that give one. */
  function readIssue(value) {
    const issue = record(value);
    if (!issue || typeof issue.number !== "number") return null;
    return {
      number: issue.number,
      title: typeof issue.title === "string" ? issue.title : `#${issue.number}`,
      body: typeof issue.body === "string" ? issue.body : "",
      open: isOpen(issue.state),
      labels: labelNames(issue.labels),
      milestone: titleOf(issue.milestone),
      blockedBy: [],
    };
  }

  /** `list_issues`' or `search_issues`' issues, with where the next page starts (`list_issues`' cursor). */
  function readIssues(value) {
    const issues = listIn(value, ["issues", "items"]).map(readIssue).filter((issue) => issue !== null);
    const pageInfo = record(record(value)?.pageInfo);
    const next = pageInfo && pageInfo.hasNextPage && typeof pageInfo.endCursor === "string" ? pageInfo.endCursor : null;
    return { issues, next };
  }

  /** `ui_get`'s milestones, `{ number, title }` each. */
  function readMilestones(value) {
    return listIn(value, ["milestones", "items"]).flatMap((each) => {
      const milestone = record(each);
      return milestone && typeof milestone.title === "string"
        ? [{ number: typeof milestone.number === "number" ? milestone.number : 0, title: milestone.title }]
        : [];
    });
  }

  /** `issue_dependency_read`'s `get_blocked_by`: the issues blocking one, `{ number, title, open }` each. */
  function readBlockedBy(value) {
    return listIn(value, ["issues", "blocked_by", "items"]).flatMap((each) => {
      const issue = record(each);
      return issue && typeof issue.number === "number"
        ? [{ number: issue.number, title: typeof issue.title === "string" ? issue.title : "", open: isOpen(issue.state) }]
        : [];
    });
  }

  /** `issue_read`'s `get_comments`: `{ author, body, at }` each, oldest first as given. */
  function readComments(value) {
    return listIn(value, ["comments", "items"]).flatMap((each) => {
      const comment = record(each);
      if (!comment || typeof comment.body !== "string") return [];
      const user = record(comment.user) ?? record(comment.author);
      return [{ author: typeof user?.login === "string" ? user.login : "", body: comment.body, at: comment.created_at ?? comment.createdAt ?? null }];
    });
  }

  /** `search_repositories`' repositories, `{ repo, description }` each, `repo` GitHub's `owner/name`. */
  function readRepos(value) {
    return listIn(value, ["items", "repositories"]).flatMap((each) => {
      const repo = record(each);
      if (!repo) return [];
      const owner = record(repo.owner)?.login;
      const full = typeof repo.full_name === "string" ? repo.full_name : typeof owner === "string" && typeof repo.name === "string" ? `${owner}/${repo.name}` : null;
      return full ? [{ repo: full, description: typeof repo.description === "string" ? repo.description : "" }] : [];
    });
  }

  /** `get_me`'s login, or `null`. */
  function readLogin(value) {
    const login = record(value)?.login;
    return typeof login === "string" && login !== "" ? login : null;
  }

  /** `owner/name` as GitHub's tools take it. */
  function where(repo) {
    const [owner, name] = repo.split("/");
    return { owner, repo: name };
  }

  return {
    TRIAGE_LABELS,
    COLUMNS,
    LABEL_COLUMNS,
    MILESTONE_COLOURS,
    NO_MILESTONE,
    ALL_MILESTONES,
    columnOf,
    relabel,
    arrange,
    milestoneColours,
    READY_LABEL,
    queueLabels,
    moveTo,
    agentAdd,
    ticketTerms,
    money,
    SCHEDULE_DAYS,
    schedulePath,
    scheduleCron,
    readCron,
    runTaskSettings,
    runTaskOf,
    scheduleText,
    isLive,
    liveRun,
    runState,
    runCounts,
    percent,
    duration,
    checkTimeText,
    ticketsByOutcome,
    stepText,
    stepStill,
    runMark,
    MERGING_DOING,
    doingText,
    hasPlan,
    planSteps,
    toolValue,
    toolError,
    readIssue,
    readIssues,
    readMilestones,
    readBlockedBy,
    readComments,
    readRepos,
    readLogin,
    where,
  };
});
