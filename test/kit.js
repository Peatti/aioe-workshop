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

/** The kit: startFakeHost, expect, poll and the rest. */
function kit() {
  return import(pathToFileURL(KIT).href);
}

module.exports = { APP, AIOE, KIT, skip, skipWithout, kit };
