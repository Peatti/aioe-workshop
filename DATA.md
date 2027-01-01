# Workshop's data

Workshop keeps its grillings, and what you have seen of finished runs, in one brain branch, `workshop`: what it would lose when it closes. Its issues are on GitHub, and its projects, queues and runs are the engine's. What a grilling asked and decided is read from the chat each time, so it isn't kept here; only the answers to a round not sent yet are.

## `workshop/grilling/<chat>`

One note per grilling chat, at `workshop/grilling/<chat>`, where `<chat>` is the chat's session ID in lowercase with every run of other characters than letters and digits made a hyphen. Workshop makes it when there is something to keep, and writes it again after each change, and while publishing, after each issue it makes. A note looks like this:

````markdown
---
title: "Grilling: Keep the kettle's boil times"
chat: "chat-grill-1"
---
# Grilling: Keep the kettle's boil times

Workshop's record of this grilling chat: the drafts as you left them, and what was published from them. Workshop writes only the block below; `DATA.md` in Workshop's package says what it holds.

```workshop-grilling
{
  "idea": "Keep the kettle's boil times",
  "project": { "name": "kettle", "repo": "ada-example/kettle" },
  "spec": { "number": 7, "repo": "ada-example/kettle", "title": "Boil times", "body": "…", "from": 4 },
  "drafts": {
    "spec": { "project": { "name": "kettle", "repo": "ada-example/kettle" }, "title": "Boil times", "body": "…", "from": 4, "number": 7 },
    "tickets": {
      "project": { "name": "kettle", "repo": "ada-example/kettle" },
      "from": 9,
      "tickets": [
        { "key": "t1", "title": "Keep boil times in a file", "body": "…", "blockedBy": [] },
        { "key": "t2", "title": "Show the last boil", "body": "…", "blockedBy": ["t1", 2] }
      ],
      "published": { "t1": { "number": 8, "title": "Keep boil times in a file", "body": "…" } },
      "linked": [],
      "queued": []
    }
  },
  "round": { "c12": { "answer": "Celsius", "at": 31 } }
}
```
````

Workshop makes the note with that title, heading and line, and afterwards changes only the block. The block, fenced as `workshop-grilling`, holds one JSON object:

| Part | Meaning |
|------|---------|
| `idea` | What the user typed before Start grilling, which the chat began with. |
| `project` | The project the chat was started in, `{ name, repo }`: its drafts publish there. |
| `spec` | The spec published from the chat: its issue's `number` and `repo`, and the `title` and `body` it has on GitHub as Workshop last published them. `from` is the place, from 0, of the AI's message in the chat's events that the spec was drafted from. The tickets cut from the chat are its sub-issues. |
| `drafts.spec` | The spec draft as the user left it: `project`, `title`, `body` and `from` as above. With `number`, it is the published spec, and OK'ing it updates that issue; without, OK'ing it makes a new one. |
| `drafts.tickets` | The tickets draft as the user left it, in queue order. Each ticket has a `key`, unique in the draft, a `title`, a `body`, and `blockedBy`: other tickets' keys, and the numbers of issues already on GitHub. |
| `drafts.tickets.published` | How far publishing got: by ticket key, the issue it was made as (`number`), with the `title` and `body` it has on GitHub. OK'ing the draft makes only the tickets not here, and updates those here whose title or text was edited. |
| `drafts.tickets.linked` | The blocked-by links made, each the issue's number, `<`, and the number of the issue it is blocked by: `"9<8"` is #9 blocked by #8. |
| `drafts.tickets.queued` | The issues queued from the draft. OK'ing it queues only the rest. |
| `round` | The answers given to the round of questions up now and not sent into the chat yet, by the card's id: the `answer` in words, and `at`, how many events the chat had when it was given. An answer given before the AI last changed its card no longer stands. Empty once the round's answers are sent. |

Every part may be missing; Workshop reads what it can and leaves out what it can't (a draft without its tickets, a ticket without its `key`), and a note whose block isn't JSON starts its drafts afresh. It writes every part it knows, and keeps as they are anything else in the note, outside the block, and parts of the block it doesn't know.

## `workshop/ideas/<project>`

What the user typed for a project on the Grilling page before pressing Start grilling, at `workshop/ideas/<project>`, `<project>` the project's name made a path part as above. The note's text below its front matter and `# ` heading is the idea. Workshop writes the whole note as the user types, and empties it once the chat has started (the chat's note keeps the idea).

## `workshop/runs/<project>`

What the user has seen of a project's finished runs, for the Run finished card, at `workshop/runs/<project>`, `<project>` the project's name made a path part as above. Workshop makes it at the first Dismiss or step done, and writes it again after each, with what another device wrote since. A note looks like this:

````markdown
---
title: "Finished runs of kettle"
---
# Finished runs of kettle

Workshop's record of the Run finished card for this project: dismissed up to when, and the steps of What to do now done. Workshop writes only the block below; `DATA.md` in Workshop's package says what it holds.

```workshop-runs
{
  "dismissed": "2027-01-01T01:27:00.000Z",
  "done": { "run-9": ["tests", "close-10"] }
}
```
````

| Part | Meaning |
|------|---------|
| `dismissed` | The latest end (`endedAt`, ISO 8601) of the runs the card showed when the user pressed Dismiss. The card shows only runs that ended after it. Of two devices' notes, the later stands. |
| `done` | By run ID, the steps of What to do now the user has done, ticked off in place: `tests` (See which), `issue-<n>` (a ticket that failed or was held back, its issue opened), `push` (Try again pressed: once pushed, ticked), `app` (Update pressed: once the engine says no update waits, ticked, with Open) and `close-<n>` (the spec closed). |

Every part may be missing, and a block that isn't JSON reads as nothing dismissed. Workshop keeps as they are anything else in the note, and parts of the block it doesn't know.

Workshop never deletes a note. Notes in `workshop` it doesn't know are left alone.
