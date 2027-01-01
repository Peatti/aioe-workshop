// Workshop in the apps test kit's fake host, with a fake engine's projects, queues, runs and run tasks, and a fake
// GitHub over made-up issues.
//
// The kit's fake host (apps test kit 0.10.0) doesn't answer `aioe/projects.*` yet, nor give the `projects` ability in
// its capability, and its fake connector gateway has no `github` connector. So, as an engine and GitHub's MCP server
// would, this answers them in the fake host's page: it takes the app's `aioe/projects.*` calls and its
// `aioe/connectors.call`s to `github` before the fake host sees them, answering from a store of made-up projects,
// repositories and issues kept here in the test, and adds `projects` and the `github` tools to the capability the
// fake host's `ui/initialize` answer gives. Everything else (the handshake, teardown, the record) is the fake host's.
// Once started, the app's frame is loaded again, so it starts with the fuller capability.

const assert = require("node:assert/strict");
const { APP, kit } = require("./kit.js");

/**
 * Made-up data: a GitHub user, their repositories, the projects added, each repository's issues and milestones, and
 * each project's queue (`{ tickets, changes }`, as the engine keeps it), its runs (`AfkRun`s, newest first), the
 * flaky tests found, and the scheduled tasks.
 */
function madeUpStore() {
  return {
    login: "ada-example",
    repos: [
      { full_name: "ada-example/kettle", description: "A kettle that boils on time." },
      { full_name: "ada-example/teapot", description: "Brews tea in the fake host." },
    ],
    projects: [project("kettle", "ada-example/kettle")],
    milestones: {
      "ada-example/kettle": [
        { number: 1, title: "Boil" },
        { number: 2, title: "Pour" },
      ],
    },
    issues: {
      "ada-example/kettle": [
        issue(1, "Fill the kettle", ["needs-triage"], "Boil", [], "It should fill to the line.", [{ user: { login: "bo-example" }, body: "Which line?" }]),
        issue(2, "Switch it on", ["ready-for-agent", "enhancement"], "Boil", [1]),
        issue(3, "Wait for the click", ["ready-for-human"], "Pour", [2, 1]),
        issue(4, "Pour into the cup", ["needs-info"], null, []),
        issue(5, "Make it whistle", ["wontfix"], null, []),
        issue(6, "Warm the pot", [], "Pour", []),
      ],
      "ada-example/teapot": [issue(1, "Choose the leaves", ["ready-for-agent"], null, [])],
    },
    queues: { kettle: { tickets: [], changes: [] }, teapot: { tickets: [], changes: [] } },
    runs: [],
    flaky: [],
    tasks: [],
    /** Every call answered here, in order: `{ method, tool?, arguments? }`. */
    calls: [],
    /** GitHub tools that fail, as the gateway's error code each (`needs_sign_in`, `unavailable`, ...). */
    failing: {},
    /** How many more issues GitHub makes before `issue_write`'s create fails `unavailable`; `null` for no end. */
    createsLeft: null,
    /** How many more of Workshop's messages into its chat (`ui/message`) are refused `busy`, as while a turn runs. */
    postsBusy: 0,
    /** Whether the engine granted Workshop its brain branch: when not, every `aioe/brain.*` call is `outside_scope`. */
    brainGranted: true,
    /** The apps shown for `aioe/projects.showApp`, as the shell shows them (apps spec 0.15, S35): `{ app, at }` each. */
    shownApps: [],
    /** Whether `aioe/projects.showApp` is answered as an Ometto before 0.15 does: an unknown method. */
    noShowApp: false,
    /** Why the next `retry_push` is refused, as the engine says it (E24.25), or `null` to try it. */
    retryRefused: null,
  };
}

function project(name, repo) {
  return {
    name,
    repo,
    folder: `/home/made-up/.aioe/projects/${name}`,
    addedAt: "2026-12-30T09:00:00.000Z",
    defaultBranch: "main",
    settings: {},
    baseBranch: "main",
    checks: { quick: "npm run check", full: "npm run check" },
    unpushed: [],
    openChats: [],
    problems: [],
  };
}

function issue(number, title, labels, milestone, blockedBy, body = "", comments = []) {
  return { number, title, labels, milestone, blockedBy, body, comments, state: "open" };
}

/** The `github` tools the app asks for, as the capability lists them. */
const GITHUB_TOOLS = [
  "get_me",
  "search_repositories",
  "list_issues",
  "search_issues",
  "issue_read",
  "issue_write",
  "ui_get",
  "issue_dependency_read",
  "issue_dependency_write",
].map((tool) => `github/${tool}`);

const text = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const failed = (message) => ({ content: [{ type: "text", text: message }], isError: true });

/** GitHub's MCP server's answer to one of its tools, over the store, in its shapes (list_issues gives no milestone). */
function answerGithub(store, tool, args) {
  if (tool === "get_me") return text({ login: store.login });
  if (tool === "search_repositories") {
    const user = /user:(\S+)/.exec(String(args.query))?.[1];
    return text({ total_count: store.repos.length, items: store.repos.filter((repo) => repo.full_name.startsWith(`${user}/`)) });
  }
  const repo = `${args.owner}/${args.repo}`;
  const issues = store.issues[repo];
  if (tool === "search_issues") {
    const [, name, milestone] = /repo:(\S+) .*milestone:"([^"]*)"/.exec(String(args.query)) ?? [];
    const found = (store.issues[name] ?? []).filter((each) => each.milestone === milestone);
    return text({ total_count: found.length, items: found.map((each) => restIssue(each)) });
  }
  if (!issues) return failed(`Not Found: ${repo}`);
  if (tool === "issue_write" && args.method === "create") {
    // As GitHub's server answers a create: the new issue's id and address, not its number.
    const number = Math.max(0, ...issues.map((each) => each.number)) + 1;
    const made = issue(number, String(args.title ?? ""), Array.isArray(args.labels) ? args.labels : [], null, [], String(args.body ?? ""));
    if (args.parent_issue_number !== undefined) made.parent = args.parent_issue_number;
    issues.push(made);
    return text({ id: String(9000 + number), url: `https://github.com/${repo}/issues/${number}` });
  }
  if (tool === "list_issues") {
    return text({ issues: issues.filter((each) => each.state === "open").map(({ number, title, body, labels, state }) => ({ number, title, body, state: state.toUpperCase(), labels })), pageInfo: { hasNextPage: false, endCursor: "" }, totalCount: issues.length });
  }
  if (tool === "ui_get") return text(store.milestones[repo] ?? []);
  const found = issues.find((each) => each.number === Number(args.issue_number));
  if (!found) return failed(`Not Found: issue #${args.issue_number} of ${repo}`);
  if (tool === "issue_dependency_read") {
    return text(found.blockedBy.map((number) => {
      const blocker = issues.find((each) => each.number === number);
      return { number, title: blocker?.title ?? "", state: blocker?.state ?? "open" };
    }));
  }
  if (tool === "issue_dependency_write" && args.method === "add" && args.type === "blocked_by") {
    if (!issues.some((each) => each.number === args.related_issue_number)) return failed(`Not Found: issue #${args.related_issue_number} of ${repo}`);
    if (!found.blockedBy.includes(args.related_issue_number)) found.blockedBy.push(args.related_issue_number);
    return text({ issue_number: found.number, blocked_by: args.related_issue_number });
  }
  if (tool === "issue_read" && args.method === "get") return text(restIssue(found));
  if (tool === "issue_read" && args.method === "get_comments") return text(found.comments);
  if (tool === "issue_write" && args.method === "update") {
    if (Array.isArray(args.labels)) found.labels = args.labels;
    if (typeof args.title === "string") found.title = args.title;
    if (typeof args.body === "string") found.body = args.body;
    if (args.state === "closed" || args.state === "open") found.state = args.state;
    return text({ number: found.number, url: `https://github.com/${repo}/issues/${found.number}` });
  }
  return failed(`${tool} is not faked`);
}

function restIssue(each) {
  return {
    number: each.number,
    title: each.title,
    body: each.body,
    state: each.state,
    labels: each.labels.map((name) => ({ name })),
    milestone: each.milestone === null ? null : { title: each.milestone },
  };
}

/** A ticket in a queue, as the engine gives it (session interface `queuedTicket`). */
function ticket(issue, { budget = 15, model = null, effort = null, addedBy = "user", addedIn = null, unseen = false } = {}) {
  return { issue, budget, model, effort, addedBy, addedIn, addedAt: "2026-12-30T09:00:00.000Z", unseen };
}

/** A run, as the engine gives it whole (session interface `afkRun`), made up; `overrides` changes any of it. */
function run(overrides = {}) {
  return {
    runId: "run-1",
    project: "kettle",
    startedBy: "run_now",
    task: null,
    app: "workshop",
    status: "running",
    stopping: null,
    stopped: false,
    usageLimit: null,
    queuedAt: "2026-12-30T01:00:00.000Z",
    startedAt: "2026-12-30T01:00:01.000Z",
    endedAt: null,
    baseBranch: "main",
    startedFrom: "0a1b2c3",
    current: null,
    merged: [],
    failed: [],
    heldBack: [],
    pushed: null,
    end: null,
    cost: null,
    checkTime: { seconds: 0, share: 0, slowest: [] },
    doing: null,
    tickets: [],
    fullCheck: null,
    flaky: [],
    ...overrides,
  };
}

/** A run without its tickets, full check, flaky tests and parents done: `afkRunSummary`. */
function summary({ tickets, fullCheck, flaky, parentsDone, parentsUnread, ...rest }) {
  return rest;
}

const refuse = (message, code = "invalid") => ({ error: { code: -32000, message, data: { code } } });
const queueOf = (store, project) => (store.queues[project] ??= { tickets: [], changes: [] });

/** The queue as `get_queue` gives it: tickets, the latest changes newest first, and warnings. */
function queueAnswer(store, name) {
  const { tickets, changes } = queueOf(store, name);
  const project = store.projects.find((each) => each.name === name);
  const warnings = project && project.checks.quick === null && !project.settings.mergesUntested ? [`${name} has no quick check, so a run can't merge anything: set one, or let it merge untested.`] : [];
  return { project: name, tickets: tickets.map((each) => ({ ...each })), changes: changes.map(({ before, ...change }) => change), warnings };
}

/** Puts the issues back at their places in `before`, as far as they are not queued now. */
function putBack(tickets, before, issues) {
  for (const old of before) {
    if (!issues.includes(old.issue) || tickets.some((each) => each.issue === old.issue)) continue;
    tickets.splice(Math.min(before.indexOf(old), tickets.length), 0, { ...old });
  }
}

/** One change to a queue, as `editQueue` makes it: the queue's tickets changed in place, or a refusal's words. */
function edit(tickets, change, by) {
  const issues = Array.isArray(change.issues) ? change.issues : [];
  if (change.action === "add") {
    if (issues.some((issue) => tickets.some((each) => each.issue === issue))) return "already queued";
    const added = issues.map((issue) => ticket(issue, { budget: change.budget ?? 15, model: change.model ?? null, effort: change.effort ?? null, addedBy: by, unseen: by === "agent" }));
    tickets.splice(change.at ?? tickets.length, 0, ...added);
    return null;
  }
  const missing = issues.filter((issue) => !tickets.some((each) => each.issue === issue));
  if (missing.length) return `#${missing[0]} is not queued`;
  if (change.action === "remove") {
    tickets.splice(0, tickets.length, ...tickets.filter((each) => !issues.includes(each.issue)));
    return null;
  }
  if (change.action === "move") {
    const moving = issues.map((issue) => tickets.find((each) => each.issue === issue));
    const rest = tickets.filter((each) => !issues.includes(each.issue));
    rest.splice(Math.min(change.to, rest.length), 0, ...moving);
    tickets.splice(0, tickets.length, ...rest);
    return null;
  }
  return `${change.action} is not faked`;
}

/** The engine's answer to one of the app's `aioe/projects.*` calls, over the store: `{ result, notify? }` or `{ error }`. */
function answerProjects(store, method, params) {
  if (method === "aioe/projects.list") return { result: { projects: [...store.projects].sort((a, b) => a.name.localeCompare(b.name)) } };
  if (method === "aioe/projects.add") {
    const repo = String(params?.repo ?? "");
    const name = repo.split("/")[1];
    if (store.projects.some((each) => each.repo === repo || each.name === name)) return refuse(`${repo} is already a project`);
    const added = project(name, repo);
    store.projects.push(added);
    return { result: { project: added }, notify: { method: "aioe/notifications/projects-changed", params: {} } };
  }
  if (method === "aioe/projects.schedule") return { result: { tasks: store.tasks.filter((task) => task.settings?.run), limits: { toolCalls: 30, minutes: 15 } } };
  if (method === "aioe/projects.setSchedule") {
    const { path, settings } = params ?? {};
    if (!settings?.run || settings.persona !== null || settings.prompt !== null) return refuse("Only a task that is a run can be saved here");
    const task = { path, name: settings.name, settings, problems: [], uncommitted: false, contentHash: `hash-${store.calls.length}`, confirmed: true, nextAt: settings.on ? "2026-12-31T02:00:00.000Z" : null, limits: { toolCalls: 30, minutes: 15 }, lastRun: null };
    store.tasks = [...store.tasks.filter((each) => each.path !== path), task];
    return { result: { task } };
  }
  if (method === "aioe/projects.run") {
    const found = store.runs.find((each) => each.runId === params?.runId);
    return found ? { result: { run: found } } : refuse(`No run ${params?.runId}`, "not_found");
  }
  if (method === "aioe/projects.showApp") {
    // The shell's, not the engine's (S35): shown when it is the app of one of the user's projects.
    if (store.noShowApp) return { error: { code: -32601, message: "Method not found" } };
    if (!store.projects.some((each) => each.app?.name === params?.app)) return refuse(`${params?.app} is not the app of one of your projects`, "not_found");
    store.shownApps.push({ app: params.app, at: params.at });
    return { result: {} };
  }
  if (method === "aioe/projects.retryPush") {
    // Try again (E24.25): a run that ended `push_failed`, with no run of its project going, is running again.
    const found = store.runs.find((each) => each.runId === params?.runId);
    if (!found) return refuse(`No run ${params?.runId}`, "not_found");
    if (store.retryRefused) return refuse(store.retryRefused);
    if (found.end?.outcome !== "push_failed") return refuse("That run's push didn't fail");
    if (store.runs.some((each) => each.project === found.project && each.status !== "finished")) return refuse(`${found.project}'s run is going`);
    Object.assign(found, { status: "running", end: null, endedAt: null, doing: { issue: null, from: "runner", text: "Pushing", steps: null } });
    return { result: { run: found } };
  }
  if (method === "aioe/projects.stopRun") {
    const found = store.runs.find((each) => each.runId === params?.runId);
    if (!found || found.status === "finished") return refuse("That run is not going");
    found.stopping = params.when;
    return { result: { run: found } };
  }
  const name = params?.project;
  if (!store.projects.some((each) => each.name === name)) return refuse(`${name} is not a project`);
  const queue = queueOf(store, name);
  const changed = { method: "aioe/notifications/queue-changed", params: { project: name } };
  if (method === "aioe/projects.queue") return { result: { queue: queueAnswer(store, name) } };
  if (method === "aioe/projects.changeQueue") {
    const before = queue.tickets.map((each) => ({ ...each }));
    const why = edit(queue.tickets, params.change ?? {}, "user");
    if (why) return refuse(why);
    const change = { changeId: `change-${store.calls.length}`, at: "2026-12-30T09:30:00.000Z", by: "user", sessionId: null, app: "workshop", edit: params.change, undone: false, before };
    queue.changes.unshift(change);
    const { before: _, ...made } = change;
    return { result: { queue: queueAnswer(store, name), change: made }, notify: changed };
  }
  if (method === "aioe/projects.undoQueueChange") {
    const change = queue.changes.find((each) => each.changeId === params.changeId);
    if (!change || change.undone) return refuse("That change can't be undone");
    const issues = change.edit.issues;
    if (change.edit.action === "add") queue.tickets.splice(0, queue.tickets.length, ...queue.tickets.filter((each) => !issues.includes(each.issue)));
    else {
      if (change.edit.action === "move") queue.tickets.splice(0, queue.tickets.length, ...queue.tickets.filter((each) => !issues.includes(each.issue)));
      putBack(queue.tickets, change.before, issues);
    }
    change.undone = true;
    return { result: { queue: queueAnswer(store, name) }, notify: changed };
  }
  if (method === "aioe/projects.markQueueSeen") {
    for (const each of queue.tickets) if (params.issues.includes(each.issue)) each.unseen = false;
    return { result: { queue: queueAnswer(store, name) }, notify: changed };
  }
  if (method === "aioe/projects.runs") return { result: { runs: store.runs.filter((each) => each.project === name).map(summary), flaky: store.flaky.filter((each) => each.project === name) } };
  if (method === "aioe/projects.startRun") {
    if (queue.tickets.length === 0) return refuse("Nothing is queued");
    if (store.runs.some((each) => each.project === name && each.status !== "finished")) return refuse(`${name}'s run is already going`);
    const warnings = queueAnswer(store, name).warnings;
    if (warnings.length) return refuse(warnings[0]);
    const started = run({ runId: `run-${store.runs.length + 1}`, project: name, queuedAt: "2026-12-30T10:00:00.000Z", startedAt: "2026-12-30T10:00:00.000Z" });
    store.runs.unshift(started);
    return { result: { run: started } };
  }
  return refuse(`${method} is not faked`, "unavailable");
}

/** Sends the app a notification from the host, as the shell passes the engine's on (apps spec E16.4). */
async function tellApp(host, method, params) {
  await host.page.evaluate(([method, params]) => document.getElementById("app").contentWindow.postMessage({ jsonrpc: "2.0", method, params }, "*"), [method, params]);
}

/** A ticket a run took (session interface `runTicket`), made up; `overrides` changes any of it. */
function runTicket(issue, title, overrides = {}) {
  return { issue, title, sessionId: `s-ticket-${issue}`, branch: `issue-${issue}`, budget: 15, model: null, effort: null, status: "working", reason: null, stack: [], cost: null, checks: 0, checkSeconds: 0, plan: null, did: null, startedAt: "2026-12-30T01:00:01.000Z", endedAt: null, ...overrides };
}

/** A ticket's plan (session interface `Plan`): each step's text and status, `completed`, `in_progress` or `pending`. */
function plan(...steps) {
  return { entries: steps.map(([content, status]) => ({ content, priority: "medium", status })) };
}

/**
 * Starts Workshop in the fake host with the store (`madeUpStore()` by default), a viewport (`{ width, height }`), and
 * the fake host's own options. Gives the fake host, the store, and `frame`, the app's frame.
 *
 * `projects: true` grants the fake host's own `projects` too, so it puts the AFK tickets' chats in `tickets` beside
 * Workshop (apps spec 0.12, S33), as an Ometto at 0.12 does; without it, it refuses them, as an older Ometto does.
 */
async function startWorkshop({ store = madeUpStore(), viewport, ...options } = {}) {
  const { startFakeHost } = await kit();
  // Not granted `projects` by the fake host itself, which since apps test kit 0.15 grants it as the manifest asks but
  // answers none of its methods: the first load, before the fake engine below is in place, would call them unanswered.
  // Its chats are given the skills Write spec and To tickets run (apps spec 0.13), unless a test says otherwise.
  const host = await startFakeHost({ app: APP, record: true, projects: false, skills: ["to-spec", "to-tickets"], ...options });
  try {
    if (viewport) await host.page.setViewportSize(viewport);
    await host.page.exposeBinding("__workshopFake", async (_source, message) => {
      store.calls.push(message.method === "aioe/connectors.call" ? { method: message.method, tool: message.params.tool, arguments: message.params.arguments } : { method: message.method, params: message.params });
      if (message.method === "ui/message") {
        if (store.postsBusy <= 0) return { pass: true };
        store.postsBusy -= 1;
        return { error: { code: -32603, message: "a turn is running", data: { code: "busy" } } };
      }
      if (message.method.startsWith("aioe/brain.")) {
        // As an engine answers a call outside the app's branches: Workshop updated, its new branch not granted yet (E2.3).
        if (store.brainGranted) return { pass: true };
        return { error: { code: -32000, message: `${message.params?.path ?? ""} is outside the app's branches`, data: { code: "outside_scope" } } };
      }
      if (message.method === "aioe/connectors.call") {
        const code = store.failing[message.params.tool];
        if (code) return { error: { code: -32000, message: `github/${message.params.tool} failed`, data: { code } } };
        if (message.params.tool === "issue_write" && message.params.arguments?.method === "create" && store.createsLeft !== null) {
          if (store.createsLeft <= 0) return { error: { code: -32000, message: "github/issue_write failed", data: { code: "unavailable" } } };
          store.createsLeft -= 1;
        }
        return { result: { result: answerGithub(store, message.params.tool, message.params.arguments ?? {}) } };
      }
      return answerProjects(store, message.method, message.params);
    });
    await host.page.evaluate((tools) => {
      // The fake host's page hands each message from the app to `__aioeHostReceive` and posts back what it gives.
      const receive = window.__aioeHostReceive;
      window.__aioeHostReceive = async (message) => {
        const method = typeof message?.method === "string" ? message.method : "";
        const ours = method.startsWith("aioe/projects.") || method.startsWith("aioe/brain.") || method === "ui/message" || (method === "aioe/connectors.call" && message.params?.connector === "github");
        if (ours) {
          const answer = await window.__workshopFake(message);
          if (answer.pass) return receive(message);
          const reply = { jsonrpc: "2.0", id: message.id, ...(answer.error ? { error: answer.error } : { result: answer.result }) };
          return answer.notify ? [reply, { jsonrpc: "2.0", ...answer.notify }] : [reply];
        }
        const replies = await receive(message);
        if (method !== "ui/initialize") return replies;
        // The fake host's answer to ui/initialize, with what an engine at 0.10 with a GitHub connector gives.
        return replies.map((reply) => {
          const apps = reply?.result?.hostCapabilities?.experimental?.["aioe/apps"];
          if (!apps) return reply;
          const experimental = { "aioe/apps": { ...apps, projects: true, connectors: [...apps.connectors, ...tools] } };
          return { ...reply, result: { ...reply.result, hostCapabilities: { ...reply.result.hostCapabilities, experimental } } };
        });
      };
      const frame = document.getElementById("app");
      frame.srcdoc = frame.srcdoc;
    }, GITHUB_TOOLS);
    // The Add button shows only with the projects ability, so only once the frame has started again.
    await host.frame.locator("#add").waitFor({ timeout: 10_000 });
    // With the fake host's own `projects`, the first load's calls came before the fake engine did, and it refused them.
    if (options.projects) {
      const refused = host.record.refused;
      const before = refused.filter((each) => !(each.method.startsWith("aioe/projects.") && each.reason === "not_offered"));
      refused.splice(0, refused.length, ...before);
    }
    return { host, store, frame: host.frame };
  } catch (error) {
    await host.teardown();
    throw error;
  }
}

/**
 * Closes Workshop and opens it again in the same fake host, as a reload does: the page's memory is gone, and the fake
 * host's brain, chat and record stay. Gives once it has started again, with the board read, and told which of its
 * chats is beside it (`chat`, or none), as a shell tells a page after its `initialized` (S13): the fake host tells
 * only the first.
 */
async function reload(host, chat = null) {
  await host.frame.locator("body").evaluate((body) => (body.dataset.before = "reload"));
  await host.page.evaluate(() => {
    const frame = document.getElementById("app");
    frame.srcdoc = frame.srcdoc;
  });
  await host.frame.locator("body:not([data-before]) .card").first().waitFor({ timeout: 10_000 });
  await tellApp(host, "aioe/notifications/chat-shown", { chat });
}

/** A note the fake brain holds, by its path (`workshop/grilling/chat-1`), or `null` for none. */
function note(host, path) {
  const file = require("node:path").join(host.notes, `${path}.md`);
  return require("node:fs").existsSync(file) ? require("node:fs").readFileSync(file, "utf8") : null;
}

/** The calls to a GitHub tool the store answered. */
const githubCalls = (store, tool) => store.calls.filter((call) => call.tool === tool);

/** Tears the fake host down, then holds the run to the spec: no uncaught error, no call refused, nothing blocked. */
async function finish(host) {
  // The app must answer the teardown within the spec's wait, which starts before the request reaches the page: wait
  // for the frame to paint first, so a browser busy with the test's last steps isn't counted against the app.
  await host.frame.locator("body").evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)))).catch(() => {});
  const teardown = await host.teardown();
  assert.deepEqual(host.record.uncaught, []);
  assert.deepEqual(host.record.refused, []);
  assert.deepEqual(host.record.blocked, []);
  assert.equal(teardown.answered, true, "it answered ui/resource-teardown");
}

/** The calls to one of the engine's `aioe/projects.*` methods the store answered, their params each. */
const projectCalls = (store, method) => store.calls.filter((call) => call.method === `aioe/projects.${method}`).map((call) => call.params);

module.exports = { madeUpStore, project, startWorkshop, reload, note, githubCalls, projectCalls, finish, tellApp, ticket, run, runTicket, plan, summary, GITHUB_TOOLS };
