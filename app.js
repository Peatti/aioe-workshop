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
// Grilling (ADR-0025): a grilling chat is a project chat of the app's own, started from the Grilling page with
// `ui/message` naming the project (`_meta["aioe/project"]`, S31), its Choice cards coming to the app as chat events
// (`cards`). The page shows the open question as a large card, the AI's pick ticked already, room for the user's own
// answer, Accept (sent into the chat) and Discuss (the chat brought beside Workshop), with the Decided list beside it,
// on a phone a sheet, where tapping a decision reopens it. Write spec, then Cut tickets, ask the AI for a draft, which
// opens here to edit; only the user's OK publishes it to GitHub through the connector and queues the tickets in order.
//
// The app never touches git, files or a shell: projects through `aioe/projects.*`, issues through the connector. It
// keeps nothing in the browser's storage (A11).
"use strict";

const B = window.WorkshopBoard;
const G = window.WorkshopGrill;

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
  /** What the host gives: `projects`, the connector tools granted, `github/<tool>`, and the chat abilities. */
  abilities: { projects: false, connectors: [], chat: {} },
  /** The page shown: `issues`, or `grill`. */
  view: "issues",
  /** Workshop's own chat beside it (`aioe/notifications/chat-shown`), and its events so far. */
  chat: { id: null, events: [], loading: false, error: null },
  /** The Grilling page: see `freshGrill`. */
  grill: null,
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

/**
 * The Grilling page's state for one chat: the idea typed to start one; the answers sent from here (card id to
 * `{ answer, at }`); the decision reopened; the current card's choice (`{ cardId, picked, own }`); whether the Decided
 * sheet is open (a phone); where in the chat Write spec and Cut tickets were asked (`null` when not waiting); the
 * draft open to edit, and those closed with the user's edits (`kept`, by kind); the spec published, with its project's
 * repository; and whether a message or a publish is on its way.
 */
function freshGrill(idea = "") {
  return { idea, sent: {}, reopened: null, choice: null, decidedOpen: false, asked: { spec: null, tickets: null }, draft: null, kept: {}, spec: null, posting: false };
}
state.grill = freshGrill();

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
  if (message.method === "aioe/notifications/chat-shown") return void chatShown(typeof message.params?.chat === "string" ? message.params.chat : null);
  if (message.method === "aioe/notifications/chat-event") return chatEvent(message.params?.event);
  if (message.method === "aioe/notifications/card-opened") return cardOpened(message.params?.card);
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

// ---- Grilling, through Workshop's own chat beside it.

/** Workshop's chat beside it changed (S13, S21): its events are read afresh, and the page's grilling with them. */
async function chatShown(id) {
  if (id === state.chat.id) return;
  state.chat = { id, events: [], loading: id !== null && state.abilities.chat.events === true, error: null };
  state.grill = freshGrill(id === null ? state.grill.idea : "");
  render();
  if (!state.chat.loading) return;
  const early = [];
  state.chat.early = early;
  try {
    const { events } = await request("aioe/chat.events", {});
    if (state.chat.id !== id) return;
    state.chat = { id, events: [...(Array.isArray(events) ? events : []), ...early], loading: false, error: null };
  } catch (error) {
    if (state.chat.id !== id) return;
    state.chat = { id, events: early, loading: false, error: why(error, "read the chat beside it") };
  }
  afterEvents();
}

/** One more event in the chat beside Workshop (S14). */
function chatEvent(event) {
  if (!event || typeof event !== "object" || state.chat.id === null) return;
  if (state.chat.loading) return void state.chat.early?.push(event);
  state.chat = { ...state.chat, events: [...state.chat.events, event] };
  afterEvents();
}

/** The user tapped a card's line in the chat (S18): the Grilling page, with that question up. */
function cardOpened(card) {
  if (typeof card !== "string") return;
  state.view = "grill";
  const grilling = readGrilling();
  if (grilling.answers[card] && !grilling.open.includes(card)) state.grill = { ...state.grill, reopened: card };
  render();
}

/** What the chat has asked and decided so far, with the answers sent from here. */
const readGrilling = () => G.readGrilling(state.chat.events, state.grill.sent);

/** After the chat's events change: a draft asked for opens to edit once the AI has written it. */
function afterEvents() {
  for (const kind of ["spec", "tickets"]) {
    const asked = state.grill.asked[kind];
    if (asked === null) continue;
    const draft = G.draftOf(state.chat.events, kind, asked);
    if (!draft) continue;
    state.grill = { ...state.grill, asked: { ...state.grill.asked, [kind]: null } };
    if (!state.grill.draft || state.grill.draft.kind === kind) openDraft(kind, draft);
  }
  refresh();
}

/** The question up now: the decision reopened, or else the oldest one still open; `null` for none. */
function currentCard(grilling) {
  const id = state.grill.reopened ?? grilling.open[0] ?? null;
  return grilling.cards.find((card) => card.id === id) ?? null;
}

/** The current card's choice: the AI's pick ticked already, or a reopened decision's answer. */
function choiceFor(card, grilling) {
  if (state.grill.choice?.cardId !== card.id) {
    const previous = state.grill.reopened === card.id ? grilling.answers[card.id]?.answer : undefined;
    state.grill = { ...state.grill, choice: { cardId: card.id, ...G.startingChoice(card, previous) } };
  }
  return state.grill.choice;
}

/** Sends a message into the chat beside Workshop, or starts a project chat with it: whether it went, having said why not. */
async function post(text, what, meta = null) {
  if (state.abilities.chat.post !== true) {
    state.said = `Workshop can't ${what}: it wasn't granted to post in its chats.`;
    render();
    return false;
  }
  state.grill = { ...state.grill, posting: true };
  render();
  try {
    await request("ui/message", { role: "user", content: [{ type: "text", text }], ...(meta ? { _meta: meta } : {}) });
    return true;
  } catch (error) {
    state.said = error?.code === "busy" ? `The AI is still answering, so Workshop can't ${what} yet. Try again once it has.` : why(error, what);
    return false;
  } finally {
    state.grill = { ...state.grill, posting: false };
    render();
  }
}

/** Starts a grilling chat: a project chat of Workshop's own, in the project picked (S31). */
async function startGrilling() {
  const project = currentProject();
  const idea = state.grill.idea.trim();
  if (!project || idea === "" || state.grill.posting) return;
  if (await post(G.startMessage(project.repo, idea), "start a grilling chat", { "aioe/project": project.name })) {
    if (state.chat.id === null) state.grill = { ...state.grill, idea: "" };
    state.said = "The grilling has started in the chat beside Workshop. Its questions come here.";
    render();
  }
}

/** Accept: the choice, or the user's own answer, sent into the chat as the answer to the card. */
async function acceptCard() {
  const grilling = readGrilling();
  const card = currentCard(grilling);
  if (!card || state.grill.posting) return;
  const choice = choiceFor(card, grilling);
  const answer = G.chosenAnswer(card, choice.picked, choice.own);
  if (answer === "") {
    state.said = "Pick an option, or write your own answer, first.";
    return render();
  }
  const at = state.chat.events.length;
  const chat = state.chat.id;
  if (!(await post(G.answerMessage(card, answer), "send the answer")) || state.chat.id !== chat) return;
  state.grill = { ...state.grill, sent: { ...state.grill.sent, [card.id]: { answer, at } }, reopened: state.grill.reopened === card.id ? null : state.grill.reopened, choice: null };
  notify("notifications/message", { level: "info", data: { decided: card.id, question: G.questionOf(card.fields), answer } });
  state.said = `Decided: ${answer}.`;
  render();
}

/** Discuss: the chat brought beside Workshop (S23), to talk the question over there. */
async function discuss() {
  const chat = state.chat.id;
  if (chat === null) return;
  if (state.abilities.chat.chats !== true) {
    state.said = "Open the chat beside Workshop to discuss it: the question stays here until you answer it.";
    return render();
  }
  try {
    await request("aioe/chats.show", { chat });
    state.said = "Discuss it in the chat beside Workshop. The question stays here until you answer it.";
  } catch (error) {
    state.said = error?.code === "not_granted" ? "Open the chat beside Workshop to discuss it: the question stays here until you answer it." : why(error, "open the chat");
  }
  render();
}

/** Write spec or Cut tickets: the AI asked for a draft, which opens here once written. */
async function askForDraft(kind) {
  const chat = state.chat.id;
  const spec = state.grill.spec?.repo === currentProject()?.repo ? state.grill.spec : null;
  const text = kind === "spec" ? G.SPEC_REQUEST : G.ticketsRequest(spec);
  // Asked from here on in the chat, before the message goes: the AI's reply can come before `ui/message` answers.
  state.grill = { ...state.grill, asked: { ...state.grill.asked, [kind]: state.chat.events.length } };
  if (!(await post(text, kind === "spec" ? "ask for the spec" : "ask for the tickets"))) {
    if (state.chat.id === chat) state.grill = { ...state.grill, asked: { ...state.grill.asked, [kind]: null } };
    return render();
  }
  if (state.chat.id !== chat) return;
  state.said = `Asked the AI for the ${kind === "spec" ? "spec" : "tickets"}. The draft opens here for you to edit; nothing is published until you OK it.`;
  render();
}

/** Opens a draft the AI wrote, to edit: `{ kind, title, body }` for the spec, `{ kind, tickets }` for the tickets. */
function openDraft(kind, draft) {
  if (draft.error) {
    state.said = `${draft.error} Ask again, or answer in the chat.`;
    return;
  }
  // A draft publishes to the project picked when it opened, whatever is picked by the OK.
  const project = currentProject();
  const { [kind]: _, ...kept } = state.grill.kept;
  state.grill = {
    ...state.grill,
    kept,
    draft: kind === "spec" ? { kind, project, title: draft.spec.title, body: draft.spec.body, busy: false, error: null } : { kind, project, tickets: draft.tickets, typed: {}, published: {}, linked: [], busy: false, error: null },
  };
}

/** Opens a draft again: the one the user closed, with their edits, or else the AI's latest. */
function reopenDraft(kind) {
  const kept = state.grill.kept[kind];
  if (kept) {
    const { [kind]: _, ...rest } = state.grill.kept;
    state.grill = { ...state.grill, kept: rest, draft: { ...kept, busy: false } };
  } else openDraft(kind, G.draftOf(state.chat.events, kind));
}

/** What stops the tickets draft being published, in words. */
function draftProblems(draft) {
  if (draft.kind === "spec") return draft.title.trim() === "" ? ["The spec has no title."] : [];
  const typed = Object.entries(draft.typed).flatMap(([key, each]) => (each.error ? [`Ticket ${draft.tickets.findIndex((t) => t.key === key) + 1}: ${each.error}`] : []));
  return [...typed, ...G.ticketProblems(draft.tickets)];
}

/** The user's OK: the draft published to GitHub, and the tickets queued in order. Only from their press. */
async function publishDraft() {
  const draft = state.grill.draft;
  if (!draft || draft.busy) return;
  const project = draft.project ?? currentProject();
  if (!project) {
    state.said = "Pick the project to publish to first.";
    return render();
  }
  const problems = draftProblems(draft);
  if (problems.length > 0) {
    state.grill = { ...state.grill, draft: { ...draft, error: problems.join(" ") } };
    return render();
  }
  state.grill = { ...state.grill, draft: { ...draft, busy: true, error: null } };
  render();
  if (draft.kind === "spec") await publishSpec(project, draft);
  else await publishTickets(project, draft);
}

/** Whether the draft open is still the one being published. */
const stillPublishing = (draft) => state.grill.draft?.kind === draft.kind && state.grill.draft.busy;

function publishFailed(draft, change) {
  if (!stillPublishing(draft)) return;
  state.grill = { ...state.grill, draft: { ...state.grill.draft, ...change, busy: false } };
  render();
}

async function publishSpec(project, draft) {
  draft = state.grill.draft;
  let number;
  try {
    needTools("issue_write");
    number = G.createdNumber(await github("issue_write", { method: "create", ...B.where(project.repo), title: draft.title.trim(), body: draft.body }));
    if (number === null) throw new Error("GitHub didn't say which issue it made");
  } catch (error) {
    return publishFailed(draft, { error: why(error, "publish the spec") });
  }
  notify("notifications/message", { level: "info", data: { published: "spec", repo: project.repo, issue: number } });
  state.said = `Published the spec as #${number} in ${project.repo}.`;
  // Kept, and told to the AI, only for the chat it was written in, still beside Workshop.
  if (stillPublishing(draft)) {
    state.grill = { ...state.grill, draft: null, spec: { number, title: draft.title.trim(), repo: project.repo } };
    state.said += " Cut tickets when you're ready.";
    tellChat("spec", [number]);
  }
  render();
  if (state.project === project.name) void loadBoard();
}

/**
 * The tickets, in order: each made on GitHub with `ready-for-agent` (and the spec as its parent), then their blocked-by
 * links, then queued in that order. A failure stops it, saying why; OK again carries on from there, making nothing twice.
 */
async function publishTickets(project, draft) {
  draft = state.grill.draft;
  const where = B.where(project.repo);
  const published = { ...draft.published };
  const linked = [...draft.linked];
  // The spec is the tickets' parent only in its own repository.
  const spec = state.grill.spec?.repo === project.repo ? state.grill.spec : null;
  const made = () => draft.tickets.filter((ticket) => published[ticket.key]).map((ticket) => `#${published[ticket.key]}`);
  const step = async (what, work) => {
    try {
      await work();
      return true;
    } catch (error) {
      const so = made().length ? ` Made so far: ${made().join(", ")}; OK again carries on from there.` : "";
      publishFailed(draft, { published, linked, error: `${why(error, what)}${so}` });
      return false;
    }
  };
  const links = draft.tickets.flatMap((ticket) => ticket.blockedBy.map((ref) => ({ ticket, ref })));
  if (!(await step("publish the tickets", () => needTools("issue_write", ...(links.length ? ["issue_dependency_write"] : []))))) return;
  for (const ticket of draft.tickets) {
    if (published[ticket.key]) continue;
    const ok = await step(`publish “${ticket.title}”`, async () => {
      const value = await github("issue_write", { method: "create", ...where, title: ticket.title.trim(), body: ticket.body, labels: [B.READY_LABEL], ...(spec ? { parent_issue_number: spec.number } : {}) });
      const number = G.createdNumber(value);
      if (number === null) throw new Error("GitHub didn't say which issue it made");
      published[ticket.key] = number;
    });
    if (!ok) return;
  }
  for (const { ticket, ref } of links) {
    const related = typeof ref === "number" ? ref : published[ref];
    const id = `${published[ticket.key]}<${related}`;
    if (linked.includes(id)) continue;
    const ok = await step(`link #${published[ticket.key]} as blocked by #${related}`, async () => {
      await github("issue_dependency_write", { method: "add", type: "blocked_by", ...where, issue_number: published[ticket.key], related_issue_number: related });
      linked.push(id);
    });
    if (!ok) return;
  }
  const numbers = draft.tickets.map((ticket) => published[ticket.key]);
  const list = numbers.map((n) => `#${n}`).join(", ");
  // Queued through the project picked; when another has been picked since, they are published, and queued by OK again.
  if (state.project !== project.name) {
    return publishFailed(draft, { published, linked, error: `Published ${list} in ${project.repo}, but not queued: pick ${project.name} again, then OK again to queue them.` });
  }
  const toQueue = numbers.filter((number) => !state.queue.tickets.some((each) => each.issue === number));
  if (toQueue.length > 0) {
    const change = await changeQueue({ action: "add", issues: toQueue }, "queue the tickets");
    if (!change) return publishFailed(draft, { published, linked, error: `${state.said} The tickets are on GitHub (${list}); OK again queues them.` });
  }
  notify("notifications/message", { level: "info", data: { published: "tickets", repo: project.repo, issues: numbers } });
  state.said = `Published ${list} and queued them in that order.`;
  if (stillPublishing(draft)) {
    state.grill = { ...state.grill, draft: null };
    tellChat("tickets", numbers);
  }
  render();
  if (state.project === project.name) void loadBoard();
}

/** Tells the chat's AI what was published, with the user's next message, starting no turn (E12.3). */
function tellChat(kind, numbers) {
  if (state.abilities.chat.post !== true || state.chat.id === null) return;
  request("ui/update-model-context", { content: [{ type: "text", text: G.publishedContext(kind, numbers) }] }).catch(() => {});
}

// ---- Drawing.

let refreshTimer = null;
let stale = false;
let dragging = false;

/** Whether the user is in the middle of something a redraw would break: a drag, a press, a list open, a field. */
const busy = () => dragging || longPress !== null || ["SELECT", "INPUT", "TEXTAREA"].includes(document.activeElement?.tagName);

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

/** The field with the focus, as a selector that finds it again after a redraw, with where its cursor is. */
function focusOf(field) {
  if (!field || !["INPUT", "TEXTAREA"].includes(field.tagName) || field.type === "radio" || field.type === "checkbox") return null;
  const data = ["ticketTitle", "ticketBody", "ticketBlocked"].find((name) => field.dataset[name]);
  const selector = field.id ? `#${field.id}` : data ? `[data-${data.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}="${CSS.escape(field.dataset[data])}"]` : null;
  if (!selector) return null;
  let cursor = null;
  try {
    cursor = [field.selectionStart, field.selectionEnd];
  } catch {}
  return { selector, cursor };
}

function refocus(view, { selector, cursor }) {
  const field = view.querySelector(selector);
  if (!field || field.disabled) return;
  field.focus();
  try {
    if (cursor && cursor[0] !== null) field.setSelectionRange(cursor[0], cursor[1]);
  } catch {}
}

function render() {
  stale = false;
  const view = $("view");
  const columns = view.querySelector(".columns");
  const kept = columns ? { left: columns.scrollLeft, tops: [...columns.querySelectorAll(".cards")].map((each) => each.scrollTop) } : null;
  const focus = focusOf(document.activeElement);
  view.innerHTML = page();
  if (focus) refocus(view, focus);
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
  if (state.view === "grill") return `${header()}${state.adding ? addPanel() : ""}${grillPage()}`;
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
    <nav class="pages" aria-label="Pages"><button type="button" data-view="issues"${state.view === "issues" ? ' aria-current="page"' : ""}>Issues</button><button type="button" data-view="grill"${state.view === "grill" ? ' aria-current="page"' : ""}>Grilling${openQuestions()}</button></nav>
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

/** How many questions are open in the chat beside Workshop, for the Grilling tab. */
function openQuestions() {
  if (state.chat.id === null || state.chat.loading) return "";
  const open = readGrilling().open.length;
  return open > 0 ? ` <span class="count" aria-label="${open} open">${open}</span>` : "";
}

/** The Grilling page itself: the question up now, large, with the Decided list beside it (a sheet on a phone), and the steps. */
function grillPage() {
  const chat = state.abilities.chat;
  if (chat.events !== true || chat.cards !== true) {
    return `<p class="message">Grilling needs Workshop's chat abilities: its chats' events and cards. This Ometto hasn't given them, so grill in the chat itself.</p>`;
  }
  if (state.chat.id === null) return grillStart();
  if (state.chat.loading) return `<p class="quiet">Reading the chat…</p>`;
  const grilling = readGrilling();
  const card = currentCard(grilling);
  const decided = grilling.decided;
  const list = decidedList(decided, card);
  const steps = `<div class="actions steps">
      <button type="button" id="write-spec"${state.grill.posting ? " disabled" : ""}>${state.grill.asked.spec !== null ? "Writing the spec…" : "Write spec"}</button>
      <button type="button" id="cut-tickets"${state.grill.posting ? " disabled" : ""}>${state.grill.asked.tickets !== null ? "Cutting tickets…" : "Cut tickets"}</button>
      ${state.grill.spec ? `<span class="quiet">Spec: ${escape(state.grill.spec.repo)}#${state.grill.spec.number} ${escape(state.grill.spec.title)}</span>` : ""}
      ${["spec", "tickets"].filter((kind) => !state.grill.draft && (state.grill.kept[kind] || G.draftOf(state.chat.events, kind))).map((kind) => `<button type="button" data-open-draft="${kind}">The ${kind === "spec" ? "spec" : "tickets"} draft</button>`).join("")}
    </div>`;
  return `${state.chat.error ? `<p class="message">${escape(state.chat.error)}</p>` : ""}
    <div class="grill">
      <div class="current">${card ? choiceCard(card, grilling) : `<p class="quiet empty-card">${grilling.cards.length === 0 ? "No question yet. The AI asks them in the chat beside Workshop, one at a time, and each comes here." : "Nothing open. The AI asks the next question in the chat, or offers to write the spec when it thinks the grilling is done."}</p>`}
        ${steps}
      </div>
      ${state.compact ? `<button type="button" id="decided-sheet" class="decided-button">Decided (${decided.length})</button>` : `<aside class="decided" aria-label="Decided">${list}</aside>`}
    </div>
    ${state.compact && state.grill.decidedOpen ? `<section class="sheet decided" role="dialog" aria-label="Decided">${list}<button type="button" id="close-decided" class="cancel">Close</button></section>` : ""}
    ${state.grill.draft ? draftPanel(state.grill.draft) : ""}`;
}

/** With no chat beside Workshop: what to grill, and Start grilling. */
function grillStart() {
  const project = currentProject();
  if (!project) return `<p class="quiet">Pick or add a project to grill a feature for it.</p>`;
  return `<section class="panel start-grill" aria-label="Start grilling">
    <h2>Grill a feature for ${escape(project.repo)}</h2>
    <p class="quiet">A chat beside Workshop asks you one question at a time, and keeps what you decide. Or open one of Workshop's chats beside it to carry on.</p>
    <label class="field">What do you want to build? <textarea id="idea" rows="4">${escape(state.grill.idea)}</textarea></label>
    <div class="actions"><button type="button" id="start-grill"${state.grill.posting || state.grill.idea.trim() === "" ? " disabled" : ""}>${state.grill.posting ? "Starting…" : "Start grilling"}</button></div>
  </section>`;
}

/** The decisions so far, each a button that reopens it. */
function decidedList(decided, card) {
  const items = decided.length === 0
    ? `<p class="quiet">Nothing decided yet.</p>`
    : `<ol class="decisions">${decided.map((each) => `<li><button type="button" class="open" data-reopen="${escape(each.id)}"${card?.id === each.id ? ' aria-current="true"' : ""}><span class="question">${escape(each.question)}</span><b class="answer">${escape(each.answer)}</b></button></li>`).join("")}</ol>`;
  return `<h2>Decided <span class="count">${decided.length}</span></h2>${items}`;
}

/** The question up now, as a large Choice card: the AI's pick ticked already, each option's reason, room for your own answer, Accept and Discuss. */
function choiceCard(card, grilling) {
  const fields = card.fields;
  const reopened = state.grill.reopened === card.id;
  const head = `<h2 class="question">${escape(G.questionOf(fields))}</h2>
    ${reopened ? `<p class="quiet">Decided before: <b>${escape(grilling.answers[card.id]?.answer ?? "")}</b>. Accept sends the new answer.</p>` : ""}
    ${fields.context ? `<div class="text context">${escape(fields.context)}</div>` : ""}`;
  const discussButton = `<button type="button" id="discuss">Discuss</button>`;
  const cancel = reopened ? `<button type="button" id="keep-decision">Keep it</button>` : "";
  if (!G.answersHere(fields)) {
    return `<section class="choice" aria-label="Current question">${head}<p class="quiet">Answer this one in the chat.</p><div class="actions">${discussButton}${cancel}</div></section>`;
  }
  const choice = choiceFor(card, grilling);
  const several = G.isSeveral(fields);
  const pick = G.pickOf(fields);
  const options = G.choiceOptions(fields)
    .map(({ label, hint }) => `<label class="option${pick.includes(label) ? " picked" : ""}">
        <input type="${several ? "checkbox" : "radio"}" name="choice" data-choice value="${escape(label)}"${choice.picked.includes(label) ? " checked" : ""}>
        <span><b>${escape(label)}</b>${pick.includes(label) ? ` <span class="recommended">Recommended</span>` : ""}${hint ? `<small class="hint">${escape(hint)}</small>` : ""}</span>
      </label>`)
    .join("");
  return `<section class="choice" aria-label="Current question">
    ${head}
    <fieldset class="options"><legend class="sr">Options</legend>${options}</fieldset>
    ${fields.why ? `<p class="why"><b>Why ${escape(pick.join(", ") || "this")}:</b> ${escape(fields.why)}</p>` : ""}
    <label class="field">Your own answer, in place of ${several ? "those ticked" : "the one ticked"} <textarea id="own-answer" rows="2">${escape(choice.own)}</textarea></label>
    <div class="actions"><button type="button" id="accept" class="primary"${state.grill.posting ? " disabled" : ""}>Accept</button>${discussButton}${cancel}</div>
  </section>`;
}

/** A draft to edit, then OK: nothing is published before the OK. */
function draftPanel(draft) {
  const repo = draft.project?.repo ?? currentProject()?.repo ?? "";
  const problems = draft.kind === "tickets" ? draftProblems(draft) : [];
  const body = draft.kind === "spec"
    ? `<label class="field">Title <input type="text" id="draft-title" value="${escape(draft.title)}"></label>
       <label class="field">Text <textarea id="draft-body" rows="14">${escape(draft.body)}</textarea></label>`
    : `<p class="quiet">In the order they will be queued.${state.grill.spec?.repo === draft.project?.repo ? ` Each is a sub-issue of #${state.grill.spec.number}.` : ""} Blocked by: their places here, or issues such as #12.</p>
       <ol class="draft-tickets">${draft.tickets.map((ticket, at) => {
         const done = draft.published[ticket.key];
         const key = escape(ticket.key);
         const typed = draft.typed[ticket.key];
         return `<li data-key="${key}">
           <div class="ticket-head"><input type="text" aria-label="Ticket ${at + 1}'s title" data-ticket-title="${key}" value="${escape(ticket.title)}"${done ? " disabled" : ""}>
             ${done ? `<span class="quiet">#${done}</span>` : `<button type="button" data-ticket-up="${key}" aria-label="Move ticket ${at + 1} up"${at === 0 ? " disabled" : ""}>↑</button><button type="button" data-ticket-down="${key}" aria-label="Move ticket ${at + 1} down"${at === draft.tickets.length - 1 ? " disabled" : ""}>↓</button><button type="button" data-ticket-remove="${key}">Remove</button>`}</div>
           <textarea aria-label="Ticket ${at + 1}'s text" data-ticket-body="${key}" rows="4"${done ? " disabled" : ""}>${escape(ticket.body)}</textarea>
           <label class="blocked">Blocked by <input type="text" data-ticket-blocked="${key}" value="${escape(typed?.text ?? G.blockedByText(ticket, draft.tickets))}"${done ? " disabled" : ""}></label>
         </li>`;
       }).join("")}</ol>
       <div id="draft-problems">${problemsText(problems)}</div>`;
  const title = draft.kind === "spec" ? "Spec draft" : "Tickets draft";
  const ok = draft.kind === "spec" ? "OK, publish the spec" : "OK, publish and queue";
  return `<section class="panel issue draft" role="dialog" aria-label="${title}">
    <div class="panel-head"><h2>${title}</h2><button type="button" id="close-draft"${draft.busy ? " disabled" : ""}>Close</button></div>
    <p class="quiet">Edit it, then OK it. Nothing goes to GitHub${repo ? ` (${escape(repo)})` : ""} until you do.</p>
    ${draft.error ? `<p class="message">${escape(draft.error)}</p>` : ""}
    ${body}
    <div class="actions"><button type="button" id="publish-draft" class="primary"${draft.busy || problems.length ? " disabled" : ""}>${draft.busy ? "Publishing…" : ok}</button></div>
  </section>`;
}

const problemsText = (problems) => problems.map((problem) => `<p class="message">${escape(problem)}</p>`).join("");

/** The tickets draft's problems, and whether it can be OK'd, shown again in place as the user types. */
function showDraftProblems() {
  const draft = state.grill.draft;
  const place = $("draft-problems");
  if (draft?.kind !== "tickets" || !place) return;
  const problems = draftProblems(draft);
  place.innerHTML = problemsText(problems);
  const ok = $("publish-draft");
  if (ok) ok.disabled = draft.busy || problems.length > 0;
}

/** The tickets draft with one ticket changed. */
function changeTicket(key, change) {
  const draft = state.grill.draft;
  if (draft?.kind !== "tickets") return;
  state.grill = { ...state.grill, draft: { ...draft, tickets: draft.tickets.map((each) => (each.key === key ? { ...each, ...change } : each)) } };
}

/** Blocked-by links as typed: kept as typed, and read into the ticket when they make sense. */
function typeBlockedBy(key, text) {
  const draft = state.grill.draft;
  if (draft?.kind !== "tickets") return;
  const read = G.readBlockedByText(text, draft.tickets);
  const typed = { ...draft.typed, [key]: { text, error: read.error ?? null } };
  state.grill = { ...state.grill, draft: { ...draft, typed } };
  if (!read.error) changeTicket(key, { blockedBy: read.blockedBy });
}

/** After the order of the tickets changes, links typed are shown again from the tickets, by their new places. */
function retypeTickets(tickets) {
  const draft = state.grill.draft;
  const typed = Object.fromEntries(Object.entries(draft.typed).filter(([, each]) => each.error));
  state.grill = { ...state.grill, draft: { ...draft, tickets, typed, error: null } };
  render();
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
  if (target.dataset.view) {
    state.view = target.dataset.view === "grill" ? "grill" : "issues";
    return render();
  }
  if (target.id === "start-grill") return void startGrilling();
  if (target.id === "accept") return void acceptCard();
  if (target.id === "discuss") return void discuss();
  if (target.dataset.reopen) {
    const open = readGrilling().open.includes(target.dataset.reopen);
    state.grill = { ...state.grill, reopened: open ? null : target.dataset.reopen, decidedOpen: false };
    return render();
  }
  if (target.id === "keep-decision") {
    state.grill = { ...state.grill, reopened: null };
    return render();
  }
  if (target.id === "decided-sheet" || target.id === "close-decided") {
    state.grill = { ...state.grill, decidedOpen: target.id === "decided-sheet" };
    return render();
  }
  if (target.id === "write-spec") return void askForDraft("spec");
  if (target.id === "cut-tickets") return void askForDraft("tickets");
  if (target.dataset.openDraft) {
    const kind = target.dataset.openDraft;
    reopenDraft(kind);
    return render();
  }
  if (target.id === "close-draft") {
    // Closed, a draft keeps the user's edits: "The … draft" opens it again as they left it.
    const draft = state.grill.draft;
    if (!draft || draft.busy) return;
    state.grill = { ...state.grill, draft: null, kept: { ...state.grill.kept, [draft.kind]: draft } };
    return render();
  }
  if (target.id === "publish-draft") return void publishDraft();
  if (target.dataset.ticketUp || target.dataset.ticketDown) {
    const key = target.dataset.ticketUp ?? target.dataset.ticketDown;
    return retypeTickets(G.moveTicket(state.grill.draft.tickets, key, target.dataset.ticketUp ? -1 : 1));
  }
  if (target.dataset.ticketRemove) return retypeTickets(G.removeTicket(state.grill.draft.tickets, target.dataset.ticketRemove));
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
  const field = event.target;
  if (field.id === "clock-time" && state.clock) state.clock = { ...state.clock, time: field.value };
  // The grilling's fields: kept as typed, drawn again only once the field is left.
  if (field.id === "idea") {
    state.grill = { ...state.grill, idea: field.value };
    const start = $("start-grill");
    if (start) start.disabled = state.grill.posting || field.value.trim() === "";
  }
  if (field.id === "own-answer" && state.grill.choice) state.grill = { ...state.grill, choice: { ...state.grill.choice, own: field.value } };
  const draft = state.grill.draft;
  if (draft?.kind === "spec" && field.id === "draft-title") state.grill = { ...state.grill, draft: { ...draft, title: field.value } };
  if (draft?.kind === "spec" && field.id === "draft-body") state.grill = { ...state.grill, draft: { ...draft, body: field.value } };
  if (field.dataset.ticketTitle) changeTicket(field.dataset.ticketTitle, { title: field.value });
  if (field.dataset.ticketBody) changeTicket(field.dataset.ticketBody, { body: field.value });
  if (field.dataset.ticketBlocked) typeBlockedBy(field.dataset.ticketBlocked, field.value);
  if (field.dataset.ticketTitle || field.dataset.ticketBlocked) showDraftProblems();
});
// (`change` below catches the time too, for a browser that sends no `input` for a time field.)

$("view").addEventListener("change", (event) => {
  if (event.target.id === "project") return void pick(event.target.value);
  if (event.target.dataset.choice !== undefined && state.grill.choice) {
    const ticked = [...document.querySelectorAll("input[data-choice]")].filter((each) => each.checked).map((each) => each.value);
    state.grill = { ...state.grill, choice: { ...state.grill.choice, picked: ticked } };
    return;
  }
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
    chat: apps?.chat && typeof apps.chat === "object" ? apps.chat : {},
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
