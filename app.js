// Workshop's page (apps spec 0.10, ADR-0025 "Workshop, the app"). One project at a time, picked at the top, with Add,
// which lists the user's GitHub repositories through the `github` connector and adds one as a project through the
// engine (`aioe/projects.add`). Below, the Issues page: the Queue pinned first (empty until it is built), then a column
// for each triage label but `wontfix`, the issue's cards in each, coloured by milestone, with a milestone filter and
// blocked-by chips. Dragging a card to another column sets its labels at once through the connector, with a few
// seconds' Undo, and logs the move in the app's event log (`notifications/message`). A card opens to the issue's
// body and comments. On a phone the columns are one at a time, swiped, opening on the Queue, and a long press on a
// card moves it with a picker of columns.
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
  if (message.method === "aioe/notifications/projects-changed" && state.abilities.projects) void listProjects();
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
      return `Workshop couldn't ${what}: GitHub didn't find it.`;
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
  render();
  const columns = document.querySelector(".columns");
  if (columns) columns.scrollLeft = 0;
  if (name !== null) await loadBoard();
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

/** Moves an issue to a column by its labels, at once, with Undo for a few seconds. */
async function move(number, to) {
  const issue = issueOf(number);
  const from = issue ? B.columnOf(issue) : null;
  if (!issue || from === to) return;
  if (to === "queue") {
    state.said = "Queuing tickets comes with the Queue column. It isn't built yet.";
    render();
    return;
  }
  if (state.writing.has(number)) {
    state.said = `#${number} is still being moved. Try again in a moment.`;
    render();
    return;
  }
  const repo = state.board.repo;
  const before = issue.labels;
  const after = B.relabel(before, to);
  await setLabels(repo, number, before, after, `move #${number} to ${titleOfColumn(to)}`);
  if (state.board.repo !== repo || issueOf(number)?.labels !== after) return;
  notify("notifications/message", { level: "info", data: { moved: number, repo, from: titleOfColumn(from), to: titleOfColumn(to), labels: after } });
  clearTimeout(state.undo?.timer);
  const timer = setTimeout(() => {
    if (state.undo?.timer === timer) {
      state.undo = null;
      render();
    }
  }, UNDO_MS);
  state.undo = { repo, number, before, after, to, timer };
  state.said = "";
  render();
}

/** Puts back the labels the last move took off. */
async function undoMove() {
  const undo = state.undo;
  if (!undo) return;
  clearTimeout(undo.timer);
  state.undo = null;
  if (undo.repo !== state.board.repo || state.writing.has(undo.number)) return render();
  await setLabels(undo.repo, undo.number, undo.after, undo.before, `undo the move of #${undo.number}`);
  if (state.board.repo === undo.repo && issueOf(undo.number)?.labels === undo.before) {
    notify("notifications/message", { level: "info", data: { undone: undo.number, repo: undo.repo, labels: undo.before } });
    state.said = `Put #${undo.number} back.`;
    render();
  }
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

/** Whether the user is in the middle of something a redraw would break: a drag, a press, a list open. */
const busy = () => dragging || longPress !== null || document.activeElement?.tagName === "SELECT";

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
  return `${header()}${state.adding ? addPanel() : ""}${board()}${state.opened ? issuePanel() : ""}${state.picker !== null ? pickerSheet() : ""}${undoToast()}`;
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
  const arranged = B.arrange(issues, state.milestone);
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
    const body =
      column.key === "queue"
        ? `<p class="quiet">Nothing queued yet. Queuing comes with the Queue column.</p>`
        : cards.length === 0
          ? `<p class="quiet">None</p>`
          : cards.map((issue) => card(issue, colours)).join("");
    return `<section class="column${column.key === "queue" ? " queue" : ""}" data-column="${column.key}" aria-label="${escape(column.title)}">
      <h2>${escape(column.title)} <span class="count">${column.key === "queue" ? "" : cards.length}</span></h2>
      <div class="cards">${body}</div>
    </section>`;
  }).join("");
  return `<div class="bar">${filter}${legend}${loading ? `<span class="quiet">Reading ${escape(project.repo)}…</span>` : ""}</div>
    ${error ? `<p class="message">${escape(error)}</p>` : ""}
    ${notes.map((note) => `<p class="message">${escape(note)}</p>`).join("")}
    ${tabs}
    <div class="columns">${columns}</div>`;
}

function card(issue, colours) {
  const colour = issue.milestone ? colours[issue.milestone] ?? "var(--line)" : "transparent";
  const chips = issue.blockedBy
    .map(
      (blocker) =>
        `<span class="chip${blocker.open ? "" : " done"}" title="${escape(blocker.title || `#${blocker.number}`)}${blocker.open ? "" : " (closed)"}">Blocked by #${blocker.number}</span>`,
    )
    .join("");
  return `<article class="card" data-number="${issue.number}" ${state.compact ? "" : 'draggable="true"'} style="--milestone:${colour}">
    <button type="button" class="open" data-open="${issue.number}"><span class="number">#${issue.number}</span> ${escape(issue.title)}</button>
    ${issue.milestone ? `<span class="milestone" style="color:${colour}">${escape(issue.milestone)}</span>` : ""}
    ${chips ? `<div class="chips">${chips}</div>` : ""}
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
  const here = B.columnOf(issue);
  return `<section class="sheet" role="dialog" aria-label="Move #${issue.number}">
    <h2>Move #${issue.number} to</h2>
    ${B.LABEL_COLUMNS.map(
      (column) =>
        `<button type="button" data-move-to="${column.key}"${column.key === here ? ' disabled aria-current="true"' : ""}>${escape(column.title)}</button>`,
    ).join("")}
    <button type="button" id="close-picker" class="cancel">Cancel</button>
  </section>`;
}

function undoToast() {
  const undo = state.undo;
  if (!undo) return "";
  return `<div class="toast" role="status">Moved #${undo.number} to ${escape(titleOfColumn(undo.to))}. <button type="button" id="undo">Undo</button></div>`;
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

$("view").addEventListener("change", (event) => {
  if (event.target.id === "project") return void pick(event.target.value);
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
  if (!column || column.dataset.column === "queue") return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
});
$("view").addEventListener("drop", (event) => {
  const column = event.target.closest?.(".column");
  if (!column) return;
  event.preventDefault();
  dragging = false;
  const number = Number(event.dataTransfer.getData("text/plain"));
  if (Number.isInteger(number) && number > 0) void move(number, column.dataset.column);
});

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
