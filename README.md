# Workshop

An app for the [AIOE](https://github.com/Peatti/aioe): software work in Ometto, from grilling to AFK runs. Pick a project, see its GitHub issues as a board with the Queue pinned first, grill a feature one Choice card at a time, write the spec, cut the tickets, and run the queue overnight.

Being built. What it is: [ADR-0025](https://github.com/Peatti/aioe/blob/main/docs/adr/0025-workshop-software-work-in-ometto.md) and the parent issue, [Peatti/aioe#287](https://github.com/Peatti/aioe/issues/287). Its own tickets are in this repository's issues.

## Checks

`npm run check` runs every test (`node --test`, Node 22 or later, nothing to install). The tests that use the AIOE's apps test kit need Node 24 and a local AIOE checkout, `AIOE_HOME` or else `../AIOE` beside this folder, with its packages and Chromium installed ([the test kit's README](https://github.com/Peatti/aioe/blob/main/spec/apps/test-kit/README.md#5-from-an-apps-own-repository)). Without one they are skipped, saying why.

## Licence

MIT. See [`LICENSE`](LICENSE).
