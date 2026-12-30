import { decodeAudioToMono16k, startMicRecording, type MicRecordingSession } from "./shared/audio";
import { LocalSpeechEngine, type SpeechProgress } from "./shared/speech-engine";
import { FREE_LIMITS, PRO_LIMITS, type ModelTier, type YapAccount } from "./shared/types";
import {
  applyWikilinks,
  buildDesktopCustomWordsJson,
  extractRoamPageTitles,
  extractVaultWords,
  formatRoamSegments,
  hasActivePro,
  isFreeTrial,
  parseCustomWordsText,
  parseSavedTextsText,
  polish,
  refreshAccount,
  ROAM_LINKS,
  sendSignInCode,
  smartSpace,
  verifySignInCode,
  writeMine,
} from "./core";

interface RoamExtensionAPI {
  settings: {
    get: (key: string) => unknown;
    set: (key: string, value: unknown) => Promise<void> | void;
    panel: {
      create: (config: Record<string, unknown>) => void;
    };
  };
  ui: {
    commandPalette: {
      addCommand: (config: { label: string; callback: () => void | Promise<void> }) => void;
      removeCommand?: (config: { label: string }) => void;
    };
  };
}

interface RoamAlphaAPI {
  ui?: {
    getFocusedBlock?: () => { "block-uid"?: string } | null;
  };
  data?: {
    pull?: (selector: string, eid: [string, string]) => Record<string, unknown> | null;
  };
  q?: (query: string) => unknown;
  updateBlock?: (opts: { block: { uid: string; string: string } }) => Promise<void> | void;
  createBlock?: (opts: {
    location: { "parent-uid": string; order: number | "last" };
    block: { string: string; uid?: string };
  }) => Promise<void> | void;
}

declare global {
  interface Window {
    roamAlphaAPI?: RoamAlphaAPI;
  }
}

const STORAGE_ACCOUNT_KEY = "yap_roam_account";
const DB_NAME = "yap_roam_cache";
const DB_STORE = "binaries";
const TOPBAR_BTN_ID = "yap-roam-topbar-btn";
const TOAST_ID = "yap-roam-toast";
const MODAL_ID = "yap-roam-modal";

const COMMAND_LABELS = {
  dictate: "Yap: Start or Stop Offline Voice Dictation",
  transcribe: "Yap: Transcribe Audio or Video File Offline",
  addWord: "Yap: Add Selected Text to Custom Words",
  exportWords: "Yap: Export Custom Words (custom-words.json)",
  account: "Yap: Connect Yap Pro Account",
} as const;

type RunState = "idle" | "recording" | "transcribing" | "preparing";

let apiRef: RoamExtensionAPI | null = null;
let state: RunState = "idle";
let recording: MicRecordingSession | null = null;
let targetBlockUid: string | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let topbarEl: HTMLElement | null = null;
let keydownHandler: ((e: KeyboardEvent) => void) | null = null;

function openCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) {
        req.result.createObjectStore(DB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readIdbWasm(filename: string): Promise<ArrayBuffer | null> {
  try {
    const db = await openCacheDb();
    return await new Promise<ArrayBuffer | null>((resolve) => {
      const tx = db.transaction(DB_STORE, "readonly");
      const req = tx.objectStore(DB_STORE).get(filename);
      req.onsuccess = () => resolve(req.result instanceof ArrayBuffer ? req.result : null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function writeIdbWasm(filename: string, bytes: ArrayBuffer): Promise<void> {
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      tx.objectStore(DB_STORE).put(bytes, filename);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Cache write is optional.
  }
}

function loadStoredAccount(): YapAccount | null {
  try {
    const raw = localStorage.getItem(STORAGE_ACCOUNT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as YapAccount;
    return parsed && typeof parsed.token === "string" && /^[0-9a-f]{64}$/.test(parsed.token) ? parsed : null;
  } catch {
    return null;
  }
}

function saveStoredAccount(account: YapAccount | null): void {
  try {
    if (!account) localStorage.removeItem(STORAGE_ACCOUNT_KEY);
    else localStorage.setItem(STORAGE_ACCOUNT_KEY, JSON.stringify(account));
  } catch {
    // Ignore storage errors.
  }
}

async function httpPost(url: string, body: Record<string, unknown>, token?: string) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    json = {};
  }
  return { status: res.status, json };
}

let engine: LocalSpeechEngine | null = null;

function getEngine(): LocalSpeechEngine {
  if (!engine) {
    engine = new LocalSpeechEngine({
      readCachedWasm: readIdbWasm,
      writeCachedWasm: writeIdbWasm,
      downloadBinary: async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.arrayBuffer();
      },
    });
  }
  return engine;
}

function settingStr(key: string, fallback: string): string {
  const v = apiRef?.settings.get(key);
  return typeof v === "string" ? v : fallback;
}

function settingBool(key: string, fallback: boolean): boolean {
  const v = apiRef?.settings.get(key);
  return typeof v === "boolean" ? v : fallback;
}

function getModelTier(): ModelTier {
  const raw = settingStr("modelTier", "base");
  if (raw === "best" || raw === "base" || raw === "tiny") return raw;
  return "base";
}

function showToast(message: string, persistent = false): void {
  if (typeof document === "undefined") return;
  let el = document.getElementById(TOAST_ID);
  if (!el) {
    el = document.createElement("div");
    el.id = TOAST_ID;
    el.className = "yap-roam-toast";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add("yap-roam-toast--visible");
  if (toastTimer) clearTimeout(toastTimer);
  if (!persistent) {
    toastTimer = setTimeout(() => {
      el?.classList.remove("yap-roam-toast--visible");
    }, 4500);
  }
}

function hideToast(): void {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = null;
  if (typeof document !== "undefined") {
    document.getElementById(TOAST_ID)?.remove();
  }
}

function updateTopbarButton(): void {
  if (!topbarEl) return;
  topbarEl.classList.toggle("yap-roam-btn--recording", state === "recording");
  topbarEl.classList.toggle("yap-roam-btn--busy", state === "transcribing" || state === "preparing");
  const label =
    state === "recording"
      ? "Stop"
      : state === "transcribing" || state === "preparing"
        ? "Yap..."
        : "Yap";
  topbarEl.textContent = label;
  topbarEl.setAttribute(
    "aria-label",
    state === "recording" ? "Stop Yap offline dictation" : "Start Yap offline voice dictation"
  );
}

function formatProgressMessage(p: SpeechProgress): string {
  if (p.stage === "wasm") return "Yap: Preparing local speech runtime...";
  if (p.stage === "model") {
    const mb = p.loadedBytes ? ` (${Math.round(p.loadedBytes / 1_048_576)} MB)` : "";
    return p.saved ? `Yap: Loading cached speech model${mb}...` : `Yap: Downloading local speech model once${mb}...`;
  }
  if (p.stage === "warming") return "Yap: Warming up local speech model...";
  if (p.stage === "transcribing") {
    if (p.chunkCount && p.chunkCount > 1 && p.chunkIndex !== undefined) {
      return `Yap: Transcribing locally (${p.chunkIndex + 1}/${p.chunkCount})...`;
    }
    return "Yap: Transcribing locally...";
  }
  return "Yap: Ready";
}

function getRoamTitles(): string[] {
  try {
    const rows = window.roamAlphaAPI?.q?.("[:find ?t :where [?e :node/title ?t]]");
    return extractRoamPageTitles(rows);
  } catch {
    return [];
  }
}

function applyPostProcessing(rawText: string, pro: boolean): string {
  const limits = pro ? PRO_LIMITS : FREE_LIMITS;
  const customWords = parseCustomWordsText(settingStr("customWords", "")).slice(0, limits.words);
  const savedTexts = parseSavedTextsText(settingStr("savedTexts", "")).slice(0, limits.savedTexts);
  const pageTitles = settingBool("useVaultWords", true) ? getRoamTitles() : [];
  const vaultWords = extractVaultWords(pageTitles, [], limits.vaultWords);

  let out = polish(rawText, {
    language: settingStr("language", "en"),
    applyCommands: settingBool("spokenPunctuation", false),
    removeFillers: settingBool("removeFillers", true),
    autoPunctuate: settingBool("autoPunctuate", true),
  });
  out = writeMine(out, { words: [...customWords, ...vaultWords], texts: savedTexts });
  if (settingBool("autoWikilinkVaultTitles", false) && pageTitles.length > 0) {
    out = applyWikilinks(out, pageTitles.slice(0, limits.vaultWords));
  }
  return out.trim();
}

async function insertTextIntoBlock(uid: string | null, text: string): Promise<boolean> {
  if (!text) return false;
  const roam = window.roamAlphaAPI;
  const blockUid = uid ?? roam?.ui?.getFocusedBlock?.()?.["block-uid"] ?? null;
  if (blockUid && roam?.updateBlock) {
    const pulled = roam.data?.pull?.("[:block/string]", [":block/uid", blockUid]);
    const existing = typeof pulled?.[":block/string"] === "string" ? (pulled[":block/string"] as string) : "";
    const merged = existing ? `${existing}${smartSpace(existing, text)}${text}` : text;
    await roam.updateBlock({ block: { uid: blockUid, string: merged } });
    return true;
  }
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return false;
  }
  return false;
}

async function toggleDictation(): Promise<void> {
  if (state === "transcribing" || state === "preparing") {
    showToast("Yap is still transcribing your previous recording locally.");
    return;
  }

  if (state === "recording" && recording) {
    const session = recording;
    recording = null;
    state = "transcribing";
    updateTopbarButton();
    showToast("Yap: Transcribing locally...", true);

    try {
      const finished = await session.stop();
      if (!finished || finished.pcm.length === 0) {
        showToast("Yap: No speech detected.");
        return;
      }
      const account = loadStoredAccount();
      const pro = hasActivePro(account);
      const result = await getEngine().transcribe(
        finished.pcm,
        settingStr("language", "en"),
        getModelTier(),
        (p) => showToast(formatProgressMessage(p), true)
      );
      const finalText = applyPostProcessing(result.text, pro);
      if (!finalText) {
        showToast("Yap: Nothing recognized.");
        return;
      }
      const inserted = await insertTextIntoBlock(targetBlockUid, finalText);
      showToast(inserted ? "Yap: Inserted offline dictation." : "Yap: Copied dictation to clipboard.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Offline dictation failed.";
      showToast(`Yap: ${msg}`);
    } finally {
      state = "idle";
      targetBlockUid = null;
      updateTopbarButton();
    }
    return;
  }

  try {
    targetBlockUid = window.roamAlphaAPI?.ui?.getFocusedBlock?.()?.["block-uid"] ?? null;
    state = "recording";
    updateTopbarButton();
    showToast("Yap: Listening on device... Click Yap again or press Alt+Shift+Y to finish.", true);
    recording = await startMicRecording();
  } catch (err) {
    state = "idle";
    recording = null;
    targetBlockUid = null;
    updateTopbarButton();
    const msg = err instanceof Error ? err.message : "Could not access microphone.";
    showToast(`Yap: ${msg}`);
  }
}

async function transcribeAudioFile(): Promise<void> {
  if (state !== "idle") {
    showToast("Yap is busy. Finish the active dictation first.");
    return;
  }
  const focusedUid = window.roamAlphaAPI?.ui?.getFocusedBlock?.()?.["block-uid"] ?? null;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "audio/*,video/*,.m4a,.mp3,.wav,.ogg,.webm,.flac,.aac,.mp4,.mov";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    state = "transcribing";
    updateTopbarButton();
    showToast(`Yap: Decoding ${file.name} locally...`, true);

    try {
      const account = loadStoredAccount();
      const pro = hasActivePro(account);
      const maxMinutes = pro ? PRO_LIMITS.audioMinutes : FREE_LIMITS.audioMinutes;
      const buf = await file.arrayBuffer();
      const pcm = await decodeAudioToMono16k(buf);
      const { segments, truncated } = await getEngine().transcribeInSegments(
        pcm,
        settingStr("language", "en"),
        getModelTier(),
        maxMinutes * 60,
        (p) => showToast(formatProgressMessage(p), true)
      );

      const processed = segments.map((s) => ({
        startSec: s.startSec,
        text: applyPostProcessing(s.text, pro),
      }));
      const blocks = formatRoamSegments(
        processed,
        settingBool("includeTimestamps", true),
        truncated ? maxMinutes : null
      );

      if (blocks.length === 0) {
        showToast("Yap: No speech found in recording.");
        return;
      }

      const roam = window.roamAlphaAPI;
      if (focusedUid && roam?.createBlock) {
        for (const blockText of blocks) {
          await roam.createBlock({
            location: { "parent-uid": focusedUid, order: "last" },
            block: { string: blockText },
          });
        }
        showToast(`Yap: Added ${blocks.length} transcribed blocks offline.`);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(blocks.join("\n"));
        showToast(`Yap: Copied ${blocks.length} transcribed lines to clipboard.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not transcribe audio file.";
      showToast(`Yap: ${msg}`);
    } finally {
      state = "idle";
      updateTopbarButton();
    }
  };
  input.click();
}

async function addSelectedCustomWord(): Promise<void> {
  const selection = typeof window !== "undefined" ? window.getSelection()?.toString().trim() ?? "" : "";
  if (!selection) {
    showToast("Yap: Highlight a term or name first, then run Add Selected Text to Custom Words.");
    return;
  }
  const existing = settingStr("customWords", "");
  const lines = existing
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.some((l) => l.split("=")[0].trim().toLowerCase() === selection.toLowerCase())) {
    lines.push(selection);
    await apiRef?.settings.set("customWords", lines.join("\n"));
  }
  showToast(`Yap: Added "${selection}" to local Custom Words.`);
}

function exportCustomWordsJson(): void {
  const words = parseCustomWordsText(settingStr("customWords", ""));
  const payload = buildDesktopCustomWordsJson(words);
  const blob = new Blob([payload], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "custom-words.json";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Yap: Exported ${words.length} Custom Words to custom-words.json.`);
}

function closeAccountModal(): void {
  if (typeof document !== "undefined") {
    document.getElementById(MODAL_ID)?.remove();
  }
}

function openAccountModal(): void {
  if (typeof document === "undefined") return;
  closeAccountModal();

  const overlay = document.createElement("div");
  overlay.id = MODAL_ID;
  overlay.className = "yap-roam-modal-backdrop";

  const card = document.createElement("div");
  card.className = "yap-roam-modal";

  const heading = document.createElement("h3");
  heading.textContent = "Yap Pro Account & Offline Desktop App";
  card.appendChild(heading);

  const account = loadStoredAccount();
  const statusLine = document.createElement("p");
  if (hasActivePro(account)) {
    const label = isFreeTrial(account) ? "Active free trial" : "Active Yap Pro";
    statusLine.textContent = `${label} (${account?.email ?? ""}). Up to 1,000 Custom Words and 4-hour audio transcription unlocked.`;
  } else {
    statusLine.textContent =
      "Free inside Roam (up to 60 min/file and 5 Custom Words). Sign in with your Yap account to unlock Pro limits, or get Yap for Mac & Windows ($49 first year or $99 one-time lifetime).";
  }
  card.appendChild(statusLine);

  const emailInput = document.createElement("input");
  emailInput.type = "email";
  emailInput.placeholder = "you@example.com";
  emailInput.className = "yap-roam-input";
  emailInput.value = account?.email ?? "";
  card.appendChild(emailInput);

  const codeInput = document.createElement("input");
  codeInput.type = "text";
  codeInput.placeholder = "6-digit code from email";
  codeInput.className = "yap-roam-input";
  card.appendChild(codeInput);

  const feedback = document.createElement("p");
  feedback.className = "yap-roam-feedback";
  card.appendChild(feedback);

  const actions = document.createElement("div");
  actions.className = "yap-roam-actions";

  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.className = "yap-roam-btn-primary";
  sendBtn.textContent = "Email sign-in code";
  sendBtn.onclick = async () => {
    const email = emailInput.value.trim();
    if (!email) {
      feedback.textContent = "Enter your email address first.";
      return;
    }
    feedback.textContent = "Sending code...";
    try {
      await sendSignInCode(email, httpPost);
      feedback.textContent = "Code sent. Check your inbox and enter it above.";
    } catch (err) {
      feedback.textContent = err instanceof Error ? err.message : "Could not send code.";
    }
  };
  actions.appendChild(sendBtn);

  const verifyBtn = document.createElement("button");
  verifyBtn.type = "button";
  verifyBtn.className = "yap-roam-btn-secondary";
  verifyBtn.textContent = "Verify code";
  verifyBtn.onclick = async () => {
    const email = emailInput.value.trim();
    const code = codeInput.value.trim();
    if (!email || !code) {
      feedback.textContent = "Enter both your email and 6-digit code.";
      return;
    }
    feedback.textContent = "Verifying...";
    try {
      const res = await verifySignInCode(email, code, httpPost);
      saveStoredAccount(res.account);
      feedback.textContent = hasActivePro(res.account)
        ? "Connected! Yap Pro limits are now active."
        : "Signed in. Start a 10-day free trial or get Lifetime Pro via the link below.";
    } catch (err) {
      feedback.textContent = err instanceof Error ? err.message : "Verification failed.";
    }
  };
  actions.appendChild(verifyBtn);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "yap-roam-btn-secondary";
  closeBtn.textContent = "Close";
  closeBtn.onclick = closeAccountModal;
  actions.appendChild(closeBtn);

  card.appendChild(actions);

  const linksRow = document.createElement("div");
  linksRow.className = "yap-roam-links";

  const addLink = (label: string, href: string) => {
    const a = document.createElement("a");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = label;
    linksRow.appendChild(a);
  };
  addLink("Yap Pro ($49/yr or $99 Lifetime)", ROAM_LINKS.pricing);
  addLink("Download Mac & Windows app", ROAM_LINKS.download);
  addLink("Switch & convert Custom Words", ROAM_LINKS.switcher);

  card.appendChild(linksRow);
  overlay.appendChild(card);
  overlay.onclick = (e) => {
    if (e.target === overlay) closeAccountModal();
  };
  document.body.appendChild(overlay);
}

function mountTopbarButton(): void {
  if (typeof document === "undefined") return;
  document.getElementById(TOPBAR_BTN_ID)?.remove();
  const topbar = document.querySelector(".rm-topbar");
  if (!topbar) return;
  const btn = document.createElement("button");
  btn.id = TOPBAR_BTN_ID;
  btn.type = "button";
  btn.className = "bp3-button bp3-minimal bp3-small yap-roam-btn";
  btn.title = "Yap Offline Voice Dictation (Alt+Shift+Y)";
  btn.onclick = () => {
    void toggleDictation();
  };
  topbarEl = btn;
  updateTopbarButton();
  topbar.appendChild(btn);
}

function registerSettings(extensionAPI: RoamExtensionAPI): void {
  extensionAPI.settings.panel.create({
    tabTitle: "Yap Offline Dictation",
    settings: [
      {
        id: "language",
        name: "Spoken language",
        description: "ISO language code (en, de, fr, es, nl, it, pt, auto for automatic detection across 25+ languages).",
        action: { type: "input", placeholder: "en" },
      },
      {
        id: "modelTier",
        name: "Local speech model",
        description: "base (77 MB, fast CPU default), tiny (41 MB, lightest), or best (564 MB, WebGPU Whisper large-v3-turbo).",
        action: { type: "select", items: ["base", "tiny", "best"] },
      },
      {
        id: "autoPunctuate",
        name: "Auto-punctuate & capitalize",
        description: "Clean up sentence casing and punctuation locally on device.",
        action: { type: "switch" },
      },
      {
        id: "removeFillers",
        name: "Remove filler words",
        description: "Strip common filler sounds while preserving your exact wording.",
        action: { type: "switch" },
      },
      {
        id: "spokenPunctuation",
        name: "Spoken punctuation commands",
        description: "Convert spoken words like 'period' and 'new paragraph' into punctuation.",
        action: { type: "switch" },
      },
      {
        id: "useVaultWords",
        name: "Use Roam page titles for spelling",
        description: "Locally bias recognition toward your Roam graph's page titles (zero data sent anywhere).",
        action: { type: "switch" },
      },
      {
        id: "autoWikilinkVaultTitles",
        name: "Auto-wikilink recognized page titles",
        description: "Wrap matching Roam page titles in [[double brackets]] automatically.",
        action: { type: "switch" },
      },
      {
        id: "includeTimestamps",
        name: "Include timestamps for audio files",
        description: "Prefix each transcribed audio-file child block with **[MM:SS]**.",
        action: { type: "switch" },
      },
      {
        id: "customWords",
        name: "Custom Words (one per line)",
        description: "Format: Spelling = heard variation 1, variation 2 (e.g. PostgreSQL = post gres). Free: 5; Yap Pro: 1,000.",
        action: { type: "input", placeholder: "PostgreSQL = post gres" },
      },
      {
        id: "savedTexts",
        name: "Voice templates (one per line)",
        description: "Format: phrase => inserted text (e.g. daily standup => Yesterday / Today / Blockers).",
        action: { type: "input", placeholder: "standup => Yesterday / Today" },
      },
    ],
  });
}

function onload({ extensionAPI }: { extensionAPI: RoamExtensionAPI }): void {
  apiRef = extensionAPI;
  registerSettings(extensionAPI);

  extensionAPI.ui.commandPalette.addCommand({
    label: COMMAND_LABELS.dictate,
    callback: () => toggleDictation(),
  });
  extensionAPI.ui.commandPalette.addCommand({
    label: COMMAND_LABELS.transcribe,
    callback: () => transcribeAudioFile(),
  });
  extensionAPI.ui.commandPalette.addCommand({
    label: COMMAND_LABELS.addWord,
    callback: () => addSelectedCustomWord(),
  });
  extensionAPI.ui.commandPalette.addCommand({
    label: COMMAND_LABELS.exportWords,
    callback: () => exportCustomWordsJson(),
  });
  extensionAPI.ui.commandPalette.addCommand({
    label: COMMAND_LABELS.account,
    callback: () => openAccountModal(),
  });

  mountTopbarButton();

  if (typeof window !== "undefined") {
    keydownHandler = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === "KeyY") {
        e.preventDefault();
        void toggleDictation();
      }
    };
    window.addEventListener("keydown", keydownHandler);
  }

  const stored = loadStoredAccount();
  if (stored && Date.now() >= (stored.checkAgainAt ?? 0)) {
    void refreshAccount(stored, httpPost)
      .then((fresh) => {
        if (fresh) saveStoredAccount(fresh);
      })
      .catch(() => undefined);
  }
}

function onunload(): void {
  if (recording) {
    recording.cancel();
    recording = null;
  }
  state = "idle";
  targetBlockUid = null;

  if (engine) {
    engine.dispose();
    engine = null;
  }

  if (apiRef?.ui?.commandPalette?.removeCommand) {
    for (const label of Object.values(COMMAND_LABELS)) {
      apiRef.ui.commandPalette.removeCommand({ label });
    }
  }
  apiRef = null;

  if (typeof window !== "undefined" && keydownHandler) {
    window.removeEventListener("keydown", keydownHandler);
    keydownHandler = null;
  }

  if (topbarEl) {
    topbarEl.remove();
    topbarEl = null;
  }
  if (typeof document !== "undefined") {
    document.getElementById(TOPBAR_BTN_ID)?.remove();
  }
  closeAccountModal();
  hideToast();
}

export default {
  onload,
  onunload,
};
