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
// progress and past runs, each with its tickets, cost, check time and flaky tests, a ticket opening its chat. The live
// run's box shows its ticket and what it is doing (`doing`), its plan unfolding on a tap, and Open chat (S33).
// A run starts only from the user's press of Run now (A20).
//
// When a run ends, the Run finished card (finished.js) sits at the top of the Queue until the user dismisses it: what
// the run did (each merged ticket's `did`, tests, time, cost, the commit) and what to do now, in order: Try again for a
// push that failed (`aioe/projects.retryPush`, apps spec 0.14), the tickets that failed or were held back, the tests
// skipped, the project's app to update (`aioe/projects.showApp`, 0.15) and the specs to close. Dismissing it, and the
// steps done, are kept in the brain (`workshop/runs/<project>`), so every device shows the same. A finished run opened
// from its notification (`aioe/notifications/run-opened`, A22), or under Runs, shows the same card.
//
// Grilling (ADR-0025): a grilling chat is a project chat of the app's own, started from the Grilling page with
// `ui/message` naming the project (`_meta["aioe/project"]`, S31), its Choice cards coming to the app as chat events
// (`cards`). The AI asks in rounds: every question it can ask now, in one turn, while the page says it is preparing
// them; the round's cards come up once the turn ends. The page shows one at a time as a large card, "2 of 7", the AI's
// pick ticked already, room for the user's own answer, Accept, which moves straight to the next and sends nothing yet,
// and Discuss (the chat brought beside Workshop); after the last, the round's answers go into the chat in one message.
// On a phone those buttons float at the bottom right, just above the shell's chat bar, and sit under the own-answer box
// while it is typed in.
// The Decided list is beside it, on a phone a sheet, where tapping a decision reopens it, and its new answer goes at once.
// The AI ends the grilling with a ```summary block (or when Wrap up asks it to), shown as a card where the questions
// were, read from the chat each time: the topics agreed, what it assumed, then Write spec and To tickets, and on a wide
// screen a box asking for a change in the chat. Write spec, then To tickets (or To tickets alone), ask the AI for a
// draft with the user's `to-spec` or `to-tickets` skill (`_meta["aioe/skill"]`, apps spec 0.13), Workshop's rules on
// top: publish nothing, the skill's questions as Choice cards first, the draft read through. A chat not given the skill
// sends nothing, and the page says which is missing and offers to go on without it. The draft opens here to edit;
// only the user's OK publishes it to GitHub through the connector and queues the tickets in order.
// Once published, the draft shows it, linked, and OK'ing it again updates those issues, making only tickets added since.
//
// What a grilling keeps, it keeps in the brain, in Workshop's branch `workshop` (keep.js, DATA.md): one note per grilling
// chat, holding the drafts as left, the spec published and how far publishing got, written after each issue is made,
// and the idea typed before Start grilling. Without the branch, or when a write fails, Workshop works on, saying that
// drafts won't be kept. The app never touches git, files or a shell: projects through `aioe/projects.*`, issues through
// the connector, notes through `aioe/brain.*`. It keeps nothing in the browser's storage (A11).
"use strict";

const B = window.WorkshopBoard;
const G = window.WorkshopGrill;
const K = window.WorkshopKeep;
const F = window.WorkshopFinished;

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
/** How long after the last change a grilling's note is written. */
const KEEP_MS = 400;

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
  /** The Run finished card: see `freshFinished`. */
  finished: null,
  /** Whether the Runs panel is open, and the run opened in it (`aioe/projects.run`). */
  runsOpen: false,
  runOpened: null,
  /**
   * The live run read whole (`aioe/projects.run`), for its ticket's title, plan and chat: `{ runId, run, failed }`,
   * `failed` when the last read of it failed, or `null`.
   */
  liveWhole: null,
  /** The tickets whose plans are unfolded, as `<runId> <issue>`, in the live box `live <runId> <issue>`: they stay so as the run moves on. */
  unfolded: new Set(),
  /** The long press's column picker, for an issue's number. */
  picker: null,
  compact: window.innerWidth < PHONE_WIDTH,
  /** The column in view on a phone. */
  phoneColumn: 0,
  said: "",
  /** Why what Workshop keeps in the brain isn't being kept, in words, or `null` while it is. */
  keepProblem: null,
};

const $ = (id) => document.getElementById(id);
const escape = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * The Grilling page's state for one chat: the idea typed to start one; the answers sent from here (card id to
 * `{ answer, at }`); the round's answers given and not sent yet (`held`, the same), and the round's card up
 * (`roundCard`, its id, or `null` for the first not answered); whether the round, answered while the AI was still
 * writing, goes once its turn ends (`sendAfterTurn`); the decision reopened; the current card's choice (`{ cardId, picked, own }`); whether the Decided
 * sheet is open (a phone); where in the chat Write spec and To tickets were asked (`null` when not waiting); the
 * draft open to edit, and those closed with the user's edits (`kept`, by kind); the spec published (`{ number, repo,
 * title, body, from }`, `from` the AI's draft it came from); the AI's new draft, after a publish, waiting for the user
 * to say whether it updates what was published (`ask`, `{ kind, at }`); the project and idea the chat was started
 * with; whether a message or a publish is on its way; and the change to the summary typed on its card, not sent yet.
 */
function freshGrill(idea = "") {
  return { idea, sent: {}, held: {}, roundCard: null, sendAfterTurn: false, reopened: null, choice: null, decidedOpen: false, asked: { spec: null, tickets: null }, noSkill: null, draft: null, kept: {}, spec: null, ask: null, project: null, startedWith: "", posting: false, change: "" };
}
state.grill = freshGrill();

/**
 * The Run finished card's state for the project picked: whether its note was read yet (`noteRead`: no card before, so
 * a card dismissed elsewhere never flashes up); the latest end dismissed (`dismissed`) and, by run ID, the keys of the
 * steps done (`done`), as kept in `workshop/runs/<project>`; each run read whole for it, by run ID (`{ key, run, error }`,
 * `key` as `F.readKey` gave it when read); the runs whose push the user tried again, still going (`retrying`) or at all
 * (`retried`); the runs whose skipped tests are shown (`which`); and the buttons whose press is on its way (`busy`).
 */
function freshFinished() {
  return { noteRead: false, dismissed: null, done: {}, runs: {}, retrying: new Set(), retried: new Set(), which: new Set(), busy: new Set() };
}
state.finished = freshFinished();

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
    this.data = error?.data ?? null;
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
  if (message.method === "aioe/notifications/reconnected") return void reconnected();
  // A20: ask again rather than guess.
  if (!state.abilities.projects) return;
  if (message.method === "aioe/notifications/projects-changed") void listProjects();
  if (message.method === "aioe/notifications/queue-changed" && message.params?.project === state.project) void loadQueue();
  if (message.method === "aioe/notifications/run-progress") runProgress(message.params ?? {});
  if (message.method === "aioe/notifications/run-opened") void showOpenedRun(message.params ?? {});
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

/** Whether the projects have been listed once; and a finished run to show once they are (`run-opened` before then). */
let projectsListed = false;
let openWanted = null;

async function listProjects() {
  try {
    const { projects } = await request("aioe/projects.list", {});
    state.projects = Array.isArray(projects) ? projects : [];
    state.projectsError = null;
  } catch (error) {
    state.projectsError = why(error, "list your projects");
  }
  projectsListed = true;
  const wanted = openWanted;
  openWanted = null;
  if (wanted && state.projects.some((project) => project.name === wanted.project)) return showOpenedRun(wanted);
  const still = state.projects.some((project) => project.name === state.project);
  if (!still) await pick(state.projects[0]?.name ?? null);
  else refresh();
  if (wanted) noProjectFor(wanted);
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
  state.liveWhole = null;
  state.unfolded = new Set();
  state.finished = freshFinished();
  render();
  const columns = document.querySelector(".columns");
  if (columns) columns.scrollLeft = 0;
  if (name !== null) await Promise.all([loadBoard(), loadQueue(), loadRuns(), loadSchedule(), loadIdea(name), loadFinishedNote()]);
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

/**
 * While the board is read again aside, the issues moved here since it began, and those still being moved when it
 * began: each keeps the labels shown, as GitHub's answer may be from before the move. `null` when not reading aside.
 */
let movedSince = null;

/**
 * Reads the project's issues, milestones and blocked-by links. Read `again` (after a reconnect), the board shown stays
 * as it is while the new one is read aside, and replaces it in one go once read, so nothing moves under the user; an
 * issue moved meanwhile keeps its labels as shown.
 */
async function loadBoard({ again = false } = {}) {
  const project = currentProject();
  if (!project) return;
  const load = ++loadCount;
  const repo = project.repo;
  const live = () => load === loadCount;
  const quiet = again && state.board.repo === repo && !state.board.loading;
  let aside = { repo, issues: [], milestones: [], loading: true, error: null, notes: [] };
  const board = quiet
    ? { get: () => aside, set: (next) => void (aside = next) }
    : { get: () => state.board, set: (next) => ((state.board = next), refresh()) };
  if (quiet) movedSince = new Set(state.writing);
  else {
    state.board = aside;
    state.writing = new Set();
    render();
  }
  if (!hasTool("list_issues")) {
    if (quiet) movedSince = null;
    if (!live() || quiet) return;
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
    board.set({ ...board.get(), issues: issues.filter((issue) => issue.open) });
  } catch (error) {
    if (!live()) return;
    // Read again, the board shown stays, with why it couldn't be read afresh under it.
    if (quiet) {
      movedSince = null;
      addNote(state.board, (next) => (state.board = next), why(error, `read ${repo}'s issues again`));
      refresh();
    } else {
      state.board = { ...state.board, loading: false, error: why(error, `read ${repo}'s issues`) };
      render();
    }
    return;
  }
  await Promise.all([loadMilestones(repo, live, board), loadBlockedBy(repo, live, board)]);
  if (!live()) return;
  if (quiet) {
    const shown = new Map(state.board.issues.map((issue) => [issue.number, issue]));
    const moved = movedSince ?? new Set();
    const issues = aside.issues.map((issue) => (moved.has(issue.number) && shown.has(issue.number) ? { ...issue, labels: shown.get(issue.number).labels } : issue));
    movedSince = null;
    state.board = { ...aside, issues, loading: false };
  } else state.board = { ...state.board, loading: false };
  refresh();
}

/**
 * The milestones (`ui_get`), and which issues are in each (`search_issues`, each result's milestone checked), into
 * the board being read (`board.get()`, `board.set(next)`).
 */
async function loadMilestones(repo, live, board) {
  if (!hasTool("ui_get")) return;
  const at = B.where(repo);
  let milestones;
  try {
    milestones = B.readMilestones(await github("ui_get", { method: "milestones", ...at }));
  } catch (error) {
    if (live()) addNote(board.get(), board.set, why(error, "read the milestones"));
    return;
  }
  if (!live()) return;
  board.set({ ...board.get(), milestones });
  if (!hasTool("search_issues")) return;
  const missing = board.get().issues.some((issue) => issue.milestone === null);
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
      const now = board.get();
      board.set({ ...now, issues: now.issues.map((issue) => (issue.milestone === null && numbers.has(issue.number) ? { ...issue, milestone: milestone.title } : issue)) });
    } catch (error) {
      if (live()) addNote(board.get(), board.set, why(error, `find the issues in ${milestone.title}`));
    }
  }
}

/** Each issue's blocked-by links (`issue_dependency_read`), a few at once, into the board being read. */
async function loadBlockedBy(repo, live, board) {
  if (!hasTool("issue_dependency_read")) return;
  const at = B.where(repo);
  const queue = board.get().issues.map((issue) => issue.number);
  let failed = 0;
  async function worker() {
    while (queue.length > 0 && live()) {
      const number = queue.shift();
      try {
        const blockedBy = B.readBlockedBy(await github("issue_dependency_read", { method: "get_blocked_by", ...at, issue_number: number }));
        if (!live()) return;
        const now = board.get();
        board.set({ ...now, issues: now.issues.map((issue) => (issue.number === number ? { ...issue, blockedBy } : issue)) });
      } catch {
        failed++;
      }
    }
  }
  await Promise.all(Array.from({ length: BLOCKED_BY_AT_ONCE }, worker));
  if (failed > 0 && live()) addNote(board.get(), board.set, `Workshop couldn't read the blocked-by links of ${failed} issue${failed === 1 ? "" : "s"}.`);
}

/** The board shown with one issue changed. */
function changeIssue(number, change) {
  state.board = { ...state.board, issues: state.board.issues.map((issue) => (issue.number === number ? { ...issue, ...change } : issue)) };
}

/** A board with one more thing it couldn't read, said under it, set by `set`. */
function addNote(board, set, note) {
  set({ ...board, notes: [...board.notes, note] });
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
  movedSince?.add(number);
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

/**
 * How many run-progress notifications have come, and the count when each run's last came: a run told of while its
 * runs were being read keeps what it was told, newer than the answer.
 */
let progressCount = 0;
const progressOf = new Map();

async function loadRuns() {
  const project = state.project;
  if (project === null) return;
  const from = progressCount;
  try {
    const { runs, flaky } = await request("aioe/projects.runs", { project });
    if (state.project !== project) return;
    const shown = new Map(state.runs.list.map((run) => [run.runId, run]));
    const read = list(runs).map((run) => ((progressOf.get(run.runId) ?? 0) > from && shown.has(run.runId) ? shown.get(run.runId) : run));
    // The last step's line stays only while it is still true of the run read: a read after a reconnect may find the run
    // moved on, or finished.
    state.runs = { ...state.runs, list: read, flaky: list(flaky), error: null, step: B.stepStill(state.runs.step, read) };
    void loadLive();
    void loadFinishedRun();
  } catch (error) {
    if (state.project !== project) return;
    state.runs = { ...state.runs, error: why(error, `read ${project}'s runs`) };
  }
  refresh();
}

/** The run whose whole is being read for the live box, and whether it is to be read again once that read comes. */
let liveReading = null;
let liveAgain = false;
/** Each ticket's chat as its run's `ticket_picked` step told it, by `<runId> <issue>`: Open chat before a read. */
const pickedChats = new Map();

/**
 * Whether a `doing` step needs the live run read whole again: no read of it yet, or none with its ticket, or the last
 * failed, or its ticket's plan is unfolded. Else the line, from the summary, says enough, with no read a second.
 */
function liveNeedsRead(run) {
  const whole = state.liveWhole?.runId === run.runId ? state.liveWhole : null;
  if (!whole?.run || whole.failed) return true;
  const number = run.current ?? run.doing?.issue ?? null;
  if (number === null) return false;
  return !list(whole.run.tickets).some((each) => each.issue === number) || state.unfolded.has(liveKey(run.runId, number));
}

/** The live box's key for a ticket's plan unfolded, apart from the run's page's: a ticket ended there shows it folded. */
const liveKey = (runId, number) => `live ${runId} ${number}`;

/**
 * Reads the live run whole, for its ticket's title, plan and chat, once at a time: asked again meanwhile, it reads
 * once more after. A run that isn't going has none. A read that fails leaves the box with what the summary tells.
 */
async function loadLive() {
  const live = B.liveRun(state.runs.list);
  if (live?.status !== "running") {
    state.liveWhole = null;
    return;
  }
  if (liveReading !== null) {
    liveAgain = true;
    return;
  }
  const project = state.project;
  liveReading = live.runId;
  try {
    const { run } = await request("aioe/projects.run", { runId: live.runId });
    if (state.project === project && B.liveRun(state.runs.list)?.runId === live.runId && run?.runId === live.runId) state.liveWhole = { runId: live.runId, run, failed: false };
  } catch {
    // Quiet: the box still says what the run is doing, from its summary, and the plan that it couldn't be read.
    if (state.project === project && B.liveRun(state.runs.list)?.runId === live.runId) {
      const kept = state.liveWhole?.runId === live.runId ? state.liveWhole.run : null;
      state.liveWhole = { runId: live.runId, run: kept, failed: true };
    }
  } finally {
    liveReading = null;
  }
  refresh();
  if (liveAgain) {
    liveAgain = false;
    void loadLive();
  }
}

/** A run's progress (`aioe/notifications/run-progress`): its summary in the list, its step in words, the run read again if open. */
function runProgress({ run, step }) {
  if (!run || typeof run.runId !== "string" || run.project !== state.project) return;
  progressOf.set(run.runId, ++progressCount);
  const others = state.runs.list.filter((each) => each.runId !== run.runId);
  const listed = state.runs.list.some((each) => each.runId === run.runId);
  // A `doing` step says only what the run is doing now, which the box shows from the run: the last step stays.
  const kept = state.runs.step?.runId === run.runId ? state.runs.step : null;
  state.runs = {
    ...state.runs,
    list: listed ? state.runs.list.map((each) => (each.runId === run.runId ? run : each)) : [run, ...others],
    step: step?.step === "doing" ? kept && { ...kept, at: B.runMark(run) } : { runId: run.runId, text: B.stepText(step), at: B.runMark(run) },
  };
  if (step?.step === "ticket_picked" && typeof step.sessionId === "string") pickedChats.set(`${run.runId} ${step.issue}`, step.sessionId);
  if (state.runOpened?.runId === run.runId) void openRun(run.runId);
  if (step?.step !== "doing" || liveNeedsRead(run)) void loadLive();
  if (step?.step !== "doing") void loadFinishedRun();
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
    void loadLive();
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
  // Read again, the run shown stays as it is until the new one comes.
  if (keep === null) render();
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

/**
 * A run's ticket's chat beside Workshop, its run going or ended (apps spec 0.12, S33); on a phone the host opens its
 * sheet. An older Ometto puts only Workshop's own chats there: then it says where to find the chat.
 */
async function openChat(sessionId, number) {
  const project = state.project;
  try {
    await request("aioe/chats.show", { chat: sessionId });
    if (state.project !== project) return;
    state.said = `#${number}'s chat is beside Workshop.`;
  } catch (error) {
    if (state.project !== project) return;
    state.said =
      error?.code === "not_found" || error?.code === "not_granted"
        ? `This Ometto can't put #${number}'s chat beside Workshop. Open it from the chat list: it is ${sessionId}.`
        : why(error, `open #${number}'s chat`);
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

/**
 * The host's connection to the engine was lost and is back (apps spec A21): what Workshop learns from notifications,
 * which aren't replayed, is read again. The projects, then the project's board, queue, runs, schedule and the run open,
 * and the chat beside it; each drawn only once the user isn't typing, dragging or pressing, and the board swapped in
 * whole, so nothing moves under them.
 */
async function reconnected() {
  await Promise.all([readChatAgain(), state.abilities.projects ? readProjectAgain() : null]);
}

async function readProjectAgain() {
  const project = state.project;
  await listProjects();
  // A project gone, or a first one added, is picked afresh, and read whole.
  if (project === null || state.project !== project) return;
  await Promise.all([loadBoard({ again: true }), loadQueue(), loadRuns(), loadSchedule(), loadFinishedNote(), state.runOpened ? openRun(state.runOpened.runId) : null]);
}

// ---- The Run finished card (finished.js): what a run did, and what to do now.

/**
 * Reads the project's runs note: the card dismissed up to when, on any device, and the steps done. Until it is read
 * there is no card; a note that can't be read (its branch not granted) leaves every finished run to show.
 */
async function loadFinishedNote() {
  const project = state.project;
  if (project === null) return;
  const content = await readNote(K.runsPath(project));
  if (state.project !== project) return;
  const kept = K.mergeRuns(K.readRunsNote(content), { dismissed: state.finished.dismissed, done: state.finished.done });
  state.finished = { ...state.finished, noteRead: true, dismissed: kept.dismissed, done: kept.done };
  void loadFinishedRun();
  refresh();
}

/** The runs the card shows now: the newest, and the rest. */
const finishedShown = () => F.toShow(state.runs.list, state.finished.dismissed, state.finished.retrying);

/** The run being read whole for the card, by its read key, so the same is never read twice at once. */
let finishedReading = null;

/** Reads the card's newest run whole, for its tickets and facts, when it hasn't been read as it now is. */
async function loadFinishedRun() {
  if (!state.finished.noteRead) return;
  const { newest } = finishedShown();
  if (!newest) return;
  const key = F.readKey(newest);
  const have = state.finished.runs[newest.runId];
  if (have?.key === key || finishedReading === key) return;
  finishedReading = key;
  const project = state.project;
  const finished = state.finished;
  try {
    const { run } = await request("aioe/projects.run", { runId: newest.runId });
    if (state.project === project && state.finished === finished) finished.runs[newest.runId] = { key, run, error: null };
  } catch (error) {
    if (state.project === project && state.finished === finished) finished.runs[newest.runId] = { key, run: have?.run ?? null, error: why(error, "read what the run did") };
  } finally {
    if (finishedReading === key) finishedReading = null;
  }
  refresh();
}

/** The steps of a run the user has done, as kept. */
const doneOf = (runId) => new Set(state.finished.done[runId] ?? []);

/** Keeps the project's runs note: dismissed up to when, and the steps done, with what another device kept since. */
function keepFinished() {
  const project = state.project;
  if (project === null) return Promise.resolve(false);
  const kept = { dismissed: state.finished.dismissed, done: state.finished.done };
  return writeNote(K.runsPath(project), (previous) => K.runsNote(K.mergeRuns(K.readRunsNote(previous), kept), previous, project));
}

/** A step of What to do now done: ticked off in place, and kept. */
function markDone(runId, key) {
  const done = doneOf(runId);
  if (done.has(key)) return;
  state.finished.done = { ...state.finished.done, [runId]: [...done, key] };
  render();
  void keepFinished();
}

/** Dismiss: the card goes, for every run it shows, until another run ends; kept on every device, or until a reload. */
async function dismissFinished() {
  const { newest, rest } = finishedShown();
  const latest = F.latestEnd([newest, ...rest]);
  if (latest === null) return;
  const project = state.project;
  state.finished.dismissed = F.later(state.finished.dismissed, latest);
  render();
  const kept = await keepFinished();
  if (!kept && state.project === project) {
    state.said = "Dismissed until Workshop reloads, as it couldn't keep that in the brain.";
    render();
  }
}

/** Try again, for a run whose push failed: the user's press, and only that (A20). */
async function retryPush(runId) {
  const project = state.project;
  if (state.finished.busy.has(`retry ${runId}`)) return;
  state.finished.busy.add(`retry ${runId}`);
  state.said = "";
  render();
  try {
    const { run } = await request("aioe/projects.retryPush", { runId });
    if (state.project !== project) return;
    state.finished.retrying.add(runId);
    state.finished.retried.add(runId);
    markDone(runId, "push");
    const { tickets, fullCheck, flaky, parentsDone, parentsUnread, ...summary } = run;
    const listed = state.runs.list.some((each) => each.runId === runId);
    state.runs = { ...state.runs, list: listed ? state.runs.list.map((each) => (each.runId === runId ? summary : each)) : [summary, ...state.runs.list] };
    if (state.runOpened?.runId === runId) void openRun(runId);
    void loadLive();
    void loadFinishedRun();
    state.said = "Trying the push again.";
  } catch (error) {
    if (state.project === project) state.said = why(error, "try the push again");
  } finally {
    if (state.project === project) state.finished.busy.delete(`retry ${runId}`);
  }
  render();
}

/** Close it: a spec whose tickets are all done, closed on GitHub on the user's press. Nothing closes it by itself. */
async function closeSpec(runId, number) {
  const project = currentProject();
  const busyKey = `close ${runId} ${number}`;
  if (!project || state.finished.busy.has(busyKey)) return;
  state.finished.busy.add(busyKey);
  render();
  try {
    needTools("issue_write");
    await github("issue_write", { method: "update", ...B.where(project.repo), issue_number: number, state: "closed", state_reason: "completed" });
    if (state.project !== project.name) return;
    state.said = `Closed #${number}.`;
    markDone(runId, `close-${number}`);
  } catch (error) {
    if (state.project === project.name) state.said = why(error, `close #${number}`);
  } finally {
    state.finished.busy.delete(busyKey);
  }
  render();
}

/**
 * The project's app, open or at its details where Update is (apps spec 0.15, S35): the user's press, and only that
 * (A22). An Ometto that can't show it gets the app named, to open from the apps page.
 */
async function showProjectApp(at) {
  const app = currentProject()?.app;
  if (!app?.name) return;
  const title = app.title || app.name;
  try {
    await request("aioe/projects.showApp", { app: app.name, at });
    state.said = at === "details" ? `${title}'s details are open: press Update there.` : `${title} is open.`;
  } catch (error) {
    state.said = ["not_found", "not_granted", "-32601"].includes(error?.code)
      ? `This Ometto can't show ${title} from Workshop. Open it from your apps${at === "details" ? ", and press Update in its details" : ""}.`
      : why(error, `show ${title}`);
  }
  render();
}

/**
 * A finished run the user opened from its notification or While you were away (apps spec 0.15, A22): its project
 * picked, and the run shown under Runs, with its Run finished card.
 */
async function showOpenedRun({ runId, project }) {
  if (typeof runId !== "string" || typeof project !== "string") return;
  if (!projectsListed) {
    openWanted = { runId, project };
    return;
  }
  if (!state.projects.some((each) => each.name === project)) return noProjectFor({ project });
  state.view = "issues";
  state.opened = null;
  state.adding = null;
  const picking = state.project !== project ? pick(project) : null;
  state.runsOpen = true;
  void openRun(runId);
  await picking;
}

function noProjectFor({ project }) {
  state.said = `Workshop can't show that run: ${project} isn't one of your projects any more.`;
  render();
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

// ---- What Workshop keeps in the brain: its branch `workshop` (keep.js, DATA.md).

/** The notes read or written, by path: whether there is one, and its content as last read or written. */
const notes = new Map();
/** The brain's writes, one at a time, in order. */
let writing = Promise.resolve();

/** Why Workshop can't keep its notes, in words (A9): the user is told that drafts won't be kept. */
function cantKeep(error, outcome = null) {
  const so = "so drafts won't be kept once Workshop closes";
  const reason = outcome?.reason ? ` (${outcome.reason})` : "";
  if (outcome?.outcome === "staged") state.keepProblem = `The brain held Workshop's note back for review${reason}, ${so}.`;
  else if (outcome) state.keepProblem = `The brain declined to keep Workshop's note${reason}, ${so}.`;
  else if (error?.code === "outside_scope" || error?.code === "not_granted") state.keepProblem = `Workshop hasn't been granted its brain branch, workshop, ${so}. Grant it in Workshop's details.`;
  else if (error?.code === "unavailable") state.keepProblem = `Workshop can't reach the brain just now, ${so}.`;
  else state.keepProblem = `Workshop couldn't keep its note in the brain (${error?.message ?? "no reason given"}), ${so}.`;
  showKeepProblem();
}

/** Why drafts won't be kept, drawn again in place at once: the user may be typing in the draft. */
function showKeepProblem() {
  for (const line of document.querySelectorAll(".keep-line")) line.innerHTML = keepProblemText();
  refresh();
}

/** A note's content, or `null` for none, or when it can't be read (said with `cantKeep`). */
async function readNote(path) {
  try {
    const { note } = await request("aioe/brain.read", { path });
    const content = typeof note?.content === "string" ? note.content : "";
    notes.set(path, { exists: true, content });
    return content;
  } catch (error) {
    if (error?.code === "not_found") notes.set(path, { exists: false, content: "" });
    else cantKeep(error);
    return null;
  }
}

/**
 * Writes a note, after those asked before it: `make(previous, exists)` gives its content from what it holds now, or
 * `null` to leave it. Whether it was kept; a write the brain didn't make is said (A9), and Workshop works on.
 */
function writeNote(path, make) {
  writing = writing.then(async () => {
    if (!notes.has(path)) await readNote(path);
    const known = notes.get(path) ?? { exists: false, content: "" };
    const content = make(known.content, known.exists);
    if (content === null || (known.exists && content === known.content)) return true;
    try {
      const { outcomes } = await request("aioe/brain.write", { path, content, intent: known.exists ? "replace" : "create" });
      const outcome = (Array.isArray(outcomes) ? outcomes : []).find((each) => each.path === path) ?? outcomes?.[0] ?? null;
      if (outcome?.outcome !== "created" && outcome?.outcome !== "updated") {
        cantKeep(null, outcome ?? { outcome: "declined", reason: "the brain said nothing of it" });
        return false;
      }
      notes.set(path, { exists: true, content });
      if (state.keepProblem !== null) {
        state.keepProblem = null;
        showKeepProblem();
      }
      return true;
    } catch (error) {
      cantKeep(error);
      return false;
    }
  }).catch((error) => {
    // A write that went wrong before reaching the brain stops only itself, not the writes after it.
    cantKeep(error);
    return false;
  });
  return writing;
}

/** A draft as kept: what the user left, without what is only the page's. */
function keptDraft(draft) {
  const { kind, busy, error, typed, ...kept } = draft;
  return kept;
}

/** The grilling's record, as `K.recordOf` reads it, from the page's state for the chat. */
function grillRecord(grill) {
  const drafts = {};
  for (const kind of ["spec", "tickets"]) {
    const draft = grill.draft?.kind === kind ? grill.draft : grill.kept[kind];
    if (draft) drafts[kind] = keptDraft(draft);
  }
  return K.recordOf({ idea: grill.startedWith, project: grill.project, spec: grill.spec, drafts, round: grill.held });
}

/**
 * Keeps a grilling chat's note: the page's state for it when it is the chat beside Workshop, else what its note holds,
 * with `change` made to it (publishing carries on when the user moves to another chat). Whether it was kept.
 */
function keepChat(chat, change = (kept) => kept) {
  if (chat === null) return Promise.resolve(false);
  const path = K.chatPath(chat);
  // The page's state as it is now: by the time the write goes, another chat may be beside Workshop.
  const now = chat === state.chat.id && !state.chat.loading ? grillRecord(state.grill) : null;
  return writeNote(path, (previous, exists) => {
    const kept = K.recordOf(change(now ?? K.readGrillingNote(previous).record));
    if (!exists && K.recordText(kept) === K.recordText({})) return null;
    if (exists && K.recordText(kept) === K.recordText(K.readGrillingNote(previous).record)) return null;
    return K.grillingNote(kept, previous, chat);
  });
}

let keepTimer = null;

/** Keeps the grilling beside Workshop soon: after a change, once the user pauses. */
function keepSoon() {
  const chat = state.chat.id;
  if (chat === null || state.chat.loading) return;
  clearTimeout(keepTimer);
  keepTimer = setTimeout(() => {
    keepTimer = null;
    void keepChat(chat);
  }, KEEP_MS);
}

/** Keeps at once what `keepSoon` was waiting to keep: before another chat is shown. */
function keepNow() {
  if (keepTimer === null) return;
  clearTimeout(keepTimer);
  keepTimer = null;
  void keepChat(state.chat.id);
}

let ideaTimer = null;

/** Keeps the idea typed before Start grilling, for the project picked, once the user pauses. */
function keepIdeaSoon() {
  const project = currentProject();
  if (!project) return;
  clearTimeout(ideaTimer);
  const idea = state.grill.idea;
  ideaTimer = setTimeout(() => void writeNote(K.ideaPath(project.name), (_, exists) => (exists || idea.trim() !== "" ? K.ideaNote(idea, project.repo) : null)), KEEP_MS);
}

/** The idea typed for the project before, if nothing is typed now and no chat is beside Workshop. */
async function loadIdea(name) {
  if (name === null || state.chat.id !== null) return;
  const content = await readNote(K.ideaPath(name));
  if (content === null || state.project !== name || state.chat.id !== null || state.grill.idea !== "") return;
  state.grill = { ...state.grill, idea: K.readIdeaNote(content) };
  refresh();
}

/**
 * The page's state for a chat from its note: the drafts as left, closed, the spec published, the project and idea, and
 * the round's answers not sent yet.
 */
function restoreGrilling(content) {
  const { record, unreadable } = K.readGrillingNote(content);
  if (unreadable) state.said = "Workshop couldn't read its note for this chat, so its drafts start afresh.";
  const kept = {};
  if (record.drafts.spec) kept.spec = { kind: "spec", ...record.drafts.spec, busy: false, error: null };
  if (record.drafts.tickets) kept.tickets = { kind: "tickets", ...record.drafts.tickets, typed: {}, busy: false, error: null };
  state.grill = { ...state.grill, kept, spec: record.spec, project: record.project, startedWith: record.idea, held: record.round };
}

// ---- Grilling, through Workshop's own chat beside it.

/** Start grilling pressed, until the chat it starts is shown: the project and the idea, for its note. */
let starting = null;

/** Workshop's chat beside it changed (S13, S21): its events and its note are read afresh, and the page's grilling with them. */
async function chatShown(id) {
  if (id === state.chat.id) return;
  keepNow();
  state.chat = { id, events: [], loading: id !== null, error: null };
  state.grill = freshGrill(id === null ? state.grill.idea : "");
  render();
  if (id === null) return void loadIdea(state.project);
  const started = starting;
  starting = null;
  const early = [];
  state.chat.early = early;
  const note = readNote(K.chatPath(id));
  let events = [];
  let error = null;
  if (state.abilities.chat.events === true) {
    try {
      const answer = await request("aioe/chat.events", {});
      events = Array.isArray(answer?.events) ? answer.events : [];
    } catch (failed) {
      error = why(failed, "read the chat beside it");
    }
  }
  const content = await note;
  if (state.chat.id !== id) return;
  state.chat = { id, events: [...events, ...early], loading: false, error };
  if (content !== null) restoreGrilling(content);
  if (started) {
    state.grill = { ...state.grill, project: started.project, startedWith: started.idea };
    void keepChat(id);
    void writeNote(K.ideaPath(started.project.name), (_, exists) => (exists ? K.ideaNote("", started.project.repo) : null));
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

/**
 * The chat beside Workshop's events read again after a reconnect (A21): the host answers with every event it holds,
 * and has sent before its answer any event it told of, so the answer replaces those shown. The round's answers, the
 * draft and what is typed are the page's own, and stay.
 */
async function readChatAgain() {
  const id = state.chat.id;
  if (id === null || state.chat.loading || state.abilities.chat.events !== true) return;
  let events;
  try {
    const answer = await request("aioe/chat.events", {});
    events = Array.isArray(answer?.events) ? answer.events : null;
  } catch {
    return;
  }
  if (events === null || state.chat.id !== id || state.chat.loading || events.length < state.chat.events.length) return;
  state.chat = { ...state.chat, events };
  afterEvents();
}

/** The user tapped a card's line in the chat (S18): the Grilling page, with that question up. */
function cardOpened(card) {
  if (typeof card !== "string") return;
  state.view = "grill";
  const grilling = readGrilling();
  if (grilling.round.includes(card)) state.grill = { ...state.grill, roundCard: card, reopened: null };
  else if (grilling.answers[card] && !grilling.open.includes(card)) state.grill = { ...state.grill, reopened: card };
  render();
}

/** What the chat has asked and decided so far, with the answers sent from here and the round's not sent yet. */
const readGrilling = () => G.readGrilling(state.chat.events, state.grill.sent, state.grill.held);

/** After the chat's events change: a draft asked for opens to edit once the AI has written it. */
function afterEvents() {
  for (const kind of ["spec", "tickets"]) {
    const asked = state.grill.asked[kind];
    if (asked === null) continue;
    const draft = G.draftOf(state.chat.events, kind, asked);
    if (!draft) continue;
    state.grill = { ...state.grill, asked: { ...state.grill.asked, [kind]: null } };
    // After a publish, the user says whether the new draft updates what was published, or is a new one.
    if (published(kind) && !draft.error) askAbout(kind, draft.at);
    else if (!state.grill.draft || state.grill.draft.kind === kind) openDraft(kind, draft);
  }
  // A round answered while the AI was still writing goes once its turn ends, if nothing it added joined the round;
  // only then, so a send that failed waits for the user's press.
  if (state.grill.sendAfterTurn) {
    const grilling = readGrilling();
    if (!grilling.preparing) {
      state.grill = { ...state.grill, sendAfterTurn: false };
      if (roundReady(grilling)) return void sendRound();
    }
  }
  refresh();
}

/** A card the chat has shown, by its id, or `null`. */
const cardOf = (grilling, id) => grilling.cards.find((card) => card.id === id) ?? null;

/**
 * The question up now: the decision reopened; else the round's card the user is on, or its first not answered yet;
 * else, with no round, the oldest card still open. `null` for none, or when the round is answered and waits to go.
 */
function currentCard(grilling) {
  const find = (id) => cardOf(grilling, id);
  const { reopened, roundCard } = state.grill;
  if (reopened !== null && !grilling.round.includes(reopened)) return find(reopened);
  if (summaryUp(grilling)) return null;
  if (roundCard !== null && grilling.round.includes(roundCard)) return find(roundCard);
  const next = grilling.round.find((id) => !grilling.held[id]);
  if (next !== undefined) return find(next);
  if (grilling.round.length > 0) return null;
  return find(grilling.open[0] ?? null);
}

/**
 * The AI's summary, to show where the questions were, or `null`: not while a question it asked after it is open or
 * being written. Questions still open from before it are settled by it, as Wrap up asks (what it assumed).
 */
function summaryUp(grilling) {
  const summary = G.readSummary(state.chat.events);
  if (!summary) return null;
  const asked = [...grilling.open, ...grilling.waiting].some((id) => cardOf(grilling, id).at > summary.at);
  return asked ? null : summary;
}

/** The current card's choice: the AI's pick ticked already, or the answer given to it in the round, or a reopened decision's. */
function choiceFor(card, grilling) {
  if (state.grill.choice?.cardId !== card.id) {
    const previous = grilling.held[card.id]?.answer ?? (state.grill.reopened === card.id ? grilling.answers[card.id]?.answer : undefined);
    state.grill = { ...state.grill, choice: { cardId: card.id, ...G.startingChoice(card, previous) } };
  }
  return state.grill.choice;
}

/**
 * Sends a message into the chat beside Workshop, or starts a project chat with it: whether it went, having said why not.
 * `refused`, given the error, may say why itself, in words, instead.
 */
async function post(text, what, meta = null, refused = () => null) {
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
    state.said = refused(error) ?? (error?.code === "busy" ? `The AI is still answering, so Workshop can't ${what} yet. Try again once it has.` : why(error, what));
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
  // The chat it starts keeps the project and the idea in its note once shown; it can be shown before `ui/message` answers.
  // The idea typed is no longer kept for the project, once the chat holds it.
  clearTimeout(ideaTimer);
  starting = { project: { name: project.name, repo: project.repo }, idea };
  const went = await post(G.startMessage(project.repo, idea), "start a grilling chat", { "aioe/project": project.name });
  if (!went && starting?.idea === idea) starting = null;
  if (went) {
    if (state.chat.id === null) state.grill = { ...state.grill, idea: "" };
    state.said = "The grilling has started in the chat beside Workshop. Its questions come here.";
    render();
  }
}

/**
 * Accept: the choice, or the user's own answer, as the answer to the card. In a round, it is held and the next card not
 * answered comes up, with nothing sent; after the last, the round's answers go together. A reopened decision's new
 * answer goes at once.
 */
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
  if (grilling.round.includes(card.id)) {
    const held = { ...state.grill.held, [card.id]: { answer, at: state.chat.events.length } };
    const from = grilling.round.indexOf(card.id);
    const next = [...grilling.round.slice(from + 1), ...grilling.round.slice(0, from)].find((id) => !grilling.held[id]) ?? null;
    state.grill = { ...state.grill, held, roundCard: next, choice: null, reopened: null };
    state.said = "";
    if (next !== null) return render();
    return void sendRound();
  }
  const at = state.chat.events.length;
  const chat = state.chat.id;
  if (!(await post(G.answerMessage(card, answer), "send the answer")) || state.chat.id !== chat) return;
  state.grill = { ...state.grill, sent: { ...state.grill.sent, [card.id]: { answer, at } }, reopened: state.grill.reopened === card.id ? null : state.grill.reopened, choice: null };
  notify("notifications/message", { level: "info", data: { decided: card.id, question: G.questionOf(card.fields), answer } });
  state.said = `Decided: ${answer}.`;
  render();
}

/** Whether every card of the round is answered here. */
const roundAnswered = (grilling) => grilling.round.length > 0 && grilling.round.every((id) => grilling.held[id]);

/** Whether the round is answered and can go: not while the AI is still writing or a message is on its way. */
const roundReady = (grilling) => roundAnswered(grilling) && !grilling.preparing && !state.grill.posting;

/**
 * The round's answers, all given, into the chat together in one message, which reads back as each card's answer.
 * Not while the AI is still writing: the questions it adds join the round first, and the answers go once it ends.
 */
async function sendRound() {
  const grilling = readGrilling();
  state.grill = { ...state.grill, sendAfterTurn: false };
  if (!roundReady(grilling)) {
    if (grilling.preparing && roundAnswered(grilling)) {
      state.grill = { ...state.grill, sendAfterTurn: true };
      state.said = "All answered. The AI is still writing, and any questions it adds join this round: the answers go once it has finished.";
    }
    return render();
  }
  const entries = grilling.round.map((id) => ({ card: cardOf(grilling, id), answer: grilling.held[id].answer }));
  const at = state.chat.events.length;
  const chat = state.chat.id;
  if (!(await post(G.roundMessage(entries), entries.length === 1 ? "send the answer" : "send the round's answers")) || state.chat.id !== chat) return;
  answersSent(entries, at);
  state.said = entries.length === 1 ? `Decided: ${entries[0].answer}.` : `Sent the round's ${entries.length} answers. The next questions come here once the AI has them.`;
  render();
}

/** The round's answers, `{ card, answer }` each, gone into the chat when it had `at` events: decided, and logged. */
function answersSent(entries, at) {
  const sent = { ...state.grill.sent };
  for (const { card, answer } of entries) {
    sent[card.id] = { answer, at };
    notify("notifications/message", { level: "info", data: { decided: card.id, question: G.questionOf(card.fields), answer } });
  }
  // Sent, nothing of the round is held: answers held for cards since answered in the chat go too.
  state.grill = { ...state.grill, sent, held: {}, roundCard: null, choice: null };
}

/** One of the round's cards up, to change its answer: by its id, or, for `null`, the one before the card up now (Back). */
function goInRound(id) {
  const grilling = readGrilling();
  const to = id ?? grilling.round[grilling.round.indexOf(currentCard(grilling)?.id) - 1];
  if (to === undefined || !grilling.round.includes(to)) return;
  state.grill = { ...state.grill, roundCard: to, choice: null, reopened: null };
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

/**
 * Wrap up: the AI asked to summarise now, its summary coming up as a card where the questions were. The round's
 * answers given so far go with it; the questions still open, the AI settles itself.
 */
async function wrapUp() {
  const chat = state.chat.id;
  if (chat === null || state.grill.posting) return;
  const grilling = readGrilling();
  const entries = grilling.round.filter((id) => grilling.held[id]).map((id) => ({ card: cardOf(grilling, id), answer: grilling.held[id].answer }));
  const at = state.chat.events.length;
  if (!(await post(G.wrapUpMessage(entries), "ask for the summary")) || state.chat.id !== chat) return;
  answersSent(entries, at);
  state.said = "Asked the AI to sum up. Its summary comes here, with Write spec and To tickets.";
  render();
}

/** A change to the summary, typed on its card: sent into the chat, and a new summary replaces the card. */
async function sendChange() {
  const chat = state.chat.id;
  const words = state.grill.change.trim();
  if (chat === null || words === "" || state.grill.posting) return;
  if (!(await post(words, "ask for the change"))) return;
  if (state.chat.id !== chat) return;
  state.grill = { ...state.grill, change: "" };
  state.said = "Asked for the change. The AI's new summary replaces this one.";
  render();
}

/**
 * Write spec or To tickets: the AI asked for a draft, which opens here once written. The message runs the user's
 * `to-spec` or `to-tickets` skill (`_meta["aioe/skill"]`, apps spec 0.13), Workshop's rules on top; without the skill
 * (`withSkill` false, once the user chose to go on without it) it is in Workshop's own words. A chat not given the
 * skill sends nothing, and Workshop says which is missing and offers to go on without it.
 */
async function askForDraft(kind, withSkill = true) {
  const chat = state.chat.id;
  const spec = state.grill.spec?.repo === currentProject()?.repo ? state.grill.spec : null;
  const skill = withSkill ? G.SKILLS[kind] : null;
  const text = kind === "spec" ? G.specRequest(skill) : G.ticketsRequest(spec, skill);
  // Asked from here on in the chat, before the message goes: the AI's reply can come before `ui/message` answers.
  state.grill = { ...state.grill, noSkill: null, asked: { ...state.grill.asked, [kind]: state.chat.events.length } };
  let missing = null;
  const refused = (error) => {
    if (error?.code !== "no_skill") return null;
    missing = error.data?.skill || skill;
    return `This chat wasn't given the ${missing} skill, so Workshop sent nothing.`;
  };
  if (!(await post(text, kind === "spec" ? "ask for the spec" : "ask for the tickets", skill ? { "aioe/skill": skill } : null, refused))) {
    if (state.chat.id === chat) state.grill = { ...state.grill, asked: { ...state.grill.asked, [kind]: null }, noSkill: missing ? { kind, skill: missing } : null };
    return render();
  }
  if (state.chat.id !== chat) return;
  state.said = `Asked the AI for the ${kind === "spec" ? "spec" : "tickets"}. The draft opens here for you to edit; nothing is published until you OK it.`;
  render();
}

/** The project a draft of this chat publishes to: the one the chat was started in, else the one picked. */
const draftProject = () => state.grill.project ?? (currentProject() ? { name: currentProject().name, repo: currentProject().repo } : null);

/** Opens a draft the AI wrote, to edit, as a new one: `{ at, spec }` or `{ at, tickets }`, as `G.draftOf` gives it. */
function openDraft(kind, draft) {
  if (draft.error) {
    state.said = `${draft.error} Ask again, or answer in the chat.`;
    return;
  }
  // A draft publishes to the project picked when it opened, whatever is picked by the OK.
  const project = draftProject();
  const { [kind]: _, ...kept } = state.grill.kept;
  state.grill = {
    ...closeDraft(state.grill),
    kept,
    ask: null,
    draft: kind === "spec"
      ? { kind, project, title: draft.spec.title, body: draft.spec.body, from: draft.at, busy: false, error: null }
      : { kind, project, from: draft.at, tickets: draft.tickets, typed: {}, published: {}, linked: [], queued: [], busy: false, error: null },
  };
}

/** The grilling with the draft open closed, kept with the user's edits. */
function closeDraft(grill) {
  const draft = grill.draft;
  return draft ? { ...grill, draft: null, kept: { ...grill.kept, [draft.kind]: { ...draft, busy: false, error: null } } } : grill;
}

/** The draft of a kind as the user left it, open or closed; for the spec, once published, the text published. */
function workingDraft(kind) {
  const draft = state.grill.draft?.kind === kind ? state.grill.draft : state.grill.kept[kind];
  if (draft) return draft;
  const spec = state.grill.spec;
  if (kind !== "spec" || !spec) return null;
  const project = draftProject()?.repo === spec.repo ? draftProject() : { name: spec.repo.split("/")[1], repo: spec.repo };
  return { kind, project, title: spec.title, body: spec.body, from: spec.from, number: spec.number, busy: false, error: null };
}

/** Whether a draft of this kind has been published, even in part: the spec, or any of the tickets. */
function published(kind) {
  if (kind === "spec") return state.grill.spec !== null;
  return Object.keys(workingDraft("tickets")?.published ?? {}).length > 0;
}

/** The AI's new draft, after a publish: the user is asked whether it updates what was published, or is a new one. */
function askAbout(kind, at) {
  state.grill = { ...closeDraft(state.grill), ask: { kind, at } };
}

/** The user's answer to `askAbout`: `update`, `new`, or `later`, which leaves the draft as it was. */
function answerAsk(how) {
  const ask = state.grill.ask;
  if (!ask) return;
  const draft = G.draftOf(state.chat.events, ask.kind, ask.at);
  if (how === "later" || !draft || draft.error) {
    state.grill = { ...state.grill, ask: null };
    if (draft?.error) state.said = `${draft.error} Ask again, or answer in the chat.`;
    return;
  }
  if (how === "new") return openDraft(ask.kind, draft);
  const working = workingDraft(ask.kind);
  const { [ask.kind]: _, ...kept } = state.grill.kept;
  const updated = ask.kind === "spec"
    ? { ...working, number: state.grill.spec.number, title: draft.spec.title, body: draft.spec.body, from: draft.at, busy: false, error: null }
    : { ...working, tickets: K.ticketsUpdatedFrom(working, draft.tickets), from: draft.at, typed: {}, busy: false, error: null };
  state.grill = { ...closeDraft(state.grill), kept, ask: null, draft: updated };
}

/**
 * Opens a draft again: the one the user left, with their edits, or, for the spec once published, the text published;
 * else the AI's latest. When the AI has written one since a publish, the user is asked what it is first.
 */
function reopenDraft(kind) {
  const latest = G.draftOf(state.chat.events, kind);
  const working = workingDraft(kind);
  if (published(kind) && latest && !latest.error && latest.at > (working?.from ?? -1)) return askAbout(kind, latest.at);
  if (working) {
    const { [kind]: _, ...rest } = state.grill.kept;
    state.grill = { ...closeDraft(state.grill), kept: rest, draft: { ...working, busy: false } };
  } else if (latest) openDraft(kind, latest);
}

/** What stops the tickets draft being published, in words. */
function draftProblems(draft) {
  if (draft.kind === "spec") return draft.title.trim() === "" ? ["The spec has no title."] : [];
  const typed = Object.entries(draft.typed).flatMap(([key, each]) => (each.error ? [`Ticket ${draft.tickets.findIndex((t) => t.key === key) + 1}: ${each.error}`] : []));
  return [...typed, ...G.ticketProblems(draft.tickets)];
}

/** The user's OK: the draft published to GitHub, or what was published updated, and the tickets queued in order. Only from their press. */
async function publishDraft() {
  const draft = state.grill.draft;
  if (!draft || draft.busy) return;
  const project = draft.project ?? draftProject();
  if (!project) {
    state.said = "Pick the project to publish to first.";
    return render();
  }
  const problems = draftProblems(draft);
  if (problems.length > 0) {
    state.grill = { ...state.grill, draft: { ...draft, error: problems.join(" ") } };
    return render();
  }
  if (!hasWork(draft)) return;
  state.grill = { ...state.grill, draft: { ...draft, project, busy: true, error: null } };
  render();
  if (draft.kind === "spec") await publishSpec(project);
  else await publishTickets(project);
}

/** Whether OK'ing the draft has anything to do: something to make, or edits to what was published. */
function hasWork(draft) {
  if (draft.kind === "tickets") return !K.ticketWork(draft).done;
  const spec = state.grill.spec;
  if (!draft.number || spec?.number !== draft.number) return true;
  return draft.title.trim() !== spec.title || draft.body !== spec.body;
}

/** Whether the draft open is still the one being published, in the chat it was published from. */
const stillPublishing = (chat, kind) => state.chat.id === chat && state.grill.draft?.kind === kind && state.grill.draft.busy;

/** How far publishing got: shown in the draft, if it is still open, and kept in the chat's note, before going on. */
async function publishedSoFar(chat, draft, change = (kept) => kept) {
  if (stillPublishing(chat, draft.kind)) state.grill = { ...state.grill, draft: { ...draft, busy: true } };
  refresh();
  await keepChat(chat, (kept) => change({ ...kept, drafts: { ...kept.drafts, [draft.kind]: keptDraft(draft) } }));
}

/** Publishing stopped, or finished: the draft shows where it got to, and why it stopped. */
function publishEnded(chat, draft, error = null) {
  if (!stillPublishing(chat, draft.kind)) return;
  state.grill = { ...state.grill, draft: { ...draft, busy: false, error } };
  render();
}

/** The spec: made on GitHub, or, once published, that issue updated; never made twice. */
async function publishSpec(project) {
  const chat = state.chat.id;
  const draft = state.grill.draft;
  const where = B.where(project.repo);
  const title = draft.title.trim();
  let number = draft.number ?? null;
  const updating = number !== null;
  try {
    needTools("issue_write");
    if (updating) await github("issue_write", { method: "update", ...where, issue_number: number, title, body: draft.body });
    else number = G.createdNumber(await github("issue_write", { method: "create", ...where, title, body: draft.body }));
    if (number === null) throw new Error("GitHub didn't say which issue it made");
  } catch (error) {
    return publishEnded(chat, draft, why(error, updating ? `update #${draft.number}` : "publish the spec"));
  }
  const spec = { number, repo: project.repo, title, body: draft.body, from: draft.from };
  const done = { ...draft, title, number };
  notify("notifications/message", { level: "info", data: { [updating ? "updated" : "published"]: "spec", repo: project.repo, issue: number } });
  state.said = updating ? `Updated the spec, #${number}, in ${project.repo}.` : `Published the spec as #${number} in ${project.repo}. Press To tickets when you're ready.`;
  // Kept, and told to the AI, for the chat it was written in, whether or not it is still beside Workshop.
  if (state.chat.id === chat) state.grill = { ...state.grill, spec };
  await publishedSoFar(chat, done, (kept) => ({ ...kept, spec }));
  publishEnded(chat, done);
  if (state.chat.id === chat) tellChat(updating ? "spec-updated" : "spec", [number]);
  render();
  if (state.project === project.name) void loadBoard();
}

/**
 * The tickets, in order: each made on GitHub with `ready-for-agent` (and the spec as its parent), or, once published,
 * updated where edited; then their blocked-by links; then those not yet queued, queued in that order. How far it got is
 * kept after each issue is made, so a failure, or Workshop closing, loses nothing: OK again carries on from there,
 * making nothing twice.
 */
async function publishTickets(project) {
  const chat = state.chat.id;
  let draft = state.grill.draft;
  const where = B.where(project.repo);
  // The spec is the tickets' parent only in its own repository.
  const spec = state.grill.spec?.repo === project.repo ? state.grill.spec : null;
  const made = [];
  const numberOf = (ref) => (typeof ref === "number" ? ref : draft.published[ref]?.number ?? null);
  const list = () => draft.tickets.filter((ticket) => draft.published[ticket.key]).map((ticket) => `#${draft.published[ticket.key].number}`).join(", ");
  const step = async (what, work) => {
    try {
      await work();
      return true;
    } catch (error) {
      const so = list() ? ` Published so far: ${list()}; OK again carries on from there, making none of them again.` : "";
      publishEnded(chat, draft, `${why(error, what)}${so}`);
      return false;
    }
  };
  const asPublished = (ticket, number) => ({ ...draft.published, [ticket.key]: { number, title: ticket.title.trim(), body: ticket.body } });
  const work = K.ticketWork(draft);
  if (!(await step("publish the tickets", () => needTools("issue_write", ...(work.links.length ? ["issue_dependency_write"] : []))))) return;
  for (const ticket of work.make) {
    const ok = await step(`publish “${ticket.title.trim()}”`, async () => {
      const value = await github("issue_write", { method: "create", ...where, title: ticket.title.trim(), body: ticket.body, labels: [B.READY_LABEL], ...(spec ? { parent_issue_number: spec.number } : {}) });
      const number = G.createdNumber(value);
      if (number === null) throw new Error("GitHub didn't say which issue it made");
      made.push(number);
      draft = { ...draft, published: asPublished(ticket, number) };
    });
    if (!ok) return;
    // Written after each issue is made, before the next.
    await publishedSoFar(chat, draft);
  }
  for (const ticket of work.update) {
    const number = draft.published[ticket.key].number;
    const ok = await step(`update #${number}`, async () => {
      await github("issue_write", { method: "update", ...where, issue_number: number, title: ticket.title.trim(), body: ticket.body });
      draft = { ...draft, published: asPublished(ticket, number) };
    });
    if (!ok) return;
    await publishedSoFar(chat, draft);
  }
  for (const { ticket, ref } of K.ticketWork(draft).links) {
    const issue = numberOf(ticket.key);
    const related = numberOf(ref);
    const ok = await step(`link #${issue} as blocked by #${related}`, async () => {
      await github("issue_dependency_write", { method: "add", type: "blocked_by", ...where, issue_number: issue, related_issue_number: related });
      draft = { ...draft, linked: [...draft.linked, K.linkId(issue, related)] };
    });
    if (!ok) return;
    await publishedSoFar(chat, draft);
  }
  const toQueue = K.ticketWork(draft).queue;
  if (toQueue.length > 0) {
    // Queued through the project picked; when another has been picked since, they are published, and queued by OK again.
    if (state.project !== project.name) {
      return publishEnded(chat, draft, `Published ${list()} in ${project.repo}, but not queued: pick ${project.name} again, then OK again to queue them.`);
    }
    const adding = toQueue.filter((number) => !state.queue.tickets.some((each) => each.issue === number));
    if (adding.length > 0 && !(await changeQueue({ action: "add", issues: adding }, "queue the tickets"))) {
      return publishEnded(chat, draft, `${state.said} The tickets are on GitHub (${list()}); OK again queues them.`);
    }
    draft = { ...draft, queued: [...draft.queued, ...toQueue] };
    await publishedSoFar(chat, draft);
  }
  notify("notifications/message", { level: "info", data: { published: "tickets", repo: project.repo, issues: draft.tickets.map((ticket) => draft.published[ticket.key].number), made } });
  state.said = made.length > 0 ? `Published ${made.map((n) => `#${n}`).join(", ")} and queued them in that order.` : `Updated the tickets on GitHub.`;
  publishEnded(chat, draft);
  if (state.chat.id === chat && made.length > 0) tellChat("tickets", made);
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
  // Whatever the user did to the grilling beside Workshop is kept, once they pause.
  keepSoon();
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
    ${finishedTop()}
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

/**
 * The live run, at the top of the Queue and in Runs: where it is; its ticket, with what it is doing and how far along,
 * tapped to unfold its plan, and Open chat; its last step when the engine says nothing of what it is doing; and Stop.
 */
function liveRunBox(run) {
  const doing = run.status === "running" ? run.doing ?? null : null;
  const number = run.status === "running" ? run.current ?? doing?.issue ?? null : null;
  const read = state.liveWhole?.runId === run.runId ? state.liveWhole : null;
  const ticket = number === null ? null : list(read?.run?.tickets).find((each) => each.issue === number) ?? null;
  const title = ticket?.title ?? issueOf(number)?.title ?? "";
  const line = B.doingText(doing);
  // What the run does for no ticket (a project chat's merge, the full check, the push) goes on a line of its own.
  const ticketLine = number !== null && doing?.issue === number ? line : "";
  const runLine = ticketLine ? "" : line;
  const step = !line && state.runs.step?.runId === run.runId ? state.runs.step.text : "";
  const stoppable = run.stopping === null || run.stopping === undefined;
  const key = liveKey(run.runId, number);
  const planned = number !== null && (B.hasPlan(ticket) || Boolean(doing?.steps && doing.issue === number));
  const open = planned && state.unfolded.has(key);
  const chat = number === null ? null : ticket?.sessionId ?? pickedChats.get(`${run.runId} ${number}`) ?? null;
  const inside = `<span class="name"><span class="number">#${number}</span> ${escape(title)}</span>${ticketLine ? `<span class="doing">${escape(ticketLine)}</span>` : ""}`;
  const now =
    number === null
      ? ""
      : `<div class="now">
          ${planned ? `<button type="button" class="ticket-now" data-fold="${escape(key)}" aria-expanded="${open}">${inside}</button>` : `<p class="ticket-now">${inside}</p>`}
          ${open ? planList(ticket, doing, true, read?.failed) : ""}
        </div>`;
  return `<div class="live" role="group" aria-label="Live run">
    <b class="state">${escape(B.runState(number === null ? run : { ...run, current: null }))}</b>
    <span class="quiet">${escape(B.runCounts(run))}${run.cost !== null && run.cost !== undefined ? ` · ${escape(B.money(run.cost))}` : ""}</span>
    ${now}
    ${runLine ? `<p class="doing">${escape(runLine)}</p>` : ""}
    ${step ? `<p class="step">${escape(step)}</p>` : ""}
    <div class="actions">
      ${chat ? `<button type="button" data-session="${escape(chat)}" data-issue="${number}">Open chat</button>` : ""}
      ${run.status === "running" && stoppable ? `<button type="button" data-stop="after_ticket" data-run-id="${escape(run.runId)}"${state.stopping ? " disabled" : ""}>Stop after this ticket</button>` : ""}
      ${run.stopping !== "now" ? `<button type="button" data-stop="now" data-run-id="${escape(run.runId)}"${state.stopping ? " disabled" : ""}>Stop now</button>` : ""}
    </div>
  </div>
  <p class="quiet carries">Carries on if you close Workshop.</p>`;
}

/**
 * The Run finished card at the top of the Queue: the newest run finished since the user dismissed it, in full, and the
 * rest one line each, each opening its run. Nothing until the note saying what was dismissed has been read.
 */
function finishedTop() {
  if (!state.finished.noteRead) return "";
  const { newest, rest } = finishedShown();
  if (!newest) return "";
  const read = state.finished.runs[newest.runId];
  // The summary is newer than the run read whole; the whole has the tickets and facts.
  const run = read?.run ? { ...read.run, ...newest } : newest;
  const more = rest.length
    ? `<ul class="finished-more" aria-label="Also finished">${rest.map((each) => `<li><button type="button" class="open" data-run-card="${escape(each.runId)}"><b>${escape(F.heading(each))}</b> <span class="quiet">${escape(when(each.endedAt))}</span></button></li>`).join("")}</ul>`
    : "";
  return runCard(run, { top: true, reading: !read, error: read?.error ?? null, more });
}

/**
 * A finished run's card: its heading, plainly different as it came out; how long and what it cost; What it did, a line
 * for each ticket merged, tapped to open its chat, with the tests and the commit; and What to do now, only what applies,
 * in order, done steps ticked off in place, or "Nothing needs you." `top` is the Queue's, with Dismiss.
 */
function runCard(run, { top = false, reading = false, error = null, more = "" } = {}) {
  const how = F.outcome(run);
  const spent = [F.took(run), run.cost !== null && run.cost !== undefined ? B.money(run.cost) : ""].filter(Boolean).join(" · ");
  const did = F.didLines(run);
  const tests = F.hasEnded(run) ? F.testsOf(run) : null;
  const project = state.projects.find((each) => each.name === run.project) ?? null;
  const steps = F.steps(run, { app: project?.app ?? null, done: doneOf(run.runId), retried: state.finished.retried.has(run.runId) });
  const nothingWhy = how === "nothing" && run.end?.reason ? `<p class="why">${escape(run.end.reason)}</p>` : "";
  // Only the summary so far: its tickets and facts are still being read, or couldn't be (said above).
  const unread = !Array.isArray(run.tickets);
  const whatItDid = unread
    ? reading ? `<p class="quiet">Reading what it did…</p>` : ""
    : did.length === 0
      ? `<p class="quiet">No ticket merged.</p>`
      : `<ul class="did">${did
          .map((line) => `<li>${line.sessionId ? `<button type="button" class="open" data-session="${escape(line.sessionId)}" data-issue="${line.issue}"><span class="number">#${line.issue}</span> ${escape(line.text)}</button>` : `<span><span class="number">#${line.issue}</span> ${escape(line.text)}</span>`}${top ? "" : ticketPlan(run, line.ticket)}</li>`)
          .join("")}</ul>`;
  const facts = [
    tests ? `<span class="tests">Tests: ${tests.passed} passed, ${tests.skipped} skipped${tests.failed ? `, ${tests.failed} failed` : ""}</span>` : "",
    run.pushedUrl ? `<a href="${escape(run.pushedUrl)}" data-link="${escape(run.pushedUrl)}" target="_blank" rel="noopener" class="commit">See the commit</a>` : "",
  ].filter(Boolean);
  const todo = unread ? "" : steps.length === 0 ? `<p class="nothing">Nothing needs you.</p>` : `<ol class="todo">${steps.map((step) => stepItem(run, project, step)).join("")}</ol>`;
  return `<section class="finished ${how}" role="group" aria-label="Run finished">
    <div class="finished-head"><h3>${escape(F.heading(run))}</h3>${top && F.hasEnded(run) ? `<button type="button" id="dismiss-finished">Dismiss</button>` : ""}</div>
    ${spent ? `<p class="quiet spent">${escape(spent)}</p>` : ""}
    ${nothingWhy}
    ${error ? `<p class="message">${escape(error)}</p>` : ""}
    <h4>What it did</h4>
    ${whatItDid}
    ${facts.length ? `<p class="did-facts">${facts.join(" · ")}</p>` : ""}
    <h4>What to do now</h4>
    ${todo}
    ${run.parentsUnread ? `<p class="quiet">Workshop can't tell whether a spec is done: ${escape(run.parentsUnread)}</p>` : ""}
    ${more}
  </section>`;
}

/** One step of What to do now: its words, why, and its button; ticked off once done. */
function stepItem(run, project, step) {
  const id = escape(run.runId);
  const busy = (key) => (state.finished.busy.has(key) ? " disabled" : "");
  const repo = project?.repo ?? state.board.repo;
  let words = escape(step.text);
  let action = "";
  let below = "";
  if (step.action === "retry") action = `<button type="button" data-retry="${id}"${busy(`retry ${run.runId}`)}>${state.finished.busy.has(`retry ${run.runId}`) ? "Trying…" : "Try again"}</button>`;
  if (step.action === "issue") {
    words = `<span class="number">#${step.issue}</span> ${escape(step.title)} ${escape(step.text)}`;
    if (repo) {
      const url = K.issueUrl(repo, step.issue);
      action = `<a href="${escape(url)}" data-link="${escape(url)}" data-step-done="${escape(step.key)}" data-run-id="${id}" target="_blank" rel="noopener">Open the issue</a>`;
    }
  }
  if (step.action === "which") {
    const open = state.finished.which.has(run.runId);
    action = `<button type="button" data-which="${id}" aria-expanded="${open}">See which</button>`;
    if (open) {
      const lines = F.skippedLines(run.fullCheck?.output);
      below = lines.length ? `<pre class="skipped">${escape(lines.join("\n"))}</pre>` : `<p class="quiet">The check's output doesn't name them. Run the full check to see which.</p>`;
    }
  }
  if (step.action === "update") action = `<button type="button" data-show-app="details" data-run-id="${id}">Update</button>`;
  if (step.action === "open") action = `<button type="button" data-show-app="open">Open</button>`;
  if (step.action === "close") {
    if (repo) words = `Close the spec, ${issueLink(repo, step.issue)}${step.title ? ` <span class="quiet">${escape(step.title)}</span>` : ""}, as all its tickets are done`;
    action = step.done ? "" : `<button type="button" data-close-spec="${step.issue}" data-run-id="${id}"${busy(`close ${run.runId} ${step.issue}`)}>Close it</button>`;
  }
  return `<li class="todo-step${step.done ? " done" : ""}${step.going ? " going" : ""}" data-step="${escape(step.key)}">${step.done ? `<span class="mark" aria-hidden="true">✓</span><span class="visually-hidden">Done: </span>` : ""}<span class="words">${words}</span>${action ? ` <span class="step-action">${action}</span>` : ""}${below}</li>`;
}

/**
 * A ticket's plan, unfolded: each step done, going or to come, then Checking and Merging. `live`, while its run is on
 * it; an ended ticket's steps not done are just that.
 */
function planList(ticket, doing, live, failed = false) {
  if (!B.hasPlan(ticket)) return `<p class="quiet plan-note">${failed ? "Workshop couldn't read the plan. It tries again as the run moves on." : "Reading the plan…"}</p>`;
  const words = { done: "Done", going: "Now", todo: live ? "To come" : "Not done" };
  const marks = { done: "✓", going: "▸", todo: "○" };
  return `<ol class="plan">${B.planSteps(ticket, doing)
    .map((step) => `<li class="${step.state}"><span class="mark" aria-hidden="true">${marks[step.state]}</span><span class="visually-hidden">${words[step.state]}: </span>${escape(step.text)}</li>`)
    .join("")}</ol>`;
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

/** A run's ticket's plan, folded until tapped, with how many of its steps were done; nothing for a ticket with none. */
function ticketPlan(run, ticket) {
  if (!B.hasPlan(ticket)) return "";
  const key = `${run.runId} ${ticket.issue}`;
  const open = state.unfolded.has(key);
  const live = B.isLive(run) && ["working", "checking"].includes(ticket.status);
  // The run's `doing` from its summary, newer than the run read whole.
  const doing = live ? state.runs.list.find((each) => each.runId === run.runId)?.doing ?? run.doing ?? null : null;
  const entries = ticket.plan.entries;
  const done = entries.filter((entry) => entry.status === "completed").length;
  return `<button type="button" class="fold" data-fold="${escape(key)}" aria-expanded="${open}">Plan · ${done} of ${entries.length} done</button>
    ${open ? planList(ticket, doing, live) : ""}`;
}

function runDetails(opened) {
  if (opened.loading) return `<p class="quiet">Reading the run…</p>`;
  if (!opened.run) return `<p class="message">${escape(opened.error ?? "Workshop couldn't read the run.")}</p>`;
  const run = opened.run;
  const slowest = run.checkTime?.slowest ?? [];
  const below = `${slowest.length ? `<h3>Slowest checks</h3><ol class="slowest">${slowest.map((check) => `<li><code>${escape(check.command)}</code> <span class="quiet">${escape(B.duration(check.seconds))}, ${escape(check.kind)}${check.issues?.length ? ` for ${check.issues.map((n) => `#${n}`).join(", ")}` : ""}${check.passed ? "" : ", failed"}</span></li>`).join("")}</ol>` : ""}
    ${run.flaky?.length ? `<h3>Flaky tests in this run</h3><ul class="flaky">${run.flaky.map((test) => `<li><code>${escape(test.test)}</code> <span class="quiet">${test.issue === null ? "in the full check" : `in #${test.issue}`}</span></li>`).join("")}</ul>` : ""}`;
  // A finished run, or one whose push is being tried again, is its Run finished card, as at the top of the Queue.
  if (F.hasEnded(run) || state.finished.retrying.has(run.runId)) {
    return `${opened.error ? `<p class="message">${escape(opened.error)}</p>` : ""}
      <p class="quiet">${escape(run.startedBy === "schedule" ? "Scheduled" : "Run now")}, ${escape(when(run.queuedAt))} · <span class="check-time">${escape(B.checkTimeText(run.checkTime))}</span></p>
      ${runCard(run)}
      ${below}`;
  }
  const groups = B.ticketsByOutcome(run.tickets);
  const tickets = (title, list) =>
    list.length === 0
      ? ""
      : `<h3>${title}</h3><ul class="run-tickets">${list
          .map(
            (ticket) => `<li><button type="button" class="open" data-session="${escape(ticket.sessionId)}" data-issue="${ticket.issue}"><span class="number">#${ticket.issue}</span> ${escape(ticket.title)}</button>
              ${ticket.reason ? `<div class="why">${escape(ticket.reason)}</div>` : ""}
              <span class="quiet">${escape([ticket.status.replace("_", " "), B.money(ticket.cost), `${ticket.checks} check${ticket.checks === 1 ? "" : "s"}, ${B.duration(ticket.checkSeconds)}`].filter(Boolean).join(" · "))}</span>
              ${ticketPlan(run, ticket)}</li>`,
          )
          .join("")}</ul>`;
  return `${opened.error ? `<p class="message">${escape(opened.error)}</p>` : ""}
    <p><b class="state">${escape(B.runState(run))}</b> <span class="quiet">${escape(run.startedBy === "schedule" ? "Scheduled" : "Run now")}, ${escape(when(run.queuedAt))}</span></p>
    ${B.isLive(run) && state.runs.step?.runId === run.runId ? `<p class="step">${escape(state.runs.step.text)}</p>` : ""}
    <dl class="facts">
      <dt>Tickets</dt><dd>${escape(B.runCounts(run))}</dd>
      <dt>Cost</dt><dd>${run.cost === null || run.cost === undefined ? "Not reported" : escape(B.money(run.cost))}</dd>
      <dt>Check time</dt><dd class="check-time">${escape(B.checkTimeText(run.checkTime))}</dd>
    </dl>
    ${tickets("Merged", groups.merged)}${tickets("Held back", groups.heldBack)}${tickets("Failed", groups.failed)}${tickets("Other", groups.other)}
    ${below}`;
}

/** How many questions are open in the chat beside Workshop, for the Grilling tab. */
function openQuestions() {
  if (state.chat.id === null || state.chat.loading) return "";
  const grilling = readGrilling();
  const open = summaryUp(grilling) ? 0 : grilling.open.length;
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
  // While a draft asked for has questions of its own (the skill's), it is being written: their answers don't bring
  // the summary back, and it returns once the draft has come.
  const draftKind = draftAskedWithQuestions(grilling);
  // With no question up, the AI's summary, where the questions were: the card comes back after any it asks later.
  const summary = card || draftKind ? null : summaryUp(grilling);
  const wrapping = G.wrappingUp(state.chat.events);
  // What the AI is writing now, with no draft asked for: questions, the summary, or an answer to a change asked for.
  const working = grilling.preparing && state.grill.asked.spec === null && state.grill.asked.tickets === null;
  const status = (words) => `<p class="preparing" role="status">${words}</p>`;
  const preparing = !working ? ""
    : grilling.waiting.length > 0 ? status(`Preparing the questions: ${grilling.waiting.length} so far…`)
    : card ? ""
    : wrapping ? status("Summing up what you agreed…")
    : summary ? status("The AI is answering. A new summary it writes replaces this one.")
    : status("Preparing the questions…");
  // Before the summary, Wrap up asks for it now; Write spec and To tickets are on the summary's card.
  const drafting = state.grill.asked.spec !== null || state.grill.asked.tickets !== null;
  const wrapButton = summary || draftKind ? "" : `<button type="button" id="wrap-up" class="quiet-button"${state.grill.posting || wrapping || drafting ? " disabled" : ""}>${wrapping ? "Wrapping up…" : "Wrap up"}</button>`;
  const empty = grilling.cards.length === 0
    ? "No question yet. The AI asks them in the chat beside Workshop, a round at a time, and they come here together."
    : "Nothing open. The AI asks the next round in the chat, or sums up what you agreed when it thinks the grilling is done.";
  const emptyCard = `<div class="empty-card"><p class="quiet">${empty} Wrap up asks for the summary now, or go straight to a step.</p><div class="actions">${stepButtons()}</div></div>`;
  const steps = `<div class="actions steps">
      ${wrapButton}
      ${state.grill.spec ? `<span class="quiet">Spec: ${issueLink(state.grill.spec.repo, state.grill.spec.number, `${state.grill.spec.repo}#${state.grill.spec.number}`)} ${escape(state.grill.spec.title)}</span>` : ""}
      ${["spec", "tickets"].filter((kind) => !state.grill.draft && (workingDraft(kind) || G.draftOf(state.chat.events, kind))).map((kind) => `<button type="button" data-open-draft="${kind}">The ${kind === "spec" ? "spec" : "tickets"} draft</button>`).join("")}
    </div>`;
  return `${state.chat.error ? `<p class="message">${escape(state.chat.error)}</p>` : ""}
    ${keepLine()}
    <div class="grill">
      <div class="current">${card && preparing ? preparing : ""}${noSkillCard()}${card ? choiceCard(card, grilling) : summary ? summaryCard(summary, preparing) : grilling.round.length > 0 ? roundDone(grilling, preparing) : draftKind ? draftingCard(draftKind, grilling) : preparing || emptyCard}
        ${steps}
      </div>
      ${state.compact ? `<button type="button" id="decided-sheet" class="decided-button">Decided (${decided.length})</button>` : `<aside class="decided" aria-label="Decided">${list}</aside>`}
    </div>
    ${state.compact && state.grill.decidedOpen ? `<section class="sheet decided" role="dialog" aria-label="Decided">${list}<button type="button" id="close-decided" class="cancel">Close</button></section>` : ""}
    ${state.grill.ask ? askPanel(state.grill.ask) : state.grill.draft ? draftPanel(state.grill.draft) : ""}`;
}

/**
 * The draft asked for whose turn has shown Choice cards since the ask (the skill's questions), `spec` or `tickets`,
 * or `null`: until the draft comes, it is what the AI is doing, in the summary's place.
 */
function draftAskedWithQuestions(grilling) {
  for (const kind of ["spec", "tickets"]) {
    const asked = state.grill.asked[kind];
    if (asked !== null && grilling.cards.some((each) => each.at >= asked)) return kind;
  }
  return null;
}

/** The draft being written once its questions are answered: the step buttons stay, to ask again. */
function draftingCard(kind, grilling) {
  const name = kind === "spec" ? "the spec" : "the tickets";
  const words = grilling.waiting.length > 0
    ? `Preparing the questions: ${grilling.waiting.length} so far…`
    : `The AI is writing ${name}. Its draft opens here to edit once written; any more questions it has come here first.`;
  return `<div class="empty-card drafting"><p class="preparing" role="status">${words}</p><div class="actions">${stepButtons()}</div></div>`;
}

/** A chat not given the skill Write spec or To tickets runs: which is missing, and going on without it. */
function noSkillCard() {
  const missing = state.grill.noSkill;
  if (!missing) return "";
  const step = missing.kind === "spec" ? "the spec" : "the tickets";
  return `<section class="choice no-skill" aria-label="Skill missing">
    <p>This chat wasn't given the <code>${escape(missing.skill)}</code> skill, so Workshop sent nothing. Add it to your library to use it in your next chat, or go on without it: Workshop asks for ${step} in its own words.</p>
    <div class="actions"><button type="button" id="without-skill" class="primary">Go on without it</button><button type="button" id="dismiss-no-skill">Not now</button></div>
  </section>`;
}

/** Write spec and To tickets, which ask the AI for a draft: on the summary's card, or with nothing open and no summary. */
function stepButtons() {
  const { posting, asked } = state.grill;
  return `<button type="button" id="write-spec" class="primary"${posting ? " disabled" : ""}>${asked.spec !== null ? "Writing the spec…" : "Write spec"}</button>
    <button type="button" id="cut-tickets"${posting ? " disabled" : ""}>${asked.tickets !== null ? "Cutting tickets…" : "To tickets"}</button>`;
}

/**
 * The summary the AI ended the grilling with, as a card where the questions were: a row for each topic agreed, then
 * what it assumed, then Write spec and To tickets. One that can't be read is shown as the AI wrote it. On a wide screen
 * a box asks for a change in the chat; on a phone the shell's chat bar is that box.
 */
function summaryCard(summary, preparing) {
  const rows = summary.error
    ? `<p class="message">${escape(summary.error)} Here it is as the AI wrote it.</p><div class="text plain-summary">${escape(summary.text)}</div>`
    : summary.agreed.length > 0
      ? `<dl class="agreed">${summary.agreed.map((row) => `<div class="row">${row.topic ? `<dt>${escape(row.topic)}</dt>` : ""}<dd>${escape(row.text)}</dd></div>`).join("")}</dl>`
      : "";
  const assumed = !summary.error && summary.assumed.length > 0
    ? `<section class="assumed" aria-label="I assumed"><h3>I assumed</h3><ul>${summary.assumed.map((each) => `<li>${escape(each)}</li>`).join("")}</ul></section>`
    : "";
  const change = state.compact
    ? `<p class="quiet">To change it, say so in the chat bar below: a new summary replaces this one.</p>`
    : `<label class="field change">Ask for a change <textarea id="summary-change" rows="2">${escape(state.grill.change)}</textarea></label>
      <div class="actions"><button type="button" id="send-change"${state.grill.posting || state.grill.change.trim() === "" ? " disabled" : ""}>Send</button></div>`;
  return `${preparing}<section class="choice summary" aria-label="Summary">
    <h2 class="question">What you agreed</h2>
    ${rows}
    ${assumed}
    <div class="actions summary-actions">${stepButtons()}</div>
    ${change}
  </section>`;
}

/** Why drafts won't be kept, when they won't (A9). */
const keepLine = () => `<div class="keep-line">${keepProblemText()}</div>`;
const keepProblemText = () => (state.keepProblem ? `<p class="message">${escape(state.keepProblem)}</p>` : "");

/** A link to an issue on GitHub, opened through the host (`ui/open-link`, S5). */
function issueLink(repo, number, words = `#${number}`) {
  const url = K.issueUrl(repo, number);
  return `<a href="${escape(url)}" data-link="${escape(url)}" target="_blank" rel="noopener">${escape(words)}</a>`;
}

/** The AI wrote a new draft after a publish: does it update what was published, or is it a new one? */
function askPanel(ask) {
  const spec = ask.kind === "spec";
  const working = workingDraft(ask.kind);
  const numbers = spec ? [state.grill.spec.number] : working.tickets.filter((ticket) => working.published[ticket.key]).map((ticket) => working.published[ticket.key].number);
  const list = numbers.map((n) => `#${n}`).join(", ");
  const title = spec ? "New spec draft" : "New tickets draft";
  const question = spec
    ? `The AI wrote a new spec draft. The spec is published as ${list}. Does the new draft update ${list}, or is it a new spec?`
    : `The AI wrote new tickets. ${list} ${numbers.length === 1 ? "is" : "are"} published already. Do the new ones update ${numbers.length === 1 ? "it" : "those"}, in order, and add any more, or are they all new tickets?`;
  return `<section class="panel issue draft" role="dialog" aria-label="${title}">
    <div class="panel-head"><h2>${title}</h2></div>
    <p>${escape(question)}</p>
    <div class="actions">
      <button type="button" class="primary" data-ask="update">${spec ? `It updates ${escape(list)}` : "They update those"}</button>
      <button type="button" data-ask="new">${spec ? "It's a new spec" : "They're new tickets"}</button>
      <button type="button" data-ask="later" class="cancel">Not now</button>
    </div>
  </section>`;
}

/** What was published from the draft, linked, where the draft was: with To tickets next for the spec. */
function publishedBox(draft) {
  if (draft.kind === "spec") {
    if (!draft.number) return "";
    const repo = draft.project?.repo ?? state.grill.spec?.repo;
    return `<div class="published" role="status"><p><b>Published as ${issueLink(repo, draft.number)}</b> in ${escape(repo)}.${hasWork(draft) ? " OK updates it with your edits; nothing new is made." : ""}</p>
      <div class="actions"><button type="button" id="next-tickets" class="primary">To tickets</button></div></div>`;
  }
  const done = draft.tickets.filter((ticket) => draft.published[ticket.key]);
  if (done.length === 0) return "";
  const work = K.ticketWork(draft);
  const queued = done.every((ticket) => draft.queued.includes(draft.published[ticket.key].number));
  const items = done.map((ticket) => {
    const number = draft.published[ticket.key].number;
    return `<li>${issueLink(draft.project.repo, number)} ${escape(draft.published[ticket.key].title)}${draft.queued.includes(number) ? ` <span class="quiet">queued</span>` : ""}</li>`;
  }).join("");
  const head = work.make.length > 0
    ? `Published so far: ${done.length} of ${draft.tickets.length}. OK carries on from there, making none of them again.`
    : queued ? `Published as ${done.map((ticket) => `#${draft.published[ticket.key].number}`).join(", ")}, and queued in that order.` : `Published as ${done.map((ticket) => `#${draft.published[ticket.key].number}`).join(", ")}, not all queued yet: OK queues them.`;
  return `<div class="published" role="status"><p><b>${escape(head)}</b></p><ul class="published-list">${items}</ul>${work.update.length ? `<p class="quiet">OK updates those you edited; nothing is made again.</p>` : ""}</div>`;
}

/** With no chat beside Workshop: what to grill, and Start grilling. */
function grillStart() {
  const project = currentProject();
  if (!project) return `<p class="quiet">Pick or add a project to grill a feature for it.</p>`;
  return `<section class="panel start-grill" aria-label="Start grilling">
    <h2>Grill a feature for ${escape(project.repo)}</h2>
    <p class="quiet">A chat beside Workshop asks you its questions in rounds, one card at a time here, and keeps what you decide. Or open one of Workshop's chats beside it to carry on.</p>
    ${keepLine()}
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

/** The round answered, waiting to go: while the AI still writes, or when sending failed, with Send the answers. */
function roundDone(grilling, preparing) {
  const count = grilling.round.length;
  return `${preparing}<section class="choice round-done" aria-label="Round answered">
    ${roundNav(grilling, null)}
    <p>${count === 1 ? "The question is answered" : `All ${count} questions are answered`}, and not sent yet.${grilling.preparing ? " The AI is still writing: the questions it adds join this round." : ""}</p>
    <div class="actions"><button type="button" id="send-round" class="primary"${state.grill.posting || grilling.preparing ? " disabled" : ""}>Send the answers</button></div>
  </section>`;
}

/** The round's cards, each one tap away: answered ones marked, the one up now current. */
function roundNav(grilling, card) {
  if (grilling.round.length < 2) return "";
  const count = grilling.round.length;
  const buttons = grilling.round.map((id, at) => {
    const held = grilling.held[id];
    const label = `Question ${at + 1} of ${count}${held ? `, answered: ${held.answer}` : ""}`;
    return `<button type="button" class="step${held ? " answered" : ""}" data-round="${escape(id)}" aria-label="${escape(label)}"${card?.id === id ? ' aria-current="step"' : ""}>${at + 1}</button>`;
  }).join("");
  return `<nav class="round" aria-label="This round">${buttons}</nav>`;
}

/** The question up now, as a large Choice card: the AI's pick ticked already, each option's reason, room for your own answer, Accept and Discuss. */
function choiceCard(card, grilling) {
  const fields = card.fields;
  const reopened = state.grill.reopened === card.id;
  const place = grilling.round.indexOf(card.id);
  const progress = place !== -1 && grilling.round.length > 1
    ? `<div class="progress"><span class="of">${place + 1} of ${grilling.round.length}</span>${place > 0 ? `<button type="button" id="round-back">Back</button>` : ""}</div>${roundNav(grilling, card)}`
    : "";
  const head = `${progress}<h2 class="question">${escape(G.questionOf(fields))}</h2>
    ${reopened ? `<p class="quiet">Decided before: <b>${escape(grilling.answers[card.id]?.answer ?? "")}</b>. Accept sends the new answer.</p>` : ""}
    ${fields.context ? `<div class="text context">${escape(fields.context)}</div>` : ""}`;
  const discussButton = `<button type="button" id="discuss">Discuss</button>`;
  const cancel = reopened ? `<button type="button" id="keep-decision">Keep it</button>` : "";
  if (!G.answersHere(fields)) {
    return `<section class="choice" aria-label="Current question">${head}<p class="quiet">Answer this one in the chat.</p><div class="actions choice-actions">${discussButton}${cancel}</div></section>`;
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
    <div class="actions choice-actions"><button type="button" id="accept" class="primary"${state.grill.posting ? " disabled" : ""}>Accept</button>${discussButton}${cancel}</div>
  </section>`;
}

/** A draft to edit, then OK: nothing is published before the OK; once published, OK updates it. */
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
         // A published ticket stays where it is, with its links: its title and text can still be edited.
         const fixed = (other) => !other || !!draft.published[other.key];
         return `<li data-key="${key}">
           <div class="ticket-head"><input type="text" aria-label="Ticket ${at + 1}'s title" data-ticket-title="${key}" value="${escape(ticket.title)}">
             ${done ? `<span class="quiet">${issueLink(repo, done.number)}</span>` : `<button type="button" data-ticket-up="${key}" aria-label="Move ticket ${at + 1} up"${fixed(draft.tickets[at - 1]) ? " disabled" : ""}>↑</button><button type="button" data-ticket-down="${key}" aria-label="Move ticket ${at + 1} down"${fixed(draft.tickets[at + 1]) ? " disabled" : ""}>↓</button><button type="button" data-ticket-remove="${key}">Remove</button>`}</div>
           <textarea aria-label="Ticket ${at + 1}'s text" data-ticket-body="${key}" rows="4">${escape(ticket.body)}</textarea>
           <label class="blocked">Blocked by <input type="text" data-ticket-blocked="${key}" value="${escape(typed?.text ?? G.blockedByText(ticket, draft.tickets))}"${done ? " disabled" : ""}></label>
         </li>`;
       }).join("")}</ol>
       <div class="actions"><button type="button" id="add-ticket"${draft.busy ? " disabled" : ""}>Add a ticket</button></div>
       <div id="draft-problems">${problemsText(problems)}</div>`;
  const title = draft.kind === "spec" ? "Spec draft" : "Tickets draft";
  const work = hasWork(draft);
  return `<section class="panel issue draft" role="dialog" aria-label="${title}">
    <div class="panel-head"><h2>${title}</h2><button type="button" id="close-draft"${draft.busy ? " disabled" : ""}>Close</button></div>
    ${publishedBox(draft)}
    ${draft.kind === "spec" && draft.number ? "" : `<p class="quiet">Edit it, then OK it. Nothing goes to GitHub${repo ? ` (${escape(repo)})` : ""} until you do.</p>`}
    ${keepLine()}
    ${draft.error ? `<p class="message">${escape(draft.error)}</p>` : ""}
    ${body}
    <div class="actions"><button type="button" id="publish-draft" class="primary"${draft.busy || problems.length || !work ? " disabled" : ""}>${draft.busy ? "Publishing…" : okLabel(draft, work)}</button></div>
  </section>`;
}

/** The OK button's words: publish, update what was published, or nothing left to do. */
function okLabel(draft, work) {
  if (!work) return "Published";
  if (draft.kind === "spec") return draft.number ? `OK, update #${draft.number}` : "OK, publish the spec";
  const todo = K.ticketWork(draft);
  return todo.make.length > 0 || Object.keys(draft.published).length === 0 ? "OK, publish and queue" : "OK, update them";
}

const problemsText = (problems) => problems.map((problem) => `<p class="message">${escape(problem)}</p>`).join("");

/** The draft's problems, and whether it can be OK'd, shown again in place as the user types. */
function showDraftProblems() {
  const draft = state.grill.draft;
  if (!draft) return;
  const problems = draft.kind === "tickets" ? draftProblems(draft) : [];
  const place = $("draft-problems");
  if (place) place.innerHTML = problemsText(problems);
  const ok = $("publish-draft");
  const work = hasWork(draft);
  if (ok) {
    ok.disabled = draft.busy || problems.length > 0 || !work;
    ok.textContent = draft.busy ? "Publishing…" : okLabel(draft, work);
  }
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
  const target = event.target.closest("button, [data-number], a[data-link]");
  if (!target) return;
  if (target.dataset.link) {
    // Links open through the host, which asks the user (S5); a no is theirs to give.
    event.preventDefault();
    if (target.dataset.stepDone) markDone(target.dataset.runId, target.dataset.stepDone);
    return void request("ui/open-link", { url: target.dataset.link }).catch(() => {});
  }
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
  if (target.id === "send-round") return void sendRound();
  if (target.id === "round-back") return goInRound(null);
  if (target.dataset.round) return goInRound(target.dataset.round);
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
  if (target.id === "without-skill") {
    const kind = state.grill.noSkill?.kind;
    if (!kind || state.grill.posting) return;
    return void askForDraft(kind, false);
  }
  if (target.id === "dismiss-no-skill") {
    state.grill = { ...state.grill, noSkill: null };
    state.said = "";
    return render();
  }
  if (target.id === "write-spec") return void askForDraft("spec");
  if (target.id === "cut-tickets") return void askForDraft("tickets");
  if (target.id === "wrap-up") return void wrapUp();
  if (target.id === "send-change") return void sendChange();
  if (target.dataset.openDraft) {
    const kind = target.dataset.openDraft;
    reopenDraft(kind);
    return render();
  }
  if (target.id === "close-draft") {
    // Closed, a draft keeps the user's edits: "The … draft" opens it again as they left it.
    if (!state.grill.draft || state.grill.draft.busy) return;
    state.grill = closeDraft(state.grill);
    return render();
  }
  if (target.dataset.ask) {
    answerAsk(target.dataset.ask);
    return render();
  }
  if (target.id === "next-tickets") {
    state.grill = closeDraft(state.grill);
    return void askForDraft("tickets");
  }
  if (target.id === "add-ticket") {
    const draft = state.grill.draft;
    if (draft?.kind !== "tickets" || draft.busy) return;
    return retypeTickets([...draft.tickets, { key: K.newKey(draft.tickets), title: "", body: "", blockedBy: [] }]);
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
  if (target.dataset.runCard) {
    state.runsOpen = true;
    return void openRun(target.dataset.runCard);
  }
  if (target.id === "dismiss-finished") return void dismissFinished();
  if (target.dataset.retry) return void retryPush(target.dataset.retry);
  if (target.dataset.closeSpec) return void closeSpec(target.dataset.runId, Number(target.dataset.closeSpec));
  if (target.dataset.showApp) {
    if (target.dataset.showApp !== "open") markDone(target.dataset.runId, "app");
    return void showProjectApp(target.dataset.showApp === "open" ? "open" : "details");
  }
  if (target.dataset.which) {
    const runId = target.dataset.which;
    if (!state.finished.which.delete(runId)) {
      state.finished.which.add(runId);
      markDone(runId, "tests");
    }
    return render();
  }
  if (target.dataset.fold) {
    const key = target.dataset.fold;
    if (!state.unfolded.delete(key)) {
      state.unfolded.add(key);
      // Unfolded in the live box, its plan is read afresh.
      if (key.startsWith("live ")) void loadLive();
    }
    return render();
  }
  if (target.dataset.session) return void openChat(target.dataset.session, Number(target.dataset.issue));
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

// On a phone, while the own answer is typed, the card's buttons sit under its box, not floating (style.css). A press on
// one keeps the focus in the box, so the keyboard staying up keeps them where the finger is and the press lands.
$("view").addEventListener("mousedown", (event) => {
  if (state.compact && event.target.closest(".choice-actions") && document.activeElement?.id === "own-answer") event.preventDefault();
});

// The clock's fields, kept as they change, so a redraw keeps them.
$("view").addEventListener("input", (event) => {
  const field = event.target;
  if (field.id === "clock-time" && state.clock) state.clock = { ...state.clock, time: field.value };
  // The grilling's fields: kept as typed, drawn again only once the field is left.
  if (field.id === "idea") {
    state.grill = { ...state.grill, idea: field.value };
    keepIdeaSoon();
    const start = $("start-grill");
    if (start) start.disabled = state.grill.posting || field.value.trim() === "";
  }
  if (field.id === "own-answer" && state.grill.choice) state.grill = { ...state.grill, choice: { ...state.grill.choice, own: field.value } };
  if (field.id === "summary-change") {
    state.grill = { ...state.grill, change: field.value };
    const send = $("send-change");
    if (send) send.disabled = state.grill.posting || field.value.trim() === "";
  }
  const draft = state.grill.draft;
  if (draft?.kind === "spec" && field.id === "draft-title") state.grill = { ...state.grill, draft: { ...draft, title: field.value } };
  if (draft?.kind === "spec" && field.id === "draft-body") state.grill = { ...state.grill, draft: { ...draft, body: field.value } };
  if (field.dataset.ticketTitle) changeTicket(field.dataset.ticketTitle, { title: field.value });
  if (field.dataset.ticketBody) changeTicket(field.dataset.ticketBody, { body: field.value });
  if (field.dataset.ticketBlocked) typeBlockedBy(field.dataset.ticketBlocked, field.value);
  if (draft) {
    showDraftProblems();
    keepSoon();
  }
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
