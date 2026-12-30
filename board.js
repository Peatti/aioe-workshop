// Workshop's board logic, with no page and no host: the Issues page's columns, which column an issue is in, the labels a
// move gives it, the milestones' colours and filter, and reading what GitHub's MCP server answers (connectors/mcpproxy's
// "What Workshop needs"). A classic script: the page loads it as `window.WorkshopBoard`, and the tests `require` it.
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

  /** The columns a ticket can be moved to by its label. The Queue is not one of them until it is built (W2). */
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

  /** The issues in each column, in the board's order, filtered by milestone: `{ [columnKey]: issue[] }`. */
  function arrange(issues, milestone = ALL_MILESTONES) {
    const columns = Object.fromEntries(COLUMNS.map((column) => [column.key, []]));
    for (const issue of issues) {
      const key = columnOf(issue);
      if (key === null || !inMilestone(issue, milestone)) continue;
      columns[key].push(issue);
    }
    for (const key of Object.keys(columns)) columns[key].sort((a, b) => a.number - b.number);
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
