import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const core = await import(path.join(here, "dist/core.mjs"));
const ext = (await import(path.join(here, "extension.js"))).default;

// 1. Custom words parsing & application
const parsed = core.parseCustomWordsText("# comment\nPostgreSQL = post gres, postgres\nHIPAA = hippa\nZettelkasten\n");
assert.equal(parsed.length, 3);
assert.equal(parsed[0].word, "PostgreSQL");
assert.deepEqual(parsed[0].heard, ["post gres", "postgres"]);

const cleaned = core.writeMine("i use post gres and hippa notes", { words: parsed, texts: [] });
assert.match(cleaned, /PostgreSQL/);
assert.match(cleaned, /HIPAA/);

// 2. Desktop custom-words.json compatibility
const jsonStr = core.buildDesktopCustomWordsJson(parsed);
const exported = JSON.parse(jsonStr);
assert.equal(exported.version, 1);
assert.equal(exported.words.length, 3);
assert.equal(exported.words[0].spelling, "PostgreSQL");
assert.deepEqual(exported.words[0].spoken, ["post gres", "postgres"]);

// 3. Roam page title extraction & deduplication
const titles = core.extractRoamPageTitles([["Zettelkasten"], ["zettelkasten"], ["AI"], ["Clinical Notes"], [42]]);
assert.deepEqual(titles, ["Zettelkasten", "Clinical Notes"]);

// 4. Timestamped child block formatting + free limit upgrade link
const blocks = core.formatRoamSegments(
  [
    { startSec: 0, text: "First point from the interview." },
    { startSec: 65, text: "Second point with action items." },
  ],
  true,
  60
);
assert.equal(blocks.length, 3);
assert.equal(blocks[0], "**[00:00]** First point from the interview.");
assert.equal(blocks[1], "**[01:05]** Second point with action items.");
assert.match(blocks[2], /https:\/\/yapapp\.cc\/pricing\?utm_source=roam-depot/);

// 5. Roam Depot default export contract & lifecycle teardown
assert.equal(typeof ext.onload, "function");
assert.equal(typeof ext.onunload, "function");

const addedCommands = [];
const removedCommands = [];
let createdPanel = null;

const fakeExtensionAPI = {
  settings: {
    get: () => undefined,
    set: async () => undefined,
    panel: {
      create: (cfg) => {
        createdPanel = cfg;
      },
    },
  },
  ui: {
    commandPalette: {
      addCommand: ({ label }) => addedCommands.push(label),
      removeCommand: ({ label }) => removedCommands.push(label),
    },
  },
};

ext.onload({ extensionAPI: fakeExtensionAPI });
assert.equal(createdPanel?.tabTitle, "Yap Offline Dictation");
assert.equal(addedCommands.length, 5);
ext.onunload();
assert.equal(removedCommands.length, 5);

// 6. Verify required Roam Depot files exist
for (const reqFile of ["extension.js", "extension.css", "README.md", "CHANGELOG.md", "LICENSE"]) {
  assert.ok(fs.existsSync(path.join(here, reqFile)), `Missing required Roam Depot file: ${reqFile}`);
}

console.log("All 6 roam/ automated tests passed.");
