// Workshop's grilling logic, with no page and no host (ADR-0025, "Grilling" and "From grilling to tickets"): the Choice
// cards a grilling chat's AI shows, which come to the app as chat events (apps spec `cards`), their answers and so the
// Decided list, the messages the app sends into the chat, and the drafts of a spec and of tickets the AI writes in it.
// A classic script: the page loads it as `window.WorkshopGrill`, and the tests `require` it.
//
// What was asked and decided is read again from the chat's events each time, never kept (the drafts are kept in the
// brain: keep.js). An answer the user gives in the chat comes as `card_answered`; one given with Accept is a message the
// app sends, which says which card it answers, so it reads back from the chat's `user_message` too.
(function (root, make) {
  if (typeof module === "object" && module.exports) module.exports = make();
  else root.WorkshopGrill = make();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const record = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : null);
  const text = (value) => (typeof value === "string" ? value : "");

  // ---- A Choice card.

  /** A Choice's options, `{ label, hint }` each, its groups' options after its own. */
  function choiceOptions(fields) {
    const option = (each) => {
      if (typeof each === "string") return [{ label: each, hint: "" }];
      const label = text(record(each)?.label);
      return label ? [{ label, hint: text(each.hint) }] : [];
    };
    const own = Array.isArray(fields?.options) ? fields.options.flatMap(option) : [];
    const grouped = Array.isArray(fields?.groups) ? fields.groups.flatMap((group) => (Array.isArray(group?.options) ? group.options.flatMap(option) : [])) : [];
    return [...own, ...grouped];
  }

  /** Whether the user picks several of a Choice's options, not one. */
  const isSeveral = (fields) => fields?.mode === "several";

  /** Whether Workshop's card can answer a Choice (one or several of its options): not an order, a rating or several questions. */
  const answersHere = (fields) => (fields?.mode === undefined || fields.mode === "one" || fields.mode === "several") && !Array.isArray(fields?.questions) && choiceOptions(fields).length > 0;

  /** The AI's pick, as labels of the card's options: one at most for a Choice of one. */
  function pickOf(fields) {
    const labels = new Set(choiceOptions(fields).map((each) => each.label));
    const pick = (Array.isArray(fields?.pick) ? fields.pick : [fields?.pick]).filter((label) => typeof label === "string" && labels.has(label));
    return isSeveral(fields) ? [...new Set(pick)] : pick.slice(0, 1);
  }

  /** A card's question, or words for it when it has none. */
  const questionOf = (fields) => text(fields?.question).trim() || "A question";

  // ---- Answers, and the Decided list.

  /** The message Accept sends into the chat: which card it answers, its question, then the answer. */
  function answerMessage(card, answer) {
    return `Answer to card ${card.id}, “${questionOf(card.fields)}”:\n${answer}`;
  }

  /** The card and answer in a message `answerMessage` made, or `null`. */
  function readAnswerMessage(message) {
    const found = /^Answer to card (\S+), “[\s\S]*?”:\n([\s\S]*)$/.exec(text(message));
    return found ? { cardId: found[1], answer: found[2].trim() } : null;
  }

  /**
   * What a grilling chat has asked and decided, from its events (apps spec "Chat events") and the answers sent from
   * this page that the chat hasn't given back yet (`sent`: card id to `{ answer, at }`, `at` the number of events when
   * sent). Gives the Choice cards in the order first shown, `{ id, fields, at }` each (`at` where last shown or
   * changed); each one's latest answer, `{ answer, at }`, by card id; the Decided list, `{ id, question, answer }` in the
   * cards' order; and the cards still open, oldest first. A card the AI changed after its answer is open again.
   */
  function readGrilling(events, sent = {}) {
    const cards = [];
    const byId = new Map();
    const answers = {};
    const answer = (id, words, at) => {
      if (typeof id !== "string" || words === "") return;
      if (!answers[id] || answers[id].at <= at) answers[id] = { answer: words, at };
    };
    (Array.isArray(events) ? events : []).forEach((event, at) => {
      if (event?.kind === "card_shown") {
        const card = record(event.card);
        if (!card || card.type !== "choice" || typeof card.id !== "string") return;
        const fields = record(card.fields) ?? {};
        if (byId.has(card.id)) Object.assign(byId.get(card.id), { fields, at });
        else {
          const kept = { id: card.id, fields, at };
          byId.set(card.id, kept);
          cards.push(kept);
        }
      } else if (event?.kind === "card_answered") {
        answer(event.cardId, text(event.text).trim(), at);
      } else if (event?.kind === "user_message" && event.fromApp) {
        const read = readAnswerMessage(event.text);
        if (read) answer(read.cardId, read.answer, at);
      }
    });
    for (const [id, each] of Object.entries(record(sent) ?? {})) answer(id, text(each?.answer).trim(), typeof each?.at === "number" ? each.at : 0);
    const answered = (card) => answers[card.id] !== undefined && answers[card.id].at >= card.at;
    return {
      cards,
      answers,
      decided: cards.filter(answered).map((card) => ({ id: card.id, question: questionOf(card.fields), answer: answers[card.id].answer })),
      open: cards.filter((card) => !answered(card)).map((card) => card.id),
    };
  }

  /**
   * What the card shows chosen when it comes up: the AI's pick for an open card; for a reopened one, its answer, as
   * the options it names, or else as the user's own words.
   */
  function startingChoice(card, previous) {
    const fields = card.fields;
    if (previous === undefined || previous === null) return { picked: pickOf(fields), own: "" };
    const labels = choiceOptions(fields).map((each) => each.label);
    if (labels.includes(previous)) return { picked: [previous], own: "" };
    if (isSeveral(fields)) {
      const parts = previous.split(", ");
      if (parts.length > 0 && parts.every((part) => labels.includes(part))) return { picked: parts, own: "" };
    }
    return { picked: [], own: previous };
  }

  /** The answer Accept sends: the user's own words if any, else the options picked, in the card's order; `""` for none. */
  function chosenAnswer(card, picked, own) {
    if (text(own).trim() !== "") return own.trim();
    const order = choiceOptions(card.fields).map((each) => each.label);
    return order.filter((label) => picked.includes(label)).join(", ");
  }

  // ---- What Workshop sends into the chat.

  /** The first message of a grilling chat. */
  function startMessage(repo, idea) {
    return `Grill me about this, for ${repo}, one question at a time:\n\n${idea.trim()}`;
  }

  /** Write spec's message. */
  const SPEC_REQUEST =
    "Write the spec from what we decided, as a draft for me to edit in Workshop: reply with it in one ```spec block, its first line `# ` and its title, then its text. Publish nothing.";

  /** Cut tickets' message, naming the spec when it is published. */
  function ticketsRequest(spec) {
    return `Cut ${spec ? `the spec, #${spec.number},` : "what we decided"} into tickets, as a draft for me to edit in Workshop: reply with one \`\`\`tickets block holding a JSON array, in the order you suggest they are queued, each \`{ "title", "body", "blockedBy" }\`, \`blockedBy\` listing the tickets it waits on by their place in the array, from 1, or an issue already on GitHub as "#12". Cut tickets that each leave the checks green where they can. Publish nothing.`;
  }

  /** What Workshop tells the chat once it has published (`spec`, `tickets`) or updated the spec (`spec-updated`), with no turn started (`ui/update-model-context`). */
  function publishedContext(kind, numbers) {
    if (kind === "spec") return `The user OK'd the spec draft, and Workshop published it as #${numbers[0]}.`;
    if (kind === "spec-updated") return `The user edited the spec and OK'd it, and Workshop updated #${numbers[0]} with it.`;
    return `The user OK'd the tickets, and Workshop published them as ${numbers.map((n) => `#${n}`).join(", ")}, queued in that order.`;
  }

  // ---- Drafts.

  /** The text of the last fenced block of `kind` (```spec, ```tickets) in an agent's message, or `null`. */
  function fenced(message, kind) {
    const pattern = new RegExp("```" + kind + "[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n?```", "g");
    let found = null;
    for (const match of text(message).matchAll(pattern)) found = match[1];
    return found;
  }

  /** A spec draft from a ```spec block: its title (the first line's heading) and body. */
  function readSpec(block) {
    const lines = block.replace(/^\s*\n/, "").split("\n");
    const heading = /^#{1,6}\s+(.*)$/.exec(lines[0] ?? "");
    return heading ? { title: heading[1].trim(), body: lines.slice(1).join("\n").trim() } : { title: "", body: block.trim() };
  }

  /**
   * A tickets draft from a ```tickets block: each ticket `{ key, title, body, blockedBy }`, in the suggested queue order,
   * `blockedBy` holding the keys of other tickets in the draft and the numbers of issues already on GitHub. Throws, in
   * words, when the block isn't a list of tickets.
   */
  function readTickets(block) {
    let value;
    try {
      value = JSON.parse(block);
    } catch {
      throw new Error("The AI's tickets aren't JSON Workshop can read.");
    }
    const list = Array.isArray(value) ? value : Array.isArray(record(value)?.tickets) ? value.tickets : null;
    if (!list || list.length === 0) throw new Error("The AI's draft holds no tickets.");
    const keys = list.map((_, at) => `t${at + 1}`);
    return list.map((each, at) => {
      const ticket = record(each) ?? {};
      const blockedBy = (Array.isArray(ticket.blockedBy) ? ticket.blockedBy : []).flatMap((ref) => {
        const read = readRef(ref, keys.length);
        if (read === null) return [];
        return [typeof read === "number" && read < 0 ? keys[-read - 1] : read];
      });
      return { key: keys[at], title: text(ticket.title).trim(), body: text(ticket.body).trim(), blockedBy: [...new Set(blockedBy)] };
    });
  }

  /** A blocked-by reference: a place in the draft from 1, as `-place`; an issue on GitHub (`#12`), as its number; or `null`. */
  function readRef(ref, count) {
    if (typeof ref === "number" && Number.isInteger(ref) && ref >= 1 && ref <= count) return -ref;
    const words = text(ref).trim();
    const issue = /^#(\d+)$/.exec(words);
    if (issue) return Number(issue[1]);
    const place = /^(\d+)$/.exec(words);
    return place && Number(place[1]) >= 1 && Number(place[1]) <= count ? -Number(place[1]) : null;
  }

  /**
   * The latest draft of `kind` (`spec` or `tickets`) the AI wrote in the chat, at or after event `from`: `{ at, spec }`
   * or `{ at, tickets }`, or `{ at, error }` when it can't be read; `null` for none.
   */
  function draftOf(events, kind, from = 0) {
    const list = Array.isArray(events) ? events : [];
    for (let at = list.length - 1; at >= Math.max(0, from); at--) {
      const event = list[at];
      if (event?.kind !== "agent_message") continue;
      const block = fenced(event.text, kind);
      if (block === null) continue;
      if (kind === "spec") return { at, spec: readSpec(block) };
      try {
        return { at, tickets: readTickets(block) };
      } catch (error) {
        return { at, error: error.message };
      }
    }
    return null;
  }

  // ---- Editing a tickets draft.

  /** A ticket's blocked-by links in words: the places of the draft's tickets, from 1, and `#n` for issues on GitHub. */
  function blockedByText(ticket, tickets) {
    return ticket.blockedBy
      .map((ref) => (typeof ref === "number" ? `#${ref}` : String(tickets.findIndex((each) => each.key === ref) + 1)))
      .join(", ");
  }

  /** Blocked-by links typed as `blockedByText` gives them: `{ blockedBy }`, or `{ error }` in words. */
  function readBlockedByText(words, tickets) {
    const parts = text(words).split(/[\s,]+/).filter(Boolean);
    const blockedBy = [];
    for (const part of parts) {
      const read = readRef(part, tickets.length);
      if (read === null) return { error: `“${part}” is neither a ticket's place here, from 1 to ${tickets.length}, nor an issue such as #12.` };
      blockedBy.push(typeof read === "number" && read < 0 ? tickets[-read - 1].key : read);
    }
    return { blockedBy: [...new Set(blockedBy)] };
  }

  /** The draft with one ticket moved up (`-1`) or down (`1`) in the queue order. */
  function moveTicket(tickets, key, by) {
    const from = tickets.findIndex((each) => each.key === key);
    const to = from + by;
    if (from === -1 || to < 0 || to >= tickets.length) return tickets;
    const moved = [...tickets];
    moved.splice(to, 0, ...moved.splice(from, 1));
    return moved;
  }

  /** The draft with one ticket taken out, and the links to it. */
  function removeTicket(tickets, key) {
    return tickets.filter((each) => each.key !== key).map((each) => ({ ...each, blockedBy: each.blockedBy.filter((ref) => ref !== key) }));
  }

  /** What stops a tickets draft being published, in words: none when it can be. */
  function ticketProblems(tickets) {
    const problems = [];
    if (tickets.length === 0) problems.push("There are no tickets.");
    tickets.forEach((ticket, at) => {
      const name = `Ticket ${at + 1}`;
      if (ticket.title.trim() === "") problems.push(`${name} has no title.`);
      for (const ref of ticket.blockedBy) {
        if (typeof ref === "number") continue;
        const place = tickets.findIndex((each) => each.key === ref);
        if (place === -1) problems.push(`${name} is blocked by a ticket no longer in the draft.`);
        else if (place === at) problems.push(`${name} is blocked by itself.`);
        else if (place > at) problems.push(`${name} is blocked by ticket ${place + 1}, which is queued after it: move it up, or take the link out.`);
      }
    });
    return problems;
  }

  /** The number of an issue `issue_write`'s `create` made: its `number`, or the last part of its `url`. */
  function createdNumber(value) {
    const made = record(value);
    if (typeof made?.number === "number") return made.number;
    const found = /\/issues\/(\d+)(?:$|[?#])/.exec(text(made?.url) || text(made?.html_url));
    return found ? Number(found[1]) : null;
  }

  return {
    choiceOptions,
    isSeveral,
    answersHere,
    pickOf,
    questionOf,
    answerMessage,
    readAnswerMessage,
    readGrilling,
    startingChoice,
    chosenAnswer,
    startMessage,
    SPEC_REQUEST,
    ticketsRequest,
    publishedContext,
    draftOf,
    blockedByText,
    readBlockedByText,
    moveTicket,
    removeTicket,
    ticketProblems,
    createdNumber,
  };
});
