// What the page's tests share: the AIOE apps test kit from a local checkout (AIOE_HOME, else ../AIOE beside this
// repository), and why they skip without one. See the test kit's README, section 5.

const { existsSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { pathToFileURL } = require("node:url");

const APP = resolve(__dirname, "..");
const AIOE = resolve(process.env.AIOE_HOME || join(APP, "..", "AIOE"));
const KIT = join(AIOE, "spec", "apps", "test-kit", "index.ts");

/** Why tests of a TypeScript file in the AIOE checkout are skipped, or false: no checkout, or a Node that can't run it. */
function skipWithout(file) {
  if (!process.features.typescript) return `Node ${process.version} can't run the AIOE's TypeScript: use Node 24`;
  return existsSync(file) ? false : `no AIOE checkout at ${AIOE}: set AIOE_HOME`;
}

/** Why the page's tests are skipped, or false. */
const skip = skipWithout(KIT);

/**
 * How long `poll` keeps trying by default. The kit's own second is Vitest's; on a machine running other checks beside
 * these, the fake host's browser can take longer than that to answer, as long as the 10 seconds the tests wait for
 * elements.
 */
const POLL_TIMEOUT_MS = 10_000;

/** The kit: startFakeHost, expect, poll (with POLL_TIMEOUT_MS) and the rest. */
async function kit() {
  const module = await import(pathToFileURL(KIT).href);
  return { ...module, poll: (read, options = {}) => module.poll(read, { timeout: POLL_TIMEOUT_MS, ...options }) };
}

module.exports = { APP, AIOE, KIT, skip, skipWithout, kit };
