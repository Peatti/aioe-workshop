// Workshop's page (apps spec 0.10, ADR-0025 "Workshop, the app"). One project at a time, picked at the top, with Add,
// which lists the user's GitHub repositories through the `github` connector and adds one as a project through the
// engine (`aioe/projects.add`). Below, the Issues page: the Queue pinned first, then a column for each triage label but
// `wontfix`, the issue's cards in each, coloured by milestone, with a milestone filter and blocked-by chips. Dragging a
// card to another column sets its labels at once through the connector, with a few seconds' Undo, and logs the move in
// the app's event log (`notifications/message`). A card opens to the issue's body and comments. On a phone the columns
// are one at a time, swiped, opening on the Queue, and a long press on a card moves it with a picker of columns.
//
// The Queue is the engine's (`aioe/projects.queue` and the rest, session interface §23): at its top Run now, the clock
// that sets the project's run task (`aioe/projects.schedule`, `setSchedule`), the live run, and Runs; then the queued
// tickets in order, each with its budget, model and effort, dragged to reorder. Dragging a ticket in queues it and
// gives it `ready-for-agent`; one an agent added is marked until seen, with Undo. Runs (§24) lists the live run's
// progress and past runs, each with its tickets, cost, check time and flaky tests, a ticket opening its session.
// A run starts only from the user's press of Run now (A20).
//
// The app never touches git, files or a shell: projects through `aioe/projects.*`, issues through the connector. It
// keeps nothing in the browser's storage (A11).
"use strict";

const B = window.WorkshopBoard;

/** How long Undo stays after a move. */
const UNDO_MS = 6000;
/** How long a press is before it is a long press. */
const LONG_PRESS_MS = 500;
/** Below this width the page is a phone's: one column at a time. */
const PHONE_WIDTH = 640;
/** How many issues' blocked-by links are asked for at once. */
const BLOCKED_BY_AT_ONCE = 4;
/** The most pages of 100 issues read from GitHub for one list. */
const MAX_PAGES = 20;
/** How far a finger may move before a press is a swipe, not a long press. */
const PRESS_SLOP_PX = 10;
/** How often, at most, the page is drawn again while issues load. */
const REFRESH_MS = 150;

const state = {
  started: false,
  /** What the host gives: `projects`, and the connector tools granted, `github/<tool>`. */
  abilities: { projects: false, connectors: [] },
  projects: [],
  projectsError: null,
  /** The picked project's name. */
  project: null,
  board: { repo: null, issues: [], milestones: [], loading: false, error: null, notes: [] },
  /** The milestone filter: `B.ALL_MILESTONES`, `B.NO_MILESTONE` or a milestone's title. */
  milestone: B.ALL_MILESTONES,
  /** The Add panel: the user's repositories, or why not. */
  adding: null,
  /** The issue open, with its comments. */
  opened: null,
  /** The last move, while Undo is offered. */
  undo: null,
  /** The issues whose labels are being set on GitHub now: one move at a time each. */
  writing: new Set(),
  /** The project's queue (`aioe/projects.queue`): its tickets in order, latest changes and warnings. */
  queue: { tickets: [], changes: [], warnings: [], loaded: false, error: null },
  /** Whether a change to the queue is on its way to the engine: one at a time. */
  queueing: false,
  /** The project's runs (`aioe/projects.runs`), newest first, its flaky tests, and the live run's last step in words. */
  runs: { list: [], flaky: [], error: null, step: null },
  /** Whether Run now has been pressed and the engine hasn't answered yet; the same for Stop. */
  starting: false,
  stopping: false,
  /** The project's run task (`aioe/projects.schedule`), or `null`. */
  schedule: { task: null, error: null },
  /** The clock's form, while open: `{ time, days, on, busy, error }`. */
  clock: null,
  /** Whether the Runs panel is open, and the run opened in it (`aioe/projects.run`). */
  runsOpen: false,
  runOpened: null,
  /** The long press's column picker, for an issue's number. */
  picker: null,
  compact: window.innerWidth < PHONE_WIDTH,
  /** The column in view on a phone. */
  phoneColumn: 0,
  said: "",
};

const $ = (id) => document.getElementById(id);
const escape = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---- The host protocol.

let nextId = 1;
const pending = new Map();

function request(method, params) {
  const id = nextId++;
  window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

function notify(method, params) {
  window.parent.postMessage({ jsonrpc: "2.0", method, params }, "*");
}

class CallError extends Error {
  constructor(error) {
    super(error?.message ?? "unknown error");
    this.code = error?.data?.code ?? String(error?.code ?? "error");
  }
}

window.addEventListener("message", (event) => {
  if (event.source !== window.parent) return;
  const message = event.data;
  if (!message || message.jsonrpc !== "2.0") return;
  if (message.method === undefined && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new CallError(message.error));
    else resolve(message.result);
    return;
  }
  if ((message.method === "ui/resource-teardown" || message.method === "ping") && message.id !== undefined) {
    window.parent.postMessage({ jsonrpc: "2.0", id: message.id, result: {} }, "*");
    return;
  }
  if (message.method === "ui/notifications/host-context-changed") {
    applyContext(message.params ?? {});
    return;
  }
  // A20: ask again rather than guess.
  if (!state.abilities.projects) return;
  if (message.method === "aioe/notifications/projects-changed") void listProjects();
  if (message.method === "aioe/notifications/queue-changed" && message.params?.project === state.project) void loadQueue();
  if (message.method === "aioe/notifications/run-progress") runProgress(message.params ?? {});
});

function applyContext(context) {
  if (context.theme === "dark" || context.theme === "light") document.documentElement.dataset.theme = context.theme;
  const variables = context.styles?.variables ?? {};
  for (const [name, value] of Object.entries(variables)) {
    if (typeof value === "string" && name.startsWith("--")) document.documentElement.style.setProperty(name, value);
  }
}

/** Why a call failed, in words (A10, A20). */
function why(error, what) {
  switch (error?.code) {
    case "needs_sign_in":
      return `GitHub needs signing in to, in the connector gateway, before Workshop can ${what}.`;
    case "needs_attention":
      return `GitHub is waiting for you in the connector gateway, so Workshop can't ${what} yet.`;
    case "not_granted":
      return `Workshop wasn't granted what it needs to ${what}.`;
    case "unavailable":
      return `Workshop couldn't ${what}: GitHub or the engine can't be reached just now.`;
    case "not_found":
      return `Workshop couldn't ${what}: it wasn't found.`;
    default:
      return `Workshop couldn't ${what}: ${error?.message ?? "no reason given"}.`;
  }
}

/** Whether the connector tool was granted, and listed by the gateway. */
const hasTool = (tool) => state.abilities.connectors.includes(`github/${tool}`);

/** One of GitHub's tools, through the connector gateway: its value, or a thrown error saying why. */
async function github(tool, args) {
  const answer = await request("aioe/connectors.call", { connector: "github", tool, arguments: args });
  const failed = B.toolError(answer?.result);
  if (failed !== null) throw new CallError({ message: failed, data: { code: "github" } });
  return B.toolValue(answer?.result);
}

/** Throws `not_granted` unless every one of GitHub's tools named was granted. */
function needTools(...tools) {
  if (!tools.every(hasTool)) throw new CallError({ message: "not granted", data: { code: "not_granted" } });
}

// ---- Projects.

async function listProjects() {
  try {
    const { projects } = await request("aioe/projects.list", {});
    state.projects = Array.isArray(projects) ? projects : [];
    state.projectsError = null;
  } catch (error) {
    state.projectsError = why(error, "list your projects");
  }
  const still = state.projects.some((project) => project.name === state.project);
  if (!still) await pick(state.projects[0]?.name ?? null);
  else render();
}

async function pick(name) {
  state.project = name;
  state.milestone = B.ALL_MILESTONES;
  state.opened = null;
  state.picker = null;
  clearTimeout(state.undo?.timer);
  state.undo = null;
  state.said = "";
  state.phoneColumn = 0;
  state.queue = { tickets: [], changes: [], warnings: [], loaded: false, error: null };
  state.queueing = false;
  state.stopping = false;
  state.runs = { list: [], flaky: [], error: null, step: null };
  state.schedule = { task: null, error: null };
  state.clock = null;
  state.runsOpen = false;
  state.runOpened = null;
  render();
  const columns = document.querySelector(".columns");
  if (columns) columns.scrollLeft = 0;
  if (name !== null) await Promise.all([loadBoard(), loadQueue(), loadRuns(), loadSchedule()]);
}

const currentProject = () => state.projects.find((project) => project.name === state.project) ?? null;

async function openAdd() {
  state.said = "";
  state.adding = { loading: true, repos: [], error: null, busy: null };
  render();
  try {
    needTools("get_me", "search_repositories");
    const login = B.readLogin(await github("get_me", {}));
    if (login === null) throw new Error("GitHub didn't say whose account it is");
    const repos = B.readRepos(await github("search_repositories", { query: `user:${login}`, perPage: 100 }));
    state.adding = { ...state.adding, loading: false, repos };
  } catch (error) {
    state.adding = { ...state.adding, loading: false, error: why(error, "list your GitHub repositories") };
  }
  render();
}

async function addProject(repo) {
  if (!state.adding) return;
  state.adding = { ...state.adding, busy: repo, error: null };
  render();
  try {
    const { project } = await request("aioe/projects.add", { repo });
    state.adding = null;
    if (!state.projects.some((each) => each.name === project.name)) state.projects = [...state.projects, project];
    state.said = `Added ${repo}.`;
    await pick(project.name);
  } catch (error) {
    if (state.adding) state.adding = { ...state.adding, busy: null, error: why(error, `add ${repo}`) };
    render();
  }
}

// ---- The board.

let loadCount = 0;

async function loadBoard() {
  const project = currentProject();
  if (!project) return;
  const load = ++loadCount;
  const repo = project.repo;
  const live = () => load === loadCount;
  state.board = { repo, issues: [], milestones: [], loading: true, error: null, notes: [] };
  state.writing = new Set();
  render();
  if (!hasTool("list_issues")) {
    if (!live()) return;
    state.board = { ...state.board, loading: false, error: "Workshop can't read GitHub's issues: the GitHub connector isn't connected, or wasn't granted." };
    render();
    return;
  }
  const at = B.where(repo);
  try {
    let issues = [];
    let after = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const answer = B.readIssues(await github("list_issues", { ...at, state: "OPEN", perPage: 100, ...(after ? { after } : {}) }));
      issues = issues.concat(answer.issues);
      after = answer.next;
      if (after === null) break;
    }
    if (!live()) return;
    state.board = { ...state.board, issues: issues.filter((issue) => issue.open) };
    refresh();
  } catch (error) {
    if (!live()) return;
    state.board = { ...state.board, loading: false, error: why(error, `read ${repo}'s issues`) };
    render();
    return;
  }
  await Promise.all([loadMilestones(repo, live), loadBlockedBy(repo, live)]);
  if (!live()) return;
  state.board = { ...state.board, loading: false };
  refresh();
}

/** The milestones (`ui_get`), and which issues are in each (`search_issues`, each result's milestone checked). */
async function loadMilestones(repo, live) {
  if (!hasTool("ui_get")) return;
  const at = B.where(repo);
  let milestones;
  try {
    milestones = B.readMilestones(await github("ui_get", { method: "milestones", ...at }));
  } catch (error) {
    if (live()) addNote(why(error, "read the milestones"));
    return;
  }
  if (!live()) return;
  state.board = { ...state.board, milestones };
  refresh();
  if (!hasTool("search_issues")) return;
  const missing = state.board.issues.some((issue) => issue.milestone === null);
  if (!missing) return;
  for (const milestone of milestones) {
    try {
      const query = `repo:${repo} is:issue is:open milestone:"${milestone.title.replace(/"/g, "")}"`;
      let found = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const some = B.readIssues(await github("search_issues", { query, perPage: 100, page })).issues;
        found = found.concat(some);
        if (some.length < 100) break;
      }
      if (!live()) return;
      const numbers = new Set(found.filter((issue) => issue.milestone === milestone.title).map((issue) => issue.number));
      state.board = {
        ...state.board,
        issues: state.board.issues.map((issue) => (issue.milestone === null && numbers.has(issue.number) ? { ...issue, milestone: milestone.title } : issue)),
      };
      refresh();
    } catch (error) {
      if (live()) addNote(why(error, `find the issues in ${milestone.title}`));
    }
  }
}

/** Each issue's blocked-by links (`issue_dependency_read`), a few at once. */
async function loadBlockedBy(repo, live) {
  if (!hasTool("issue_dependency_read")) return;
  const at = B.where(repo);
  const queue = state.board.issues.map((issue) => issue.number);
  let failed = 0;
  async function worker() {
    while (queue.length > 0 && live()) {
      const number = queue.shift();
      try {
        const blockedBy = B.readBlockedBy(await github("issue_dependency_read", { method: "get_blocked_by", ...at, issue_number: number }));
        if (!live()) return;
        changeIssue(number, { blockedBy });
        refresh();
      } catch {
        failed++;
      }
    }
  }
  await Promise.all(Array.from({ length: BLOCKED_BY_AT_ONCE }, worker));
  if (failed > 0 && live()) addNote(`Workshop couldn't read the blocked-by links of ${failed} issue${failed === 1 ? "" : "s"}.`);
}

/** The board with one issue changed. */
function changeIssue(number, change) {
  state.board = { ...state.board, issues: state.board.issues.map((issue) => (issue.number === number ? { ...issue, ...change } : issue)) };
}

/** The board with one more thing it couldn't read, said under it. */
function addNote(note) {
  state.board = { ...state.board, notes: [...state.board.notes, note] };
}

const issueOf = (number) => state.board.issues.find((issue) => issue.number === number) ?? null;
const titleOfColumn = (key) => B.COLUMNS.find((column) => column.key === key)?.title ?? key;

/**
 * Moves an issue to a column: by its labels, or into the Queue (at `before`, the place of the ticket it lands before,
 * or the end), or within it, or out of it. At once, with Undo for a few seconds.
 */
async function move(number, to, before = null) {
  const queued = queuedTicket(number) !== null;
  if (to === "queue") return queued ? reorder(number, before) : enqueue(number, before);
  if (queued) return dequeue(number, to);
  const issue = issueOf(number);
  const from = issue ? B.columnOf(issue) : null;
  if (!issue || from === to) return;
  if (state.writing.has(number)) return stillMoving(number);
  const repo = state.board.repo;
  const labels = issue.labels;
  const after = B.relabel(labels, to);
  await setLabels(repo, number, labels, after, `move #${number} to ${titleOfColumn(to)}`);
  if (state.board.repo !== repo || issueOf(number)?.labels !== after) return;
  notify("notifications/message", { level: "info", data: { moved: number, repo, from: titleOfColumn(from), to: titleOfColumn(to), labels: after } });
  offerUndo({ repo, number, text: `Moved #${number} to ${titleOfColumn(to)}.`, labels: { before: labels, after }, changeId: null });
}

function stillMoving(number) {
  state.said = `#${number} is still being moved. Try again in a moment.`;
  render();
}

/** Queues an issue, and gives it `ready-for-agent` if it hasn't got it. */
async function enqueue(number, before) {
  const issue = issueOf(number);
  if (!issue) return;
  if (state.writing.has(number)) return stillMoving(number);
  const { repo } = state.board;
  const project = state.project;
  const change = await changeQueue({ action: "add", issues: [number], ...(before === null ? {} : { at: before }) }, `queue #${number}`);
  if (!change || state.project !== project) return;
  let labels = null;
  const now = issueOf(number);
  if (now && !now.labels.includes(B.READY_LABEL)) {
    const after = B.queueLabels(now.labels);
    await setLabels(repo, number, now.labels, after, `label #${number} ${B.READY_LABEL}`);
    if (state.project !== project) return;
    if (issueOf(number)?.labels === after) labels = { before: now.labels, after };
  }
  notify("notifications/message", { level: "info", data: { queued: number, repo, at: change.edit?.at ?? null, labels: issueOf(number)?.labels ?? null } });
  offerUndo({ repo, number, text: `Queued #${number}.`, labels, changeId: change.changeId });
}

/** Moves a queued ticket to before the one at `before`, or to the end. */
async function reorder(number, before) {
  const order = state.queue.tickets.map((ticket) => ticket.issue);
  const to = B.moveTo(order, number, before ?? order.length);
  if (to === null) return;
  const { repo } = state.board;
  const project = state.project;
  const change = await changeQueue({ action: "move", issues: [number], to }, `move #${number} in the queue`);
  if (!change || state.project !== project) return;
  notify("notifications/message", { level: "info", data: { reordered: number, repo, to } });
  offerUndo({ repo, number, text: `Moved #${number} to place ${to + 1} in the queue.`, labels: null, changeId: change.changeId });
}

/** Takes a ticket out of the queue, and gives it the labels of the column it was dropped on. */
async function dequeue(number, to) {
  if (state.writing.has(number)) return stillMoving(number);
  const { repo } = state.board;
  const project = state.project;
  const change = await changeQueue({ action: "remove", issues: [number] }, `take #${number} out of the queue`);
  if (!change || state.project !== project) return;
  let labels = null;
  const issue = issueOf(number);
  if (issue && B.columnOf(issue) !== to) {
    const after = B.relabel(issue.labels, to);
    await setLabels(repo, number, issue.labels, after, `move #${number} to ${titleOfColumn(to)}`);
    if (state.project !== project) return;
    if (issueOf(number)?.labels === after) labels = { before: issue.labels, after };
  }
  notify("notifications/message", { level: "info", data: { unqueued: number, repo, to: titleOfColumn(to), labels: issueOf(number)?.labels ?? null } });
  offerUndo({ repo, number, text: `Took #${number} out of the queue, to ${titleOfColumn(to)}.`, labels, changeId: change.changeId });
}

/** Offers Undo of what was just done for a few seconds: a queue change, a change of labels, or both. */
function offerUndo(undo) {
  clearTimeout(state.undo?.timer);
  const timer = setTimeout(() => {
    if (state.undo?.timer === timer) {
      state.undo = null;
      render();
    }
  }, UNDO_MS);
  state.undo = { ...undo, project: state.project, timer };
  state.said = "";
  render();
}

/** Puts back what the last move did: its queue change undone, its labels as they were. */
async function undoMove() {
  const undo = state.undo;
  if (!undo) return;
  clearTimeout(undo.timer);
  state.undo = null;
  if (undo.repo !== state.board.repo || undo.project !== state.project) return render();
  if (undo.labels && state.writing.has(undo.number)) return stillMoving(undo.number);
  if (undo.changeId !== null && !(await undoQueueChange(undo.changeId, `undo the change to the queue`))) return;
  if (undo.labels) {
    await setLabels(undo.repo, undo.number, undo.labels.after, undo.labels.before, `undo the move of #${undo.number}`);
    if (state.board.repo !== undo.repo || issueOf(undo.number)?.labels !== undo.labels.before) return;
  }
  notify("notifications/message", { level: "info", data: { undone: undo.number, repo: undo.repo, labels: issueOf(undo.number)?.labels ?? null } });
  state.said = `Put #${undo.number} back.`;
  render();
}

/** Shows the labels at once, then sets them on GitHub; puts them back and says why if that fails. */
async function setLabels(repo, number, before, after, what) {
  const swap = (labels) => changeIssue(number, { labels });
  swap(after);
  state.writing.add(number);
  render();
  try {
    needTools("issue_write");
    await github("issue_write", { method: "update", ...B.where(repo), issue_number: number, labels: after });
  } catch (error) {
    if (state.board.repo !== repo) return;
    swap(before);
    state.said = why(error, what);
    render();
  } finally {
    if (state.board.repo === repo) state.writing.delete(number);
  }
}

// ---- The queue, runs and the schedule, through the engine (`aioe/projects.*`).

const queuedTicket = (number) => state.queue.tickets.find((ticket) => ticket.issue === number) ?? null;
const list = (value) => (Array.isArray(value) ? value : []);

/**
 * The order the queue's answers were asked for in, so an older answer arriving late never replaces a newer one: each
 * call takes `askQueue()` before it asks, and `setQueue` keeps only an answer asked for after the one shown.
 */
let queueAsked = 0;
let queueShown = 0;
const askQueue = () => ++queueAsked;

function setQueue(queue, asked) {
  if (asked < queueShown) return;
  queueShown = asked;
  state.queue = { tickets: list(queue?.tickets), changes: list(queue?.changes), warnings: list(queue?.warnings).filter((each) => typeof each === "string"), loaded: true, error: null };
}

async function loadQueue() {
  const project = state.project;
  if (project === null) return;
  const asked = askQueue();
  try {
    const { queue } = await request("aioe/projects.queue", { project });
    if (state.project !== project) return;
    setQueue(queue, asked);
  } catch (error) {
    if (state.project !== project) return;
    state.queue = { ...state.queue, loaded: true, error: why(error, `read ${project}'s queue`) };
  }
  refresh();
}

/** One change to the queue, the user's: the change as made, or `null`, having said why. One at a time. */
async function changeQueue(change, what) {
  const project = state.project;
  if (state.queueing) {
    state.said = "The queue is still being changed. Try again in a moment.";
    render();
    return null;
  }
  state.queueing = true;
  const asked = askQueue();
  try {
    const answer = await request("aioe/projects.changeQueue", { project, change });
    if (state.project !== project) return null;
    setQueue(answer?.queue, asked);
    render();
    return answer?.change ?? null;
  } catch (error) {
    if (state.project === project) {
      state.said = why(error, what);
      render();
    }
    return null;
  } finally {
    if (state.project === project) state.queueing = false;
  }
}

/** Undoes one change to the queue: whether it was undone, having said why not. */
async function undoQueueChange(changeId, what) {
  const project = state.project;
  const asked = askQueue();
  try {
    const { queue } = await request("aioe/projects.undoQueueChange", { project, changeId });
    if (state.project !== project) return false;
    setQueue(queue, asked);
    render();
    return true;
  } catch (error) {
    if (state.project === project) {
      state.said = why(error, what);
      render();
    }
    return false;
  }
}

/** The user has seen a ticket an agent added. */
async function markSeen(number) {
  const project = state.project;
  const asked = askQueue();
  try {
    const { queue } = await request("aioe/projects.markQueueSeen", { project, issues: [number] });
    if (state.project !== project) return;
    setQueue(queue, asked);
  } catch (error) {
    if (state.project === project) state.said = why(error, `mark #${number} seen`);
  }
  render();
}

/**
 * Undoes the agent's change that added a ticket; or, when that change added others too, or is no longer listed, takes
 * just this ticket out, so Undo on one ticket never takes out another.
 */
async function undoAgentAdd(number) {
  const found = B.agentAdd(state.queue.changes, number);
  const change = found && found.edit.issues.length === 1 ? found : null;
  const done = change
    ? await undoQueueChange(change.changeId, `undo the agent's change that queued #${number}`)
    : (await changeQueue({ action: "remove", issues: [number] }, `take #${number} out of the queue`)) !== null;
  if (!done) return;
  notify("notifications/message", { level: "info", data: { undoneAgentChange: change?.changeId ?? null, issue: number, repo: state.board.repo } });
  state.said = `Took #${number} out of the queue, as the agent had queued it.`;
  render();
}

async function loadRuns() {
  const project = state.project;
  if (project === null) return;
  try {
    const { runs, flaky } = await request("aioe/projects.runs", { project });
    if (state.project !== project) return;
    state.runs = { ...state.runs, list: list(runs), flaky: list(flaky), error: null };
  } catch (error) {
    if (state.project !== project) return;
    state.runs = { ...state.runs, error: why(error, `read ${project}'s runs`) };
  }
  refresh();
}

/** A run's progress (`aioe/notifications/run-progress`): its summary in the list, its step in words, the run read again if open. */
function runProgress({ run, step }) {
  if (!run || typeof run.runId !== "string" || run.project !== state.project) return;
  const others = state.runs.list.filter((each) => each.runId !== run.runId);
  const listed = state.runs.list.some((each) => each.runId === run.runId);
  state.runs = {
    ...state.runs,
    list: listed ? state.runs.list.map((each) => (each.runId === run.runId ? run : each)) : [run, ...others],
    step: { runId: run.runId, text: B.stepText(step) },
  };
  if (state.runOpened?.runId === run.runId) void openRun(run.runId);
  refresh();
}

/** Run now: the user's press, and only that (A20). */
async function runNow() {
  const project = state.project;
  if (project === null || state.starting) return;
  state.starting = true;
  state.said = "";
  render();
  try {
    const { run } = await request("aioe/projects.startRun", { project });
    if (state.project !== project) return;
    state.runs = { ...state.runs, list: [run, ...state.runs.list.filter((each) => each.runId !== run.runId)], step: null };
    state.said = run.status === "waiting" ? "The run is waiting in line for another project's." : "The run has started.";
  } catch (error) {
    if (state.project === project) state.said = why(error, "start a run");
  } finally {
    state.starting = false;
  }
  render();
}

/** Stop the live run, now or after the ticket it is working on: the user's press. */
async function stopRun(runId, when) {
  const project = state.project;
  if (state.stopping) return;
  state.stopping = true;
  try {
    const { run } = await request("aioe/projects.stopRun", { runId, when });
    if (state.project !== project) return;
    state.runs = { ...state.runs, list: state.runs.list.map((each) => (each.runId === runId ? run : each)) };
    state.said = when === "now" ? "Stopping the run now." : "The run stops after this ticket.";
  } catch (error) {
    if (state.project === project) state.said = why(error, "stop the run");
  } finally {
    if (state.project === project) state.stopping = false;
  }
  render();
}

let runAsked = 0;

async function openRun(runId) {
  const keep = state.runOpened?.runId === runId ? state.runOpened.run : null;
  state.runOpened = { runId, run: keep, loading: keep === null, error: null };
  render();
  const asked = ++runAsked;
  try {
    const { run } = await request("aioe/projects.run", { runId });
    // A later read of the run, asked for since, has the newer run.
    if (state.runOpened?.runId !== runId || asked !== runAsked) return;
    state.runOpened = { runId, run, loading: false, error: null };
  } catch (error) {
    if (state.runOpened?.runId !== runId || asked !== runAsked) return;
    state.runOpened = { ...state.runOpened, loading: false, error: why(error, "read the run") };
  }
  refresh();
}

/** A run's ticket opens its session beside Workshop, when the host lets it; otherwise says where to find it. */
async function openSession(sessionId, number) {
  const project = state.project;
  try {
    await request("aioe/chats.show", { chat: sessionId });
    if (state.project !== project) return;
    state.said = `#${number}'s session is beside Workshop.`;
  } catch (error) {
    if (state.project !== project) return;
    state.said =
      error?.code === "not_found" || error?.code === "not_granted"
        ? `Ometto puts only Workshop's own chats beside it. #${number}'s session is ${sessionId}: open it from the chat list.`
        : why(error, `open #${number}'s session`);
  }
  render();
}

async function loadSchedule() {
  const project = state.project;
  if (project === null) return;
  try {
    const { tasks } = await request("aioe/projects.schedule", {});
    if (state.project !== project) return;
    state.schedule = { task: B.runTaskOf(tasks, project), error: null };
  } catch (error) {
    if (state.project !== project) return;
    state.schedule = { task: null, error: why(error, `read ${project}'s schedule`) };
  }
  refresh();
}

function openClock() {
  const settings = state.schedule.task?.settings ?? null;
  const read = settings ? B.readCron(settings.cron) : null;
  state.clock = { time: read?.time ?? "02:00", days: read?.days ?? "daily", on: settings ? settings.on : true, busy: false, error: null };
  render();
  $("clock-time")?.focus();
}

/** Saves the clock's schedule as the project's run task: a new one, or the one it has, changed. */
async function saveClock() {
  const clock = state.clock;
  const project = state.project;
  if (!clock || clock.busy || project === null) return;
  let settings;
  try {
    settings = B.runTaskSettings(project, clock.time, clock.days, clock.on, state.schedule.task?.settings ?? null);
  } catch (error) {
    state.clock = { ...clock, error: error.message };
    return render();
  }
  const path = state.schedule.task?.path ?? B.schedulePath(project);
  state.clock = { ...clock, busy: true, error: null };
  render();
  try {
    const { task } = await request("aioe/projects.setSchedule", { path, settings });
    if (state.project !== project) return;
    state.schedule = { task, error: null };
    state.clock = null;
    state.said = `${project} runs ${B.scheduleText(task).toLowerCase()}.`;
  } catch (error) {
    if (state.project !== project || !state.clock) return;
    state.clock = { ...state.clock, busy: false, error: why(error, "save the schedule") };
  }
  render();
}

async function openIssue(number) {
  const issue = issueOf(number);
  if (!issue) return;
  state.opened = { number, title: issue.title, body: issue.body, comments: [], loading: true, error: null };
  render();
  const at = { ...B.where(state.board.repo), issue_number: number };
  const read = (method, what) =>
    Promise.resolve()
      .then(() => needTools("issue_read"))
      .then(() => github("issue_read", { method, ...at, ...(method === "get_comments" ? { perPage: 100 } : {}) }))
      .then((value) => ({ value }), (error) => ({ error: why(error, what) }));
  const [got, comments] = await Promise.all([read("get", `read #${number}`), read("get_comments", `read #${number}'s comments`)]);
  if (state.opened?.number !== number) return;
  const full = (got.value && B.readIssue(got.value)) ?? issue;
  const errors = [...new Set([got.error, comments.error].filter(Boolean))];
  state.opened = { ...state.opened, title: full.title, body: full.body, comments: comments.value ? B.readComments(comments.value) : [], loading: false, error: errors.join(" ") || null };
  render();
}

// ---- Drawing.

let refreshTimer = null;
let stale = false;
let dragging = false;

/** Whether the user is in the middle of something a redraw would break: a drag, a press, a list open, a field. */
const busy = () => dragging || longPress !== null || ["SELECT", "INPUT"].includes(document.activeElement?.tagName);

/** Draws the page again soon, once the user isn't in the middle of something: for what comes in while loading. */
function refresh() {
  if (busy()) {
    stale = true;
    return;
  }
  if (refreshTimer !== null) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    if (busy()) stale = true;
    else render();
  }, REFRESH_MS);
}

/** Draws what came in during a gesture, now it has ended. */
function caughtUp() {
  if (stale && !busy()) render();
}

function render() {
  stale = false;
  const view = $("view");
  const columns = view.querySelector(".columns");
  const kept = columns ? { left: columns.scrollLeft, tops: [...columns.querySelectorAll(".cards")].map((each) => each.scrollTop) } : null;
  view.innerHTML = page();
  $("said").textContent = state.said;
  const after = view.querySelector(".columns");
  if (after && kept) {
    after.scrollLeft = kept.left;
    after.querySelectorAll(".cards").forEach((each, at) => (each.scrollTop = kept.tops[at] ?? 0));
  }
  document.body.classList.toggle("phone", state.compact);
}

function page() {
  if (!state.started) return `<p class="quiet">Starting…</p>`;
  if (!state.abilities.projects) {
    return `<header class="top"><h1>Workshop</h1></header>
      <p class="message">Workshop needs the <b>projects</b> ability, which this Ometto hasn't given it. Once it has, your projects and their issues show here.</p>`;
  }
  return `${header()}${state.adding ? addPanel() : ""}${board()}${state.opened ? issuePanel() : ""}${state.runsOpen ? runsPanel() : ""}${state.picker !== null ? pickerSheet() : ""}${undoToast()}`;
}

function header() {
  const options = state.projects
    .map((project) => `<option value="${escape(project.name)}"${project.name === state.project ? " selected" : ""}>${escape(project.name)}</option>`)
    .join("");
  const picker = state.projects.length > 0 ? `<label class="picker"><span class="sr">Project</span><select id="project" aria-label="Project">${options}</select></label>` : `<span class="quiet">No projects yet</span>`;
  return `<header class="top">
    <h1>Workshop</h1>
    ${picker}
    <button type="button" id="add" class="add">Add</button>
    ${state.projectsError ? `<p class="message">${escape(state.projectsError)}</p>` : ""}
  </header>`;
}

function addPanel() {
  const adding = state.adding;
  const added = new Set(state.projects.map((project) => project.repo));
  const list = adding.loading
    ? `<p class="quiet">Listing your GitHub repositories…</p>`
    : adding.repos.length === 0 && !adding.error
      ? `<p class="quiet">GitHub lists no repositories of yours.</p>`
      : `<ul class="repos">${adding.repos
          .map(({ repo, description }) => {
            const done = added.has(repo);
            const busy = adding.busy === repo;
            return `<li><span class="repo"><b>${escape(repo)}</b>${description ? `<small>${escape(description)}</small>` : ""}</span>
              ${done ? `<span class="quiet">Added</span>` : `<button type="button" data-add="${escape(repo)}"${adding.busy ? " disabled" : ""}>${busy ? "Adding…" : "Add"}</button>`}</li>`;
          })
          .join("")}</ul>`;
  return `<section class="panel adding" aria-label="Add a project">
    <div class="panel-head"><h2>Add a project</h2><button type="button" id="close-add">Close</button></div>
    <p class="quiet">Pick one of your GitHub repositories. Ometto clones it into its projects.</p>
    ${adding.error ? `<p class="message">${escape(adding.error)}</p>` : ""}
    ${list}
  </section>`;
}

function board() {
  const project = currentProject();
  if (!project) return state.projects.length === 0 && !state.projectsError ? `<p class="quiet empty">Add a GitHub repository to start.</p>` : "";
  const { issues, milestones, loading, error, notes } = state.board;
  const colours = B.milestoneColours(milestones);
  const arranged = B.arrange(issues, state.milestone, state.queue.tickets);
  // The options' values: `all`, `none`, or `m:` and a milestone's title, which may be anything.
  const filter = `<label class="filter">Milestone <select id="milestone">
      <option value="all"${state.milestone === B.ALL_MILESTONES ? " selected" : ""}>All</option>
      ${milestones.map((m) => `<option value="m:${escape(m.title)}"${state.milestone === m.title ? " selected" : ""}>${escape(m.title)}</option>`).join("")}
      <option value="none"${state.milestone === B.NO_MILESTONE ? " selected" : ""}>No milestone</option>
    </select></label>`;
  const legend = milestones.length
    ? `<ul class="legend">${milestones.map((m) => `<li><span class="dot" style="background:${colours[m.title]}"></span>${escape(m.title)}</li>`).join("")}</ul>`
    : "";
  const tabs = state.compact
    ? `<nav class="tabs" aria-label="Columns">${B.COLUMNS.map(
        (column, at) => `<button type="button" data-tab="${at}"${at === state.phoneColumn ? ' aria-current="true"' : ""}>${escape(column.title)} <span class="count">${arranged[column.key].length}</span></button>`,
      ).join("")}</nav>`
    : "";
  const columns = B.COLUMNS.map((column) => {
    const cards = arranged[column.key];
    const queue = column.key === "queue";
    const body =
      cards.length === 0
        ? `<p class="quiet">${queue ? (state.queue.loaded ? "Nothing queued. Drag a ticket here to queue it." : "Reading the queue…") : "None"}</p>`
        : cards.map((issue) => card(issue, colours)).join("");
    return `<section class="column${queue ? " queue" : ""}" data-column="${column.key}" aria-label="${escape(column.title)}">
      <h2>${escape(column.title)} <span class="count">${cards.length}</span></h2>
      ${queue ? queueTop() : ""}
      <div class="cards">${body}</div>
    </section>`;
  }).join("");
  return `<div class="bar">${filter}${legend}${loading ? `<span class="quiet">Reading ${escape(project.repo)}…</span>` : ""}</div>
    ${error ? `<p class="message">${escape(error)}</p>` : ""}
    ${notes.map((note) => `<p class="message">${escape(note)}</p>`).join("")}
    ${tabs}
    <div class="columns">${columns}</div>`;
}

/** The top of the Queue: Run now, the clock, Runs, the queue's warnings and the live run. */
function queueTop() {
  const live = B.liveRun(state.runs.list);
  const task = state.schedule.task;
  const warnings = [...state.queue.warnings, ...(state.queue.error ? [state.queue.error] : [])];
  const clock = state.clock
    ? `<div class="clock" role="group" aria-label="Schedule">
        <label>Time <input type="time" id="clock-time" value="${escape(state.clock.time)}" required></label>
        <label>Days <select id="clock-days">${B.SCHEDULE_DAYS.map((days) => `<option value="${days.key}"${days.key === state.clock.days ? " selected" : ""}>${escape(days.title)}</option>`).join("")}</select></label>
        <label><input type="checkbox" id="clock-on"${state.clock.on ? " checked" : ""}> On</label>
        ${state.clock.error ? `<p class="message">${escape(state.clock.error)}</p>` : ""}
        <div class="actions"><button type="button" id="save-clock"${state.clock.busy ? " disabled" : ""}>${state.clock.busy ? "Saving…" : "Save"}</button><button type="button" id="close-clock">Cancel</button></div>
      </div>`
    : "";
  return `<div class="queue-top">
    <div class="actions">
      <button type="button" id="run-now"${live || state.starting ? " disabled" : ""}>${state.starting ? "Starting…" : "Run now"}</button>
      <button type="button" id="clock" aria-label="Schedule: ${escape(B.scheduleText(task))}" title="Set when the queue runs"><span aria-hidden="true">⏰</span> <span class="schedule">${escape(B.scheduleText(task))}</span></button>
      <button type="button" id="runs">Runs</button>
    </div>
    ${state.schedule.error ? `<p class="message">${escape(state.schedule.error)}</p>` : ""}
    ${clock}
    ${warnings.map((warning) => `<p class="message warning" role="alert">${escape(warning)}</p>`).join("")}
    ${live ? liveRunBox(live) : ""}
  </div>`;
}

/** The live run, at the top of the Queue and in Runs: where it is, its last step, and Stop. */
function liveRunBox(run) {
  const step = state.runs.step?.runId === run.runId ? state.runs.step.text : "";
  const stoppable = run.stopping === null || run.stopping === undefined;
  return `<div class="live" role="group" aria-label="Live run">
    <b class="state">${escape(B.runState(run))}</b>
    <span class="quiet">${escape(B.runCounts(run))}${run.cost !== null && run.cost !== undefined ? ` · ${escape(B.money(run.cost))}` : ""}</span>
    ${step ? `<p class="step">${escape(step)}</p>` : ""}
    <div class="actions">
      ${run.status === "running" && stoppable ? `<button type="button" data-stop="after_ticket" data-run-id="${escape(run.runId)}"${state.stopping ? " disabled" : ""}>Stop after this ticket</button>` : ""}
      ${run.stopping !== "now" ? `<button type="button" data-stop="now" data-run-id="${escape(run.runId)}"${state.stopping ? " disabled" : ""}>Stop now</button>` : ""}
    </div>
  </div>`;
}

function card(issue, colours) {
  const colour = issue.milestone ? colours[issue.milestone] ?? "var(--line)" : "transparent";
  const ticket = issue.ticket ?? null;
  const chips = issue.blockedBy
    .map(
      (blocker) =>
        `<span class="chip${blocker.open ? "" : " done"}" title="${escape(blocker.title || `#${blocker.number}`)}${blocker.open ? "" : " (closed)"}">Blocked by #${blocker.number}</span>`,
    )
    .join("");
  const notes = ticket
    ? `${issue.missing ? `<span class="chip">Not open on the board</span>` : !issue.labels.includes(B.READY_LABEL) ? `<span class="chip">Not ${B.READY_LABEL}</span>` : ""}`
    : "";
  const unseen = ticket?.unseen
    ? `<div class="unseen" role="group" aria-label="Added by an agent"><span>Added by an agent</span>
        <button type="button" data-seen="${issue.number}">Seen</button><button type="button" data-undo-agent="${issue.number}">Undo</button></div>`
    : "";
  return `<article class="card${ticket?.unseen ? " agent" : ""}" data-number="${issue.number}"${ticket ? " data-queued" : ""} ${state.compact ? "" : 'draggable="true"'} style="--milestone:${colour}">
    <button type="button" class="open" data-open="${issue.number}"><span class="number">#${issue.number}</span> ${escape(issue.missing ? "" : issue.title)}</button>
    ${issue.milestone ? `<span class="milestone" style="color:${colour}">${escape(issue.milestone)}</span>` : ""}
    ${ticket ? `<span class="terms">${escape(B.ticketTerms(ticket))}</span>` : ""}
    ${chips || notes ? `<div class="chips">${notes}${chips}</div>` : ""}
    ${unseen}
  </article>`;
}

function issuePanel() {
  const opened = state.opened;
  const comments = opened.loading
    ? `<p class="quiet">Reading the comments…</p>`
    : opened.comments.length === 0
      ? opened.error ? "" : `<p class="quiet">No comments.</p>`
      : `<ol class="comments">${opened.comments
          .map((comment) => `<li><b>${escape(comment.author || "Someone")}</b><div class="text">${escape(comment.body)}</div></li>`)
          .join("")}</ol>`;
  return `<section class="panel issue" role="dialog" aria-label="Issue #${opened.number}">
    <div class="panel-head"><h2>#${opened.number} ${escape(opened.title)}</h2><button type="button" id="close-issue">Close</button></div>
    ${opened.error ? `<p class="message">${escape(opened.error)}</p>` : ""}
    <div class="text body">${opened.body ? escape(opened.body) : `<span class="quiet">No description.</span>`}</div>
    <h3>Comments</h3>
    ${comments}
  </section>`;
}

function pickerSheet() {
  const issue = issueOf(state.picker);
  if (!issue) return "";
  const here = queuedTicket(issue.number) ? "queue" : B.columnOf(issue);
  return `<section class="sheet" role="dialog" aria-label="Move #${issue.number}">
    <h2>Move #${issue.number} to</h2>
    ${B.COLUMNS.map(
      (column) =>
        `<button type="button" data-move-to="${column.key}"${column.key === here ? ' disabled aria-current="true"' : ""}>${escape(column.title)}</button>`,
    ).join("")}
    <button type="button" id="close-picker" class="cancel">Cancel</button>
  </section>`;
}

function undoToast() {
  const undo = state.undo;
  if (!undo) return "";
  return `<div class="toast" role="status">${escape(undo.text)} <button type="button" id="undo">Undo</button></div>`;
}

/** Runs: the live run's progress, then past runs, newest first, and the project's flaky tests; or one run whole. */
function runsPanel() {
  const opened = state.runOpened;
  const body = opened ? runDetails(opened) : runsList();
  return `<section class="panel issue runs" role="dialog" aria-label="Runs">
    <div class="panel-head"><h2>${opened ? "Run" : `Runs of ${escape(state.project ?? "")}`}</h2>
      <div class="actions">${opened ? `<button type="button" id="back-runs">All runs</button>` : ""}<button type="button" id="close-runs">Close</button></div></div>
    ${body}
  </section>`;
}

function runsList() {
  const { list: runs, flaky, error } = state.runs;
  const live = B.liveRun(runs);
  const past = runs.filter((run) => !B.isLive(run));
  return `${error ? `<p class="message">${escape(error)}</p>` : ""}
    ${live ? `<h3>Now</h3>${liveRunBox(live)}<button type="button" data-run="${escape(live.runId)}">Its tickets</button>` : ""}
    <h3>Past runs</h3>
    ${past.length === 0 ? `<p class="quiet">No runs yet.</p>` : `<ol class="run-list">${past.map((run) => `<li><button type="button" class="open" data-run="${escape(run.runId)}">
        <b>${escape(when(run.endedAt ?? run.queuedAt))}</b> ${escape(B.runState(run))}
        <span class="quiet">${escape(B.runCounts(run))}${run.cost !== null && run.cost !== undefined ? ` · ${escape(B.money(run.cost))}` : ""} · ${escape(B.checkTimeText(run.checkTime))}</span></button></li>`).join("")}</ol>`}
    <h3>Flaky tests</h3>
    ${flaky.length === 0 ? `<p class="quiet">None found.</p>` : `<ul class="flaky">${flaky.map((test) => `<li><code>${escape(test.test)}</code> <span class="quiet">${test.issue === null ? "in the full check" : `in #${test.issue}`}, ${escape(when(test.at))}</span></li>`).join("")}</ul>`}`;
}

function runDetails(opened) {
  if (opened.loading) return `<p class="quiet">Reading the run…</p>`;
  if (!opened.run) return `<p class="message">${escape(opened.error ?? "Workshop couldn't read the run.")}</p>`;
  const run = opened.run;
  const groups = B.ticketsByOutcome(run.tickets);
  const tickets = (title, list) =>
    list.length === 0
      ? ""
      : `<h3>${title}</h3><ul class="run-tickets">${list
          .map(
            (ticket) => `<li><button type="button" class="open" data-session="${escape(ticket.sessionId)}" data-issue="${ticket.issue}"><span class="number">#${ticket.issue}</span> ${escape(ticket.title)}</button>
              ${ticket.reason ? `<div class="why">${escape(ticket.reason)}</div>` : ""}
              <span class="quiet">${escape([ticket.status.replace("_", " "), B.money(ticket.cost), `${ticket.checks} check${ticket.checks === 1 ? "" : "s"}, ${B.duration(ticket.checkSeconds)}`].filter(Boolean).join(" · "))}</span></li>`,
          )
          .join("")}</ul>`;
  const slowest = run.checkTime?.slowest ?? [];
  return `${opened.error ? `<p class="message">${escape(opened.error)}</p>` : ""}
    <p><b class="state">${escape(B.runState(run))}</b> <span class="quiet">${escape(run.startedBy === "schedule" ? "Scheduled" : "Run now")}, ${escape(when(run.queuedAt))}</span></p>
    ${B.isLive(run) && state.runs.step?.runId === run.runId ? `<p class="step">${escape(state.runs.step.text)}</p>` : ""}
    <dl class="facts">
      <dt>Tickets</dt><dd>${escape(B.runCounts(run))}</dd>
      <dt>Cost</dt><dd>${run.cost === null || run.cost === undefined ? "Not reported" : escape(B.money(run.cost))}</dd>
      <dt>Check time</dt><dd class="check-time">${escape(B.checkTimeText(run.checkTime))}</dd>
    </dl>
    ${tickets("Merged", groups.merged)}${tickets("Held back", groups.heldBack)}${tickets("Failed", groups.failed)}${tickets("Other", groups.other)}
    ${slowest.length ? `<h3>Slowest checks</h3><ol class="slowest">${slowest.map((check) => `<li><code>${escape(check.command)}</code> <span class="quiet">${escape(B.duration(check.seconds))}, ${escape(check.kind)}${check.issues?.length ? ` for ${check.issues.map((n) => `#${n}`).join(", ")}` : ""}${check.passed ? "" : ", failed"}</span></li>`).join("")}</ol>` : ""}
    ${run.flaky?.length ? `<h3>Flaky tests in this run</h3><ul class="flaky">${run.flaky.map((test) => `<li><code>${escape(test.test)}</code> <span class="quiet">${test.issue === null ? "in the full check" : `in #${test.issue}`}</span></li>`).join("")}</ul>` : ""}`;
}

/** A time from the engine, in the user's words. */
function when(at) {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

// ---- What the user does.

let longPress = null;
let pressed = false;

$("view").addEventListener("click", (event) => {
  const target = event.target.closest("button, [data-number]");
  if (!target) return;
  if (pressed) {
    // The click that ends a long press opens nothing.
    pressed = false;
    event.preventDefault();
    return;
  }
  if (target.id === "add") return void openAdd();
  if (target.id === "close-add") {
    state.adding = null;
    return render();
  }
  if (target.dataset.add) return void addProject(target.dataset.add);
  if (target.dataset.open) return void openIssue(Number(target.dataset.open));
  if (target.id === "close-issue") {
    state.opened = null;
    return render();
  }
  if (target.id === "undo") return void undoMove();
  if (target.id === "run-now") return void runNow();
  if (target.dataset.stop) return void stopRun(target.dataset.runId, target.dataset.stop);
  if (target.id === "clock") return state.clock ? ((state.clock = null), render()) : openClock();
  if (target.id === "close-clock") {
    state.clock = null;
    return render();
  }
  if (target.id === "save-clock") return void saveClock();
  if (target.id === "runs") {
    state.runsOpen = true;
    state.runOpened = null;
    render();
    return void loadRuns();
  }
  if (target.id === "close-runs") {
    state.runsOpen = false;
    state.runOpened = null;
    return render();
  }
  if (target.id === "back-runs") {
    state.runOpened = null;
    return render();
  }
  if (target.dataset.run) return void openRun(target.dataset.run);
  if (target.dataset.session) return void openSession(target.dataset.session, Number(target.dataset.issue));
  if (target.dataset.seen) return void markSeen(Number(target.dataset.seen));
  if (target.dataset.undoAgent) return void undoAgentAdd(Number(target.dataset.undoAgent));
  if (target.dataset.tab !== undefined) return showColumn(Number(target.dataset.tab));
  if (target.dataset.moveTo) {
    const number = state.picker;
    state.picker = null;
    return void move(number, target.dataset.moveTo);
  }
  if (target.id === "close-picker") {
    state.picker = null;
    return render();
  }
});

$("view").addEventListener("focusout", () => setTimeout(caughtUp, 0));

// The clock's fields, kept as they change, so a redraw keeps them.
$("view").addEventListener("input", (event) => {
  if (event.target.id === "clock-time" && state.clock) state.clock = { ...state.clock, time: event.target.value };
});
// (`change` below catches the time too, for a browser that sends no `input` for a time field.)

$("view").addEventListener("change", (event) => {
  if (event.target.id === "project") return void pick(event.target.value);
  if (state.clock && event.target.id === "clock-time") state.clock = { ...state.clock, time: event.target.value };
  if (state.clock && event.target.id === "clock-days") state.clock = { ...state.clock, days: event.target.value };
  if (state.clock && event.target.id === "clock-on") state.clock = { ...state.clock, on: event.target.checked };
  if (event.target.id === "milestone") {
    const value = event.target.value;
    state.milestone = value === "none" ? B.NO_MILESTONE : value.startsWith("m:") ? value.slice(2) : B.ALL_MILESTONES;
    render();
  }
});

// Dragging a card to another column, with a mouse.
$("view").addEventListener("dragstart", (event) => {
  const card = event.target.closest?.(".card");
  if (!card) return;
  event.dataTransfer.setData("text/plain", card.dataset.number);
  event.dataTransfer.effectAllowed = "move";
  card.classList.add("dragging");
  dragging = true;
});
$("view").addEventListener("dragend", (event) => {
  event.target.closest?.(".card")?.classList.remove("dragging");
  dragging = false;
  caughtUp();
});
$("view").addEventListener("dragover", (event) => {
  const column = event.target.closest?.(".column");
  if (!column) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
});
$("view").addEventListener("drop", (event) => {
  const column = event.target.closest?.(".column");
  if (!column) return;
  event.preventDefault();
  dragging = false;
  const number = Number(event.dataTransfer.getData("text/plain"));
  if (Number.isInteger(number) && number > 0) void move(number, column.dataset.column, column.dataset.column === "queue" ? dropPlace(event) : null);
});

/** Where in the queue a drop lands: the place of the queued card it is over (after it, in its lower half), or the end. */
function dropPlace(event) {
  const over = event.target.closest?.(".card[data-queued]");
  if (!over) return null;
  const at = state.queue.tickets.findIndex((ticket) => ticket.issue === Number(over.dataset.number));
  if (at === -1) return null;
  const box = over.getBoundingClientRect();
  return event.clientY > box.top + box.height / 2 ? at + 1 : at;
}

// A long press on a card, on a phone: the column picker.
$("view").addEventListener("pointerdown", (event) => {
  if (!state.compact) return;
  const card = event.target.closest(".card");
  if (!card) return;
  const start = { x: event.clientX, y: event.clientY };
  clearTimeout(longPress?.timer);
  longPress = {
    start,
    timer: setTimeout(() => {
      longPress = null;
      pressed = true;
      state.picker = Number(card.dataset.number);
      render();
    }, LONG_PRESS_MS),
  };
});
$("view").addEventListener("pointermove", (event) => {
  if (!longPress) return;
  if (Math.hypot(event.clientX - longPress.start.x, event.clientY - longPress.start.y) > PRESS_SLOP_PX) {
    clearTimeout(longPress.timer);
    longPress = null;
    caughtUp();
  }
});
for (const ending of ["pointerup", "pointercancel"]) {
  $("view").addEventListener(ending, () => {
    if (!longPress) return;
    clearTimeout(longPress.timer);
    longPress = null;
    caughtUp();
  });
}
$("view").addEventListener("contextmenu", (event) => {
  if (state.compact && event.target.closest(".card")) event.preventDefault();
});
// A click after a long press that never came, such as on the picker it opened, is an ordinary click again.
$("view").addEventListener("pointerdown", () => {
  if (state.picker === null) return;
  pressed = false;
}, true);

/** On a phone, brings a column into view. */
function showColumn(at) {
  const columns = document.querySelector(".columns");
  const column = columns?.children[at];
  if (!column) return;
  state.phoneColumn = at;
  columns.scrollTo({ left: column.offsetLeft - columns.offsetLeft, behavior: "smooth" });
  markTab();
}

/** On a phone, the tab of the column swiped into view. */
function markTab() {
  document.querySelectorAll(".tabs [data-tab]").forEach((tab) => {
    if (Number(tab.dataset.tab) === state.phoneColumn) tab.setAttribute("aria-current", "true");
    else tab.removeAttribute("aria-current");
  });
}

$("view").addEventListener(
  "scroll",
  (event) => {
    if (!event.target.classList?.contains("columns")) return;
    const columns = event.target;
    const at = Math.round(columns.scrollLeft / Math.max(1, columns.clientWidth));
    if (at !== state.phoneColumn) {
      state.phoneColumn = at;
      markTab();
    }
  },
  true,
);

window.addEventListener("resize", () => {
  const compact = window.innerWidth < PHONE_WIDTH;
  if (compact === state.compact) return;
  state.compact = compact;
  state.phoneColumn = 0;
  render();
  const columns = document.querySelector(".columns");
  if (columns) columns.scrollLeft = 0;
});

// ---- Starting.

async function start() {
  const result = await request("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: { name: "workshop", version: "0.0.0" },
    appCapabilities: {},
  });
  applyContext(result?.hostContext ?? {});
  const apps = result?.hostCapabilities?.experimental?.["aioe/apps"];
  // An older host gives no `projects`: read as false (apps spec 0.10).
  state.abilities = {
    projects: apps?.projects === true,
    connectors: Array.isArray(apps?.connectors) ? apps.connectors.filter((tool) => typeof tool === "string") : [],
  };
  state.started = true;
  render();
  notify("ui/notifications/initialized", {});
  if (state.abilities.projects) await listProjects();
}

start().catch((error) => {
  state.started = true;
  state.said = `Workshop couldn't start: ${error.message}`;
  render();
});
