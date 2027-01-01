// Workshop's grilling logic, with no page and no host (ADR-0025, "Grilling" and "From grilling to tickets"): the Choice
// cards a grilling chat's AI shows, which come to the app as chat events (apps spec `cards`), their answers and so the
// Decided list, the messages the app sends into the chat, the summary the AI ends the grilling with, and the drafts of
// a spec and of tickets the AI writes in it.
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

  /** A card's question on one line, as a message names it. */
  const questionLine = (fields) => questionOf(fields).replace(/\s+/g, " ");

  /** The message that answers one card: which card it answers, its question, then the answer. */
  function answerMessage(card, answer) {
    return `Answer to card ${card.id}, “${questionLine(card.fields)}”:\n${answer}`;
  }

  /**
   * The message a round's answers go in, together: `entries` is `{ card, answer }` each, in the round's order. One
   * answer is `answerMessage`'s alone.
   */
  function roundMessage(entries) {
    if (entries.length === 1) return answerMessage(entries[0].card, entries[0].answer);
    return `Answers to this round:\n\n${entries.map(({ card, answer }) => answerMessage(card, answer)).join("\n\n")}`;
  }

  /** The answers in a message `answerMessage` or `roundMessage` made, `{ cardId, answer }` each, in order: none for another message. */
  function readAnswers(message) {
    const words = withoutWrapUp(text(message));
    const body = words.startsWith("Answers to this round:\n") ? words.slice("Answers to this round:\n".length).replace(/^\s+/, "") : words;
    if (!body.startsWith("Answer to card ")) return [];
    // A question may run over lines in a message from before rounds, so a head ends at its closing quote and colon.
    const heads = [...body.matchAll(/(?:^|\n)Answer to card (\S+), “[\s\S]*?”:\n/g)];
    if (heads.length === 0 || heads[0].index !== 0) return [];
    return heads.flatMap((head, at) => {
      const answer = body.slice(head.index + head[0].length, at + 1 < heads.length ? heads[at + 1].index : body.length).trim();
      return answer === "" ? [] : [{ cardId: head[1], answer }];
    });
  }

  /** The card and answer in a message `answerMessage` made, or `null`: the first of a round's. */
  function readAnswerMessage(message) {
    return readAnswers(message)[0] ?? null;
  }

  /**
   * Where the AI's turn running now started, the place of the message that started it in the events; `null` when none
   * is running: a turn runs from a message sent into the chat until it ends or fails.
   */
  function turnRunningFrom(events) {
    let from = null;
    (Array.isArray(events) ? events : []).forEach((event, at) => {
      if (event?.kind === "user_message") from = from ?? at;
      else if (event?.kind === "turn_ended" || event?.kind === "turn_failed") from = null;
    });
    return from;
  }

  /**
   * What a grilling chat has asked and decided, from its events (apps spec "Chat events"), the answers sent from this
   * page that the chat hasn't given back yet (`sent`: card id to `{ answer, at }`, `at` the number of events when
   * sent), and the round's answers given here and not sent yet (`held`, the same). Gives:
   *
   * - `cards`: the Choice cards in the order first shown, `{ id, fields, at, first }` each (`at` where last shown or
   *   changed, `first` where first shown);
   * - `answers`: each card's latest answer sent or given in the chat, `{ answer, at }`, by card id;
   * - `decided`: the Decided list, `{ id, question, answer }` in the cards' order;
   * - `preparing`: whether the AI's turn is running, and `waiting`, the cards it has shown in it so far: they come up
   *   once it ends;
   * - `open`: the cards up and not answered, oldest first (a card the AI changed after its answer is open again);
   * - `round`: those of them Workshop's card answers, in order, and `held`, the round's answers not sent yet that still
   *   stand, by card id: an answer held before the AI changed its card no longer does.
   */
  function readGrilling(events, sent = {}, held = {}) {
    const list = Array.isArray(events) ? events : [];
    const cards = [];
    const byId = new Map();
    const answers = {};
    const answer = (id, words, at) => {
      if (typeof id !== "string" || words === "") return;
      if (!answers[id] || answers[id].at <= at) answers[id] = { answer: words, at };
    };
    list.forEach((event, at) => {
      if (event?.kind === "card_shown") {
        const card = record(event.card);
        if (!card || card.type !== "choice" || typeof card.id !== "string") return;
        const fields = record(card.fields) ?? {};
        if (byId.has(card.id)) Object.assign(byId.get(card.id), { fields, at });
        else {
          const kept = { id: card.id, fields, at, first: at };
          byId.set(card.id, kept);
          cards.push(kept);
        }
      } else if (event?.kind === "card_answered") {
        answer(event.cardId, text(event.text).trim(), at);
      } else if (event?.kind === "user_message" && event.fromApp) {
        for (const read of readAnswers(event.text)) answer(read.cardId, read.answer, at);
      }
    });
    for (const [id, each] of Object.entries(record(sent) ?? {})) answer(id, text(each?.answer).trim(), typeof each?.at === "number" ? each.at : 0);
    const answered = (card) => answers[card.id] !== undefined && answers[card.id].at >= card.at;
    const from = turnRunningFrom(list);
    const up = (card) => from === null || card.first < from;
    const open = cards.filter((card) => up(card) && !answered(card));
    const round = open.filter((card) => answersHere(card.fields)).map((card) => card.id);
    const heldNow = {};
    for (const id of round) {
      const each = record(record(held)?.[id]);
      const words = text(each?.answer).trim();
      const at = typeof each?.at === "number" ? each.at : -1;
      if (words !== "" && at >= byId.get(id).at) heldNow[id] = { answer: words, at };
    }
    return {
      cards,
      answers,
      decided: cards.filter(answered).map((card) => ({ id: card.id, question: questionOf(card.fields), answer: answers[card.id].answer })),
      preparing: from !== null,
      waiting: cards.filter((card) => !up(card)).map((card) => card.id),
      open: open.map((card) => card.id),
      round,
      held: heldNow,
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

  /**
   * The first message of a grilling chat: it asks for rounds, every question that can be asked now in one turn, as
   * Workshop shows them together once the turn ends and sends their answers back together.
   */
  function startMessage(repo, idea) {
    return `Grill me about this, for ${repo}, in rounds: ask every question you can without guessing at an answer still to come, each as its own Choice card, all in this turn, then wait for the round's answers. Questions that depend on them come in the next round.\n\n${idea.trim()}`;
  }

  /**
   * The skills Write spec and To tickets send their messages with (apps spec 0.13, `_meta["aioe/skill"]`): the user's
   * own, which have `disable-model-invocation`, so the AI doesn't start them itself.
   */
  const SKILLS = { spec: "to-spec", tickets: "to-tickets" };

  /**
   * Workshop's rules for a draft, which come before whatever the skill says: a draft in one block and nothing
   * published, the skill's questions as Choice cards first, the draft read through, and nothing else in the chat.
   */
  function draftRules(kind, skill, asks) {
    const block = `\`\`\`${kind}`;
    return [
      skill ? "Workshop's rules come first, whatever the skill says:" : "Workshop's rules:",
      `- Publish nothing: make no issue, set no label, post no comment${skill ? ", whatever the skill says about publishing or labels" : ""}. Workshop publishes the draft once I've edited it and OK'd it.`,
      `- Ask me anything you need to first${skill ? `, the skill's questions too (${asks})` : ` (${asks})`}, each as its own Choice card, all in one turn, then wait for my answers. Then write the draft: don't sum up again.`,
      "- Read your draft through before you send it, and fix anything broken or left out, so there's nothing left for me to fix.",
      `- Put nothing in the chat but the ${block} block and one short line: I read and edit the draft in Workshop.`,
    ].join("\n");
  }

  /** Write spec's message: with the `to-spec` skill, or, for `null`, in Workshop's own words. */
  function specRequest(skill = SKILLS.spec) {
    return `Write the spec from what we decided, ${skill ? `with the ${skill} skill, ` : ""}as a draft for me to edit in Workshop: reply with it in one \`\`\`spec block, its first line \`# \` and its title, then its text.\n\n${draftRules("spec", skill, "the test seams, say")}`;
  }

  /** Cut tickets' message, naming the spec when it is published: with the `to-tickets` skill, or, for `null`, in Workshop's own words. */
  function ticketsRequest(spec, skill = SKILLS.tickets) {
    return `Cut ${spec ? `the spec, #${spec.number},` : "what we decided"} into tickets, ${skill ? `with the ${skill} skill, ` : ""}as a draft for me to edit in Workshop: reply with one \`\`\`tickets block holding a JSON array, in the order you suggest they are queued, each \`{ "title", "body", "blockedBy" }\`, \`blockedBy\` listing the tickets it waits on by their place in the array, from 1, or an issue already on GitHub as "#12". Cut tickets that each leave the checks green where they can.\n\n${draftRules("tickets", skill, "the tickets' size, say")}`;
  }

  /** What Workshop tells the chat once it has published (`spec`, `tickets`) or updated the spec (`spec-updated`), with no turn started (`ui/update-model-context`). */
  function publishedContext(kind, numbers) {
    if (kind === "spec") return `The user OK'd the spec draft, and Workshop published it as #${numbers[0]}.`;
    if (kind === "spec-updated") return `The user edited the spec and OK'd it, and Workshop updated #${numbers[0]} with it.`;
    return `The user OK'd the tickets, and Workshop published them as ${numbers.map((n) => `#${n}`).join(", ")}, queued in that order.`;
  }

  /** Wrap up's message: the AI is asked to summarise now, in one ```summary block. */
  const WRAP_UP_REQUEST =
    'Wrap up now: summarise what we agreed, for me to check in Workshop, in one ```summary block holding JSON, { "agreed": [{ "topic", "text" }], "assumed": ["..."] }, with a short line around it. Put anything you settled without asking me in "assumed". If something must still be asked first, ask it as Choice cards, then summarise.';

  /** Whether a message is Wrap up's: the request alone, or after the round's answers given so far (`wrapUpMessage`). */
  const isWrapUp = (message) => text(message) === WRAP_UP_REQUEST || text(message).endsWith(`\n\n${WRAP_UP_REQUEST}`);

  /** A message with Wrap up's request taken off its end, leaving the answers it carries. */
  const withoutWrapUp = (message) => (isWrapUp(message) ? message.slice(0, -WRAP_UP_REQUEST.length).trimEnd() : message);

  /** Wrap up's message, with the round's answers given so far first (`entries` as `roundMessage` takes them), so none is lost. */
  const wrapUpMessage = (entries) => (entries.length === 0 ? WRAP_UP_REQUEST : `${roundMessage(entries)}\n\n${WRAP_UP_REQUEST}`);

  /** Whether the AI's turn running now answers Wrap up. */
  function wrappingUp(events) {
    const from = turnRunningFrom(events);
    return from !== null && isWrapUp(events[from]?.text);
  }

  // ---- The summary.

  /**
   * A summary from a ```summary block: `{ agreed, assumed }`, `agreed` each `{ topic, text }`, `assumed` each in words.
   * Throws, in words, when the block isn't one.
   */
  function readSummaryBlock(block) {
    let value;
    try {
      value = JSON.parse(block);
    } catch {
      throw new Error("The AI's summary isn't JSON Workshop can read.");
    }
    const summary = record(value);
    if (!summary || (summary.agreed !== undefined && !Array.isArray(summary.agreed)) || (summary.assumed !== undefined && !Array.isArray(summary.assumed))) {
      throw new Error("The AI's summary isn't one Workshop can read.");
    }
    const agreed = (summary.agreed ?? []).flatMap((each) => {
      if (typeof each === "string") return each.trim() ? [{ topic: "", text: each.trim() }] : [];
      const row = { topic: text(record(each)?.topic).trim(), text: text(record(each)?.text).trim() };
      return row.topic || row.text ? [row] : [];
    });
    const assumed = (summary.assumed ?? []).flatMap((each) => (text(each).trim() ? [text(each).trim()] : []));
    if (agreed.length === 0 && assumed.length === 0) throw new Error("The AI's summary is empty.");
    return { agreed, assumed };
  }

  /**
   * The summary to show at the end of grilling, from the chat's events, or `null`: the latest ```summary block the AI
   * wrote, `{ at, agreed, assumed }`, or, when it can't be read, `{ at, error, text }`, the block's text to show plainly.
   * When the AI answered Wrap up with no block and no question, its reply is shown plainly the same way, once its turn
   * has ended: the user is never left with nothing.
   */
  function readSummary(events) {
    const list = Array.isArray(events) ? events : [];
    let found = null;
    let wrapUp = null;
    list.forEach((event, at) => {
      if (event?.kind === "user_message" && event.fromApp && isWrapUp(event.text)) wrapUp = { at, reply: [], cards: false, ended: false };
      else if (wrapUp && !wrapUp.ended) {
        if (event?.kind === "agent_message") wrapUp.reply.push({ at, text: text(event.text).trim() });
        else if (event?.kind === "card_shown") wrapUp.cards = true;
        else if (event?.kind === "turn_ended" || event?.kind === "turn_failed") wrapUp.ended = true;
      }
      if (event?.kind !== "agent_message") return;
      const block = fenced(event.text, "summary");
      if (block === null) {
        // A block never closed can't be read, but is still shown.
        const open = /```summary[ \t]*\r?\n([\s\S]*)$/.exec(text(event.text));
        if (open) found = { at, error: "The AI's summary block isn't closed.", text: open[1].trim() };
        return;
      }
      try {
        found = { at, ...readSummaryBlock(block) };
      } catch (error) {
        found = { at, error: error.message, text: block.trim() };
      }
    });
    if (wrapUp && wrapUp.ended && !wrapUp.cards && (found === null || found.at < wrapUp.at)) {
      const said = wrapUp.reply.filter((each) => each.text !== "");
      if (said.length > 0) return { at: said.at(-1).at, error: "The AI answered Wrap up with no summary Workshop can read.", text: said.map((each) => each.text).join("\n\n") };
    }
    return found;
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
    roundMessage,
    readAnswers,
    readAnswerMessage,
    turnRunningFrom,
    readGrilling,
    startingChoice,
    chosenAnswer,
    startMessage,
    SKILLS,
    specRequest,
    ticketsRequest,
    publishedContext,
    WRAP_UP_REQUEST,
    wrapUpMessage,
    wrappingUp,
    readSummary,
    draftOf,
    blockedByText,
    readBlockedByText,
    moveTicket,
    removeTicket,
    ticketProblems,
    createdNumber,
  };
});
