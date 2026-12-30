# Workshop

An app for the [AIOE](https://github.com/Peatti/aioe): software work in Ometto, from grilling to AFK runs. Pick a project, see its GitHub issues as a board with the Queue pinned first, grill a feature one Choice card at a time, write the spec, cut the tickets, and run the queue overnight.

Being built. So far: the package (`app.yaml`, asking for the apps spec 0.10's `projects` ability and the `github` connector's tools), a project picker with **Add**, which lists your GitHub repositories and adds one, and the Issues page: the Queue pinned first (empty until it is built), then Needs triage, Ready for agent, Ready for human and Needs info (`wontfix` hidden), with milestone colours and a filter, blocked-by chips, drag to change a label with Undo, and a card opening to its body and comments. On a phone, one column at a time, swiped, and a long press to move a ticket.

What it is: [ADR-0025](https://github.com/Peatti/aioe/blob/main/docs/adr/0025-workshop-software-work-in-ometto.md) and the parent issue, [Peatti/aioe#287](https://github.com/Peatti/aioe/issues/287). Its own tickets are in this repository's issues.

## Checks

`npm run check` runs every test (`node --test`, Node 22 or later, nothing to install). The tests that use the AIOE's apps test kit need Node 24 and a local AIOE checkout, `AIOE_HOME` or else `../AIOE` beside this folder, with its packages and Chromium installed ([the test kit's README](https://github.com/Peatti/aioe/blob/main/spec/apps/test-kit/README.md#5-from-an-apps-own-repository)). Without one they are skipped, saying why. The kit's fake host doesn't yet answer `aioe/projects.*` or have a `github` connector, so [`test/fake-workshop.js`](test/fake-workshop.js) answers those in its page from made-up projects and issues. `npm run app-check` runs the kit's app checks.

## Licence

MIT. See [`LICENSE`](LICENSE).
