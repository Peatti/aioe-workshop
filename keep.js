// What Workshop keeps of a grilling in the brain, and what publishing a draft has done so far, with no page and no host.
// A classic script: the page loads it as `window.WorkshopKeep`, and the tests `require` it. `DATA.md` says what the
// notes hold, for anyone else reading them.
//
// One note per grilling chat, `workshop/grilling/<chat>`, holds the idea it was started with, the spec published from
// it (with the text published), and the drafts of the spec and the tickets as the user left them: their edits, the
// issues each ticket was published as, the blocked-by links made and the tickets queued; and the answers given to a
// round of questions and not sent yet. The idea typed before Start grilling, before there is a chat, is kept per project
// in `workshop/ideas/<project>`. And per project, `workshop/runs/<project>`: the Run finished card dismissed up to when,
// and the steps of its What to do now the user has done.
(function (root, make) {
  if (typeof module === "object" && module.exports) module.exports = make();
  else root.WorkshopKeep = make();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const record = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : null);
  const text = (value) => (typeof value === "string" ? value : "");
  const whole = (value) => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null);
  const place = (value) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null);

  /** The brain branch Workshop keeps its notes in. */
  const BRANCH = "workshop";
  /** The fenced block of a grilling's note that holds Workshop's record. */
  const BLOCK = "workshop-grilling";

  // ---- Paths.

  /** A name as one part of a brain path: lowercase, every run of other characters than letters and digits a hyphen. */
  function segment(name) {
    return text(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "unnamed";
  }

  /** The note kept for a grilling chat, by its session ID. */
  const chatPath = (chat) => `${BRANCH}/grilling/${segment(chat)}`;

  /** The note holding the idea typed for a project before Start grilling. */
  const ideaPath = (project) => `${BRANCH}/ideas/${segment(project)}`;

  /** The note holding a project's finished runs as the user has seen them: dismissed up to when, and the steps done. */
  const runsPath = (project) => `${BRANCH}/runs/${segment(project)}`;

  /** An issue's address on GitHub. */
  const issueUrl = (repo, number) => `https://github.com/${repo}/issues/${number}`;

  // ---- Reading a record, leniently (apps spec A8): what can't be read is left out.

  function projectOf(value) {
    const name = text(record(value)?.name);
    const repo = text(record(value)?.repo);
    return name && /^[^/\s]+\/[^/\s]+$/.test(repo) ? { name, repo } : null;
  }

  /** The spec published from the chat: `{ number, repo, title, body, from }`. */
  function publishedSpecOf(value) {
    const spec = record(value);
    const number = whole(spec?.number);
    const repo = text(spec?.repo);
    return number && repo ? { number, repo, title: text(spec.title), body: text(spec.body), from: place(spec.from) } : null;
  }

  /** The spec draft as the user left it: `{ project, title, body, from, number? }`, `number` the issue it updates. */
  function specDraftOf(value) {
    const draft = record(value);
    if (!draft) return null;
    const number = whole(draft.number);
    return { project: projectOf(draft.project), title: text(draft.title), body: text(draft.body), from: place(draft.from), ...(number ? { number } : {}) };
  }

  /** A ticket's blocked-by reference: another ticket's key, or an issue's number. */
  const refOf = (ref) => (typeof ref === "string" && ref !== "" ? ref : whole(ref));

  /**
   * The tickets draft as the user left it: `{ project, from, tickets, published, linked, queued }`; `published` is the
   * issue each ticket was made as, by its key, with the title and text it has on GitHub; `linked` the blocked-by links
   * made, as `linkId` gives them; `queued` the issues queued.
   */
  function ticketsDraftOf(value) {
    const draft = record(value);
    if (!draft || !Array.isArray(draft.tickets)) return null;
    const keys = new Set();
    const tickets = draft.tickets.flatMap((each) => {
      const ticket = record(each);
      const key = text(ticket?.key);
      if (!key || keys.has(key)) return [];
      keys.add(key);
      const blockedBy = (Array.isArray(ticket.blockedBy) ? ticket.blockedBy : []).map(refOf).filter((ref) => ref !== null);
      return [{ key, title: text(ticket.title), body: text(ticket.body), blockedBy: [...new Set(blockedBy)] }];
    });
    const published = {};
    for (const [key, each] of Object.entries(record(draft.published) ?? {})) {
      const number = whole(record(each)?.number);
      if (keys.has(key) && number) published[key] = { number, title: text(each.title), body: text(each.body) };
    }
    return {
      project: projectOf(draft.project),
      from: place(draft.from),
      tickets,
      published,
      linked: (Array.isArray(draft.linked) ? draft.linked : []).filter((id) => typeof id === "string"),
      queued: (Array.isArray(draft.queued) ? draft.queued : []).map(whole).filter((number) => number !== null),
    };
  }

  /** The round's answers given and not sent yet, by card id: `{ answer, at }` each, `at` the number of the chat's events then. */
  function roundOf(value) {
    const round = {};
    for (const [id, each] of Object.entries(record(value) ?? {})) {
      const answer = text(record(each)?.answer).trim();
      const at = place(record(each)?.at);
      if (id !== "" && answer !== "" && at !== null) round[id] = { answer, at };
    }
    return round;
  }

  /** A grilling's record, every part optional: `{ idea, project, spec, drafts: { spec?, tickets? }, round }`. */
  function recordOf(value) {
    const kept = record(value) ?? {};
    const drafts = record(kept.drafts) ?? {};
    const spec = specDraftOf(drafts.spec);
    const tickets = ticketsDraftOf(drafts.tickets);
    return {
      idea: text(kept.idea),
      project: projectOf(kept.project),
      spec: publishedSpecOf(kept.spec),
      drafts: { ...(spec ? { spec } : {}), ...(tickets ? { tickets } : {}) },
      round: roundOf(kept.round),
    };
  }

  // ---- The notes.

  const blockPattern = () => new RegExp("```" + BLOCK + "[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n?```");

  /** A grilling's record from its note: `{ record }`, or `{ record, unreadable: true }` when its block can't be read. */
  function readGrillingNote(content) {
    const found = blockPattern().exec(text(content));
    if (!found) return { record: recordOf(null), unreadable: text(content).trim() !== "" };
    try {
      return { record: recordOf(JSON.parse(found[1])) };
    } catch {
      return { record: recordOf(null), unreadable: true };
    }
  }

  /** A grilling's record, as JSON, in the note's block: what is compared to tell whether it changed. */
  const recordText = (kept) => JSON.stringify(recordOf(kept), null, 2);

  /** The block's object as it is in a note, parts Workshop doesn't know included; `{}` when it can't be read. */
  function rawBlock(content) {
    const found = blockPattern().exec(text(content));
    try {
      return record(found ? JSON.parse(found[1]) : null) ?? {};
    } catch {
      return {};
    }
  }

  /**
   * A grilling's note with `kept` in its block. The rest of the note as it was (`previous`) is kept, and so are parts
   * of the block Workshop doesn't know: only its own parts are Workshop's. A new note gets a title, a heading and a
   * line on what it is.
   */
  function grillingNote(kept, previous, chat) {
    const block = "```" + BLOCK + "\n" + JSON.stringify({ ...rawBlock(previous), ...recordOf(kept) }, null, 2) + "\n```";
    const before = text(previous);
    if (blockPattern().test(before)) return before.replace(blockPattern(), () => block);
    if (before.trim() !== "") return `${before.replace(/\s*$/, "")}\n\n${block}\n`;
    const about = recordOf(kept);
    const title = `Grilling: ${(about.idea.split("\n")[0] || text(chat)).trim().slice(0, 80)}`;
    return `---\ntitle: ${JSON.stringify(title)}\nchat: ${JSON.stringify(text(chat))}\n---\n# ${title}\n\nWorkshop's record of this grilling chat: the drafts as you left them, and what was published from them. Workshop writes only the block below; \`DATA.md\` in Workshop's package says what it holds.\n\n${block}\n`;
  }

  /** The idea kept in a project's idea note: its text below the front matter and heading. */
  function readIdeaNote(content) {
    return text(content).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").replace(/^\s*#[^\n]*\n?/, "").trim();
  }

  /** A project's idea note, titled with its repository. */
  function ideaNote(idea, repo) {
    const title = `Idea to grill for ${text(repo)}`;
    return `---\ntitle: ${JSON.stringify(title)}\n---\n# ${title}\n\n${text(idea).trim()}\n`;
  }

  // ---- Publishing the tickets: what is done, and what is left.

  /** One blocked-by link made, as kept: `<issue><<blocked by>`. */
  const linkId = (number, related) => `${number}<${related}`;

  /** Whether a ticket's title or text has changed since it was published. */
  const editedSincePublished = (ticket, published) => !!published && (ticket.title.trim() !== published.title || ticket.body !== published.body);

  /**
   * What OK'ing the tickets draft still has to do: tickets to make, published ones to update, links to make (those
   * whose tickets are made), and issues to queue. All empty once everything is published as it stands.
   */
  function ticketWork(draft) {
    const published = draft.published ?? {};
    const numberOf = (ref) => (typeof ref === "number" ? ref : published[ref]?.number ?? null);
    const make = draft.tickets.filter((ticket) => !published[ticket.key]);
    const update = draft.tickets.filter((ticket) => editedSincePublished(ticket, published[ticket.key]));
    const links = draft.tickets.flatMap((ticket) => ticket.blockedBy.map((ref) => ({ ticket, ref })));
    const unlinked = links.filter(({ ticket, ref }) => {
      const number = numberOf(ticket.key);
      const related = numberOf(ref);
      return number === null || related === null || !draft.linked.includes(linkId(number, related));
    });
    const queue = draft.tickets.map((ticket) => published[ticket.key]?.number).filter((number) => number && !draft.queued.includes(number));
    return { make, update, links: unlinked, queue, done: make.length + update.length + unlinked.length + queue.length === 0 };
  }

  /** A key for a ticket the user adds, not used by any other in the draft. */
  function newKey(tickets) {
    let at = tickets.length + 1;
    while (tickets.some((each) => each.key === `t${at}`)) at++;
    return `t${at}`;
  }

  /**
   * The AI's new tickets draft as an update of the one published: its tickets take the places of those in the draft,
   * in order, keeping their keys, so a published one is updated, not made again; those beyond are new. A published
   * ticket keeps the links it has on GitHub.
   */
  function ticketsUpdatedFrom(draft, tickets) {
    const keys = new Map();
    const taken = [...draft.tickets];
    const renamed = tickets.map((ticket, at) => {
      const key = draft.tickets[at]?.key ?? newKey(taken);
      if (!draft.tickets[at]) taken.push({ key });
      keys.set(ticket.key, key);
      return { ...ticket, key };
    });
    return renamed.map((ticket) => {
      if (draft.published[ticket.key]) return { ...ticket, blockedBy: draft.tickets.find((each) => each.key === ticket.key).blockedBy };
      return { ...ticket, blockedBy: ticket.blockedBy.map((ref) => (typeof ref === "string" ? keys.get(ref) ?? ref : ref)) };
    }).concat(draft.tickets.slice(tickets.length).filter((ticket) => draft.published[ticket.key]));
  }

  // ---- A project's finished runs: `workshop/runs/<project>`.

  /** The fenced block of a project's runs note. */
  const RUNS_BLOCK = "workshop-runs";
  const runsPattern = () => new RegExp("```" + RUNS_BLOCK + "[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n?```");
  const isTime = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));

  /**
   * A project's runs record, read leniently: `{ dismissed, done }`, `dismissed` the latest end of a run the user
   * dismissed the card for (ISO 8601) or `null`, and `done` by run ID the keys of the steps they did.
   */
  function runsRecordOf(value) {
    const kept = record(value) ?? {};
    const done = {};
    for (const [runId, keys] of Object.entries(record(kept.done) ?? {})) {
      const read = (Array.isArray(keys) ? keys : []).filter((key) => typeof key === "string" && key !== "");
      if (runId !== "" && read.length) done[runId] = [...new Set(read)];
    }
    return { dismissed: isTime(kept.dismissed) ? kept.dismissed : null, done };
  }

  /** A project's runs record from its note; an empty one when it can't be read. */
  function readRunsNote(content) {
    const found = runsPattern().exec(text(content));
    try {
      return runsRecordOf(found ? JSON.parse(found[1]) : null);
    } catch {
      return runsRecordOf(null);
    }
  }

  /**
   * Two runs records as one, as another device may have written the note since: dismissed up to the later, and every
   * step done in either.
   */
  function mergeRuns(a, b) {
    const [one, two] = [runsRecordOf(a), runsRecordOf(b)];
    const dismissed = one.dismissed && two.dismissed ? (Date.parse(two.dismissed) > Date.parse(one.dismissed) ? two.dismissed : one.dismissed) : one.dismissed ?? two.dismissed;
    const done = { ...one.done };
    for (const [runId, keys] of Object.entries(two.done)) done[runId] = [...new Set([...(done[runId] ?? []), ...keys])];
    return { dismissed, done };
  }

  /** A project's runs note with `kept` in its block, the rest of the note, and parts of the block it doesn't know, kept. */
  function runsNote(kept, previous, project) {
    const before = text(previous);
    const found = runsPattern().exec(before);
    let raw = {};
    try {
      raw = record(found ? JSON.parse(found[1]) : null) ?? {};
    } catch {}
    const block = "```" + RUNS_BLOCK + "\n" + JSON.stringify({ ...raw, ...runsRecordOf(kept) }, null, 2) + "\n```";
    if (found) return before.replace(runsPattern(), () => block);
    if (before.trim() !== "") return `${before.replace(/\s*$/, "")}\n\n${block}\n`;
    const title = `Finished runs of ${text(project)}`;
    return `---\ntitle: ${JSON.stringify(title)}\n---\n# ${title}\n\nWorkshop's record of the Run finished card for this project: dismissed up to when, and the steps of What to do now done. Workshop writes only the block below; \`DATA.md\` in Workshop's package says what it holds.\n\n${block}\n`;
  }

  return {
    BRANCH,
    BLOCK,
    segment,
    chatPath,
    ideaPath,
    runsPath,
    issueUrl,
    recordOf,
    readGrillingNote,
    recordText,
    grillingNote,
    readIdeaNote,
    ideaNote,
    linkId,
    editedSincePublished,
    ticketWork,
    newKey,
    ticketsUpdatedFrom,
    RUNS_BLOCK,
    readRunsNote,
    mergeRuns,
    runsNote,
  };
});
