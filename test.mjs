import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const core = await import(path.join(here, "dist/core.mjs"));
const ext = (await import(path.join(here, "extension.js"))).default;

// 1. Non-empty block insertion never duplicates text (Review #1)
assert.equal(core.mergeBlockText("Meeting notes:", "Call Bob."), "Meeting notes: Call Bob.");
assert.equal(core.mergeBlockText("Meeting notes: ", "Call Bob."), "Meeting notes: Call Bob.");
assert.equal(core.mergeBlockText("Hello", "world."), "Hello world.");
assert.equal(core.mergeBlockText("", "Call Bob."), "Call Bob.");
assert.equal(core.mergeBlockText("Already ended.", ""), "Already ended.");

// 2. Unreadable block pull aborts instead of overwriting existing block text (Review #3)
assert.equal(core.resolveBlockInsertText(null, "Call Bob."), null);
assert.equal(core.resolveBlockInsertText(undefined, "Call Bob."), null);
assert.equal(core.resolveBlockInsertText({}, "Call Bob."), null);
assert.equal(core.resolveBlockInsertText({ ":block/string": 123 }, "Call Bob."), null);
assert.equal(core.resolveBlockInsertText({ ":block/string": "Meeting notes:" }, "Call Bob."), "Meeting notes: Call Bob.");
assert.equal(core.resolveBlockInsertText({ ":block/string": "" }, "Call Bob."), "Call Bob.");

// 3. Progress count never overflows to 3/2 (Recommended #5)
assert.equal(core.formatSpeechProgress({ stage: "transcribing", chunkIndex: 1, chunkCount: 2 }), "Yap: Transcribing locally (1/2)...");
assert.equal(core.formatSpeechProgress({ stage: "transcribing", chunkIndex: 2, chunkCount: 2 }), "Yap: Transcribing locally (2/2)...");
assert.equal(core.formatSpeechProgress({ stage: "transcribing", chunkIndex: 3, chunkCount: 2 }), "Yap: Transcribing locally (2/2)...");

// 4. Custom words and voice templates support both newline and semicolon separation (Recommended #1)
const parsed = core.parseCustomWordsText("# comment\nPostgreSQL = post gres, postgres; HIPAA = hippa\nZettelkasten\n");
assert.equal(parsed.length, 3);
assert.equal(parsed[0].word, "PostgreSQL");
assert.deepEqual(parsed[0].heard, ["post gres", "postgres"]);
assert.equal(parsed[1].word, "HIPAA");
assert.equal(parsed[2].word, "Zettelkasten");

const templates = core.parseSavedTextsText("standup => Yesterday / Today; signoff => Best, Yuma");
assert.equal(templates.length, 2);
assert.equal(templates[0].name, "standup");
assert.equal(templates[1].name, "signoff");

const cleaned = core.writeMine("i use post gres and hippa notes", { words: parsed, texts: [] });
assert.match(cleaned, /PostgreSQL/);
assert.match(cleaned, /HIPAA/);

// 5. Desktop custom-words.json compatibility
const jsonStr = core.buildDesktopCustomWordsJson(parsed);
const exported = JSON.parse(jsonStr);
assert.equal(exported.version, 1);
assert.equal(exported.words.length, 3);
assert.equal(exported.words[0].spelling, "PostgreSQL");
assert.deepEqual(exported.words[0].spoken, ["post gres", "postgres"]);

// 6. Roam page title extraction & deduplication
const titles = core.extractRoamPageTitles([["Zettelkasten"], ["zettelkasten"], ["AI"], ["Clinical Notes"], [42]]);
assert.deepEqual(titles, ["Zettelkasten", "Clinical Notes"]);

// 7. Timestamped child block formatting NEVER writes upgrade links into the user's graph (Review #7)
const blocks = core.formatRoamSegments(
  [
    { startSec: 0, text: "First point from the interview." },
    { startSec: 65, text: "Second point with action items." },
  ],
  true
);
assert.equal(blocks.length, 2);
assert.equal(blocks[0], "**[00:00]** First point from the interview.");
assert.equal(blocks[1], "**[01:05]** Second point with action items.");
assert.equal(blocks.some((b) => /yapapp\.cc|Upgrade/i.test(b)), false);

// 8. Roam Depot default export contract, default settings persistence (Recommended #2),
//    multiline button editors (Recommended #1), and lifecycle teardown
assert.equal(typeof ext.onload, "function");
assert.equal(typeof ext.onunload, "function");

const addedCommands = [];
const removedCommands = [];
const storedSettings = new Map();
let createdPanel = null;

const fakeExtensionAPI = {
  settings: {
    get: (k) => storedSettings.get(k),
    set: async (k, v) => {
      storedSettings.set(k, v);
    },
    panel: {
      create: (cfg) => {
        createdPanel = cfg;
      },
    },
  },
  ui: {
    commandPalette: {
      addCommand: ({ label, callback }) => addedCommands.push({ label, callback }),
      removeCommand: ({ label }) => removedCommands.push(label),
    },
  },
};

ext.onload({ extensionAPI: fakeExtensionAPI });
assert.equal(createdPanel?.tabTitle, "Yap Offline Dictation");
assert.equal(addedCommands.length, 6);

// Verify switches that default to true were saved on load (Recommended #2)
assert.equal(storedSettings.get("autoPunctuate"), true);
assert.equal(storedSettings.get("removeFillers"), true);
assert.equal(storedSettings.get("useVaultWords"), true);
assert.equal(storedSettings.get("includeTimestamps"), true);
assert.equal(storedSettings.get("spokenPunctuation"), false);
assert.equal(storedSettings.get("modelTier"), "base");

// Verify customWords and savedTexts use multiline button editors, not single-line inputs (Recommended #1)
const customEditorSetting = createdPanel.settings.find((s) => s.id === "customWordsEditor");
const templatesEditorSetting = createdPanel.settings.find((s) => s.id === "savedTextsEditor");
assert.equal(customEditorSetting?.action?.type, "button");
assert.equal(templatesEditorSetting?.action?.type, "button");

ext.onunload();
assert.equal(removedCommands.length, 6);

// 9. Verify README discloses first-use yapapp.cc WASM download, periodic license refresh, and offline scope (Review #6)
const readme = fs.readFileSync(path.join(here, "README.md"), "utf8");
assert.match(readme, /ort-wasm-simd-threaded\.wasm/);
assert.match(readme, /yapapp\.cc/);
assert.match(readme, /periodically rechecks/i);
assert.match(readme, /sign out/i);

// 10. Verify source guards for mic cancellation on repeat/unload, WebGPU check, single title query, and sign-out
const src = fs.readFileSync(path.join(here, "src/index.ts"), "utf8");
assert.match(src, /if \(e\.repeat\) return;/);
assert.match(src, /cancelPendingMic/);
assert.match(src, /hasGraphicsChip\(\)/);
assert.match(src, /buildPostProcessContext/);
assert.match(src, /saveStoredAccount\(null\)/);
assert.match(src, /openRecoveryModal/);

// 11. Behavioral runtime tests: pending mic permission cancelled on toggle & unload, plus sign-out clears token
{
  const storage = new Map();
  const nodes = new Map();
  const makeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      textContent: "",
      value: "",
      style: {},
      children: [],
      attributes: {},
      classList: {
        add() {},
        remove() {},
        toggle() {},
      },
      setAttribute(k, v) {
        this.attributes[k] = v;
      },
      appendChild(child) {
        this.children.push(child);
        if (child.id) nodes.set(child.id, child);
        return child;
      },
      remove() {
        if (this.id) nodes.delete(this.id);
      },
      focus() {},
      select() {},
      click() {
        if (this.onclick) this.onclick({ target: this });
      },
    };
    return el;
  };
  const body = makeEl("body");
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevLS = globalThis.localStorage;
  const prevNav = globalThis.navigator;
  const prevMediaRecorder = globalThis.MediaRecorder;

  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.document = {
    body,
    createElement: makeEl,
    getElementById: (id) => nodes.get(id) ?? null,
    querySelector: () => null,
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    roamAlphaAPI: {},
  };

  let trackStopped = 0;
  let getUserMediaCalls = 0;
  let resolveMic;
  let pendingMic;
  const resetPendingMic = () => {
    pendingMic = new Promise((r) => {
      resolveMic = r;
    });
  };
  resetPendingMic();
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: () => {
          getUserMediaCalls++;
          return pendingMic;
        },
      },
    },
  });
  globalThis.MediaRecorder = class FakeMediaRecorder {
    static isTypeSupported() {
      return true;
    }
    state = "inactive";
    ondataavailable = null;
    onstop = null;
    start() {
      this.state = "recording";
    }
    stop() {
      this.state = "inactive";
      if (this.onstop) this.onstop();
    }
  };

  try {
    // Test A: Unload while mic permission is pending cancels the stream as soon as permission resolves (Review #2 & #5)
    const cmds = new Map();
    const s = new Map();
    ext.onload({
      extensionAPI: {
        settings: { get: (k) => s.get(k), set: (k, v) => s.set(k, v), panel: { create() {} } },
        ui: { commandPalette: { addCommand: ({ label, callback }) => cmds.set(label, callback), removeCommand() {} } },
      },
    });
    const dictPromise = cmds.get("Yap: Start or Stop Offline Voice Dictation")();
    ext.onunload();
    resolveMic({
      getTracks: () => [{ stop: () => trackStopped++ }],
    });
    await dictPromise;
    assert.equal(trackStopped, 1, "Mic stream must be stopped if extension unloads while permission prompt is open");

    // Test B: Toggling again while mic permission is pending cancels instead of opening a second mic stream (Review #2)
    resetPendingMic();
    const callsBefore = getUserMediaCalls;
    ext.onload({
      extensionAPI: {
        settings: { get: (k) => s.get(k), set: (k, v) => s.set(k, v), panel: { create() {} } },
        ui: { commandPalette: { addCommand: ({ label, callback }) => cmds.set(label, callback), removeCommand() {} } },
      },
    });
    const startPromise = cmds.get("Yap: Start or Stop Offline Voice Dictation")();
    await cmds.get("Yap: Start or Stop Offline Voice Dictation")();
    assert.equal(getUserMediaCalls, callsBefore + 1, "Second toggle during pending permission must not call getUserMedia twice");
    resolveMic({
      getTracks: () => [{ stop: () => trackStopped++ }],
    });
    await startPromise;
    assert.equal(trackStopped, 2, "Mic stream must be stopped when cancelled during pending permission");
    ext.onunload();

    // Test C: Sign out removes stored account token from localStorage (Review #8)
    storage.set(
      "yap_roam_account",
      JSON.stringify({
        token: "a".repeat(64),
        email: "user@example.com",
        lease: { kind: "lease", allowed: true, expiresAt: Date.now() + 60000 },
        checkAgainAt: Date.now() + 60000,
      })
    );
    ext.onload({
      extensionAPI: {
        settings: { get: (k) => s.get(k), set: (k, v) => s.set(k, v), panel: { create() {} } },
        ui: { commandPalette: { addCommand: ({ label, callback }) => cmds.set(label, callback), removeCommand() {} } },
      },
    });
    cmds.get("Yap: Connect or Sign Out of Yap Pro Account")();
    const modal = nodes.get("yap-roam-modal");
    assert.ok(modal, "Account modal should render");
    const findBtn = (el, label) => {
      if (el.tagName === "BUTTON" && el.textContent === label) return el;
      for (const c of el.children || []) {
        const hit = findBtn(c, label);
        if (hit) return hit;
      }
      return null;
    };
    const signOutBtn = findBtn(modal, "Sign out");
    assert.ok(signOutBtn, "Sign out button must exist when signed in");
    signOutBtn.click();
    assert.equal(storage.has("yap_roam_account"), false, "Sign out must delete yap_roam_account from localStorage");
    ext.onunload();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.localStorage = prevLS;
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
    globalThis.MediaRecorder = prevMediaRecorder;
  }
}

// 12. Verify required Roam Depot files exist
for (const reqFile of ["extension.js", "extension.css", "README.md", "CHANGELOG.md", "LICENSE"]) {
  assert.ok(fs.existsSync(path.join(here, reqFile)), `Missing required Roam Depot file: ${reqFile}`);
}

console.log("All 12 roam/ automated tests passed.");
