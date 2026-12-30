# Workshop

Agent instructions for this repo. The app follows the AIOE's apps spec, in a local AIOE checkout at `../AIOE` (or `AIOE_HOME`). Read that repo's `GLOSSARY.md` for the words, and [ADR-0025](../AIOE/docs/adr/0025-workshop-software-work-in-ometto.md) for what Workshop is.

## Issues

Its tickets live in this repository's GitHub issues, `Peatti/aioe-workshop`, with the AIOE's five triage labels. The parent is `Peatti/aioe#287`: read its decisions and rules before a ticket.

## Checks

- `npm run check` runs every test. It is what the AFK runner runs at a merge, after `npm ci`.
- Keep `package-lock.json` committed and in step with `package.json`: `npm ci` fails without it, and then so does every merge. After changing dependencies, run `npm install`.
- Use only made-up repositories, issues and people in tests, fixtures, examples and screenshots. Never call the real GitHub from a test.
