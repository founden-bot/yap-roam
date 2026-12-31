import { decodeAudioToMono16k, startMicRecording, type MicRecordingSession } from "./shared/audio";
import { hasGraphicsChip, LocalSpeechEngine } from "./shared/speech-engine";
import { FREE_LIMITS, PRO_LIMITS, type CustomWord, type ModelTier, type SavedText, type YapAccount } from "./shared/types";
import {
  applyWikilinks,
  buildDesktopCustomWordsJson,
  extractRoamPageTitles,
  extractVaultWords,
  formatRoamSegments,
  formatSpeechProgress,
  hasActivePro,
  isFreeTrial,
  parseCustomWordsText,
  parseSavedTextsText,
  polish,
  refreshAccount,
  resolveBlockInsertText,
  ROAM_DEFAULT_SETTINGS,
  ROAM_LINKS,
  sendSignInCode,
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
  util?: {
    dateToPageUid?: (date: Date) => string;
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
const STORAGE_LAST_TRANSCRIPT_KEY = "yap_roam_last_transcript";
const DB_NAME = "yap_roam_cache";
const DB_STORE = "binaries";
const TOPBAR_BTN_ID = "yap-roam-topbar-btn";
const TOAST_ID = "yap-roam-toast";
const MODAL_ID = "yap-roam-modal";

const COMMAND_LABELS = {
  dictate: "Yap: Start or Stop Offline Voice Dictation",
  transcribe: "Yap: Transcribe Audio or Video File Offline",
  recover: "Yap: Recover Last Transcript",
  addWord: "Yap: Add Selected Text to Custom Words",
  exportWords: "Yap: Export Custom Words (custom-words.json)",
  account: "Yap: Connect or Sign Out of Yap Pro Account",
} as const;

type RunState = "idle" | "starting" | "recording" | "transcribing";

interface PostProcessContext {
  language: string;
  applyCommands: boolean;
  removeFillers: boolean;
  autoPunctuate: boolean;
  autoWikilink: boolean;
  words: CustomWord[];
  texts: SavedText[];
  pageTitles: string[];
  vaultLimit: number;
}

let apiRef: RoamExtensionAPI | null = null;
let loaded = false;
let loadGeneration = 0;
let state: RunState = "idle";
let cancelPendingMic = false;
let recording: MicRecordingSession | null = null;
let targetBlockUid: string | null = null;
let lastTranscript: string | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let topbarEl: HTMLElement | null = null;
let keydownHandler: ((e: KeyboardEvent) => void) | null = null;

function isCurrent(gen: number): boolean {
  return loaded && gen === loadGeneration;
}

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
    if (typeof localStorage === "undefined") return null;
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
    if (typeof localStorage === "undefined") return;
    if (!account) localStorage.removeItem(STORAGE_ACCOUNT_KEY);
    else localStorage.setItem(STORAGE_ACCOUNT_KEY, JSON.stringify(account));
  } catch {
    // Ignore storage errors.
  }
}

function rememberLastTranscript(text: string): void {
  lastTranscript = text;
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(STORAGE_LAST_TRANSCRIPT_KEY, text);
    }
  } catch {
    // Ignore storage errors.
  }
}

function readLastTranscript(): string | null {
  if (lastTranscript) return lastTranscript;
  try {
    if (typeof sessionStorage !== "undefined") {
      return sessionStorage.getItem(STORAGE_LAST_TRANSCRIPT_KEY);
    }
  } catch {
    // Ignore storage errors.
  }
  return null;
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
  if (!loaded) throw new Error("Plugin unloaded.");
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

async function resolveModelTier(gen: number): Promise<ModelTier> {
  const requested = getModelTier();
  if (requested !== "best") return requested;
  const supported = await hasGraphicsChip();
  if (!isCurrent(gen)) return "base";
  if (!supported) {
    showToast("Yap: WebGPU shader-f16 is not available on this device; using the 77 MB base model instead.");
    return "base";
  }
  return "best";
}

function showToast(message: string, persistent = false): void {
  if (!loaded || typeof document === "undefined") return;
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
  topbarEl.classList.toggle("yap-roam-btn--busy", state === "transcribing" || state === "starting");
  const label =
    state === "recording"
      ? "Stop"
      : state === "transcribing" || state === "starting"
        ? "Yap..."
        : "Yap";
  topbarEl.textContent = label;
  topbarEl.setAttribute(
    "aria-label",
    state === "recording" ? "Stop Yap offline dictation" : "Start Yap offline voice dictation"
  );
}

function getRoamTitles(): string[] {
  try {
    const rows = window.roamAlphaAPI?.q?.("[:find ?t :where [?e :node/title ?t]]");
    return extractRoamPageTitles(rows);
  } catch {
    return [];
  }
}

function buildPostProcessContext(pro: boolean): PostProcessContext {
  const limits = pro ? PRO_LIMITS : FREE_LIMITS;
  const customWords = parseCustomWordsText(settingStr("customWords", "")).slice(0, limits.words);
  const savedTexts = parseSavedTextsText(settingStr("savedTexts", "")).slice(0, limits.savedTexts);
  const needTitles = settingBool("useVaultWords", true) || settingBool("autoWikilinkVaultTitles", false);
  const pageTitles = needTitles ? getRoamTitles() : [];
  const vaultWords = settingBool("useVaultWords", true)
    ? extractVaultWords(pageTitles, [], limits.vaultWords)
    : [];

  return {
    language: settingStr("language", "en"),
    applyCommands: settingBool("spokenPunctuation", false),
    removeFillers: settingBool("removeFillers", true),
    autoPunctuate: settingBool("autoPunctuate", true),
    autoWikilink: settingBool("autoWikilinkVaultTitles", false),
    words: [...customWords, ...vaultWords],
    texts: savedTexts,
    pageTitles,
    vaultLimit: limits.vaultWords,
  };
}

function applyPostProcessing(rawText: string, ctx: PostProcessContext): string {
  let out = polish(rawText, {
    language: ctx.language,
    applyCommands: ctx.applyCommands,
    removeFillers: ctx.removeFillers,
    autoPunctuate: ctx.autoPunctuate,
  });
  out = writeMine(out, { words: ctx.words, texts: ctx.texts });
  if (ctx.autoWikilink && ctx.pageTitles.length > 0) {
    out = applyWikilinks(out, ctx.pageTitles.slice(0, ctx.vaultLimit));
  }
  return out.trim();
}

function getTodayDailyNoteUid(): string | null {
  try {
    const roam = window.roamAlphaAPI;
    if (!roam?.util?.dateToPageUid) return null;
    const uid = roam.util.dateToPageUid(new Date());
    if (!uid) return null;
    const pulled = roam.data?.pull?.("[:node/title]", [":block/uid", uid]);
    return typeof pulled?.[":node/title"] === "string" ? uid : null;
  } catch {
    return null;
  }
}

async function copyToClipboardSafe(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard write can fail when tab loses focus or permissions are denied.
  }
  return false;
}

function closeModal(): void {
  if (typeof document !== "undefined") {
    document.getElementById(MODAL_ID)?.remove();
  }
}

function openRecoveryModal(text: string, reason: string): void {
  if (!loaded || typeof document === "undefined") return;
  closeModal();

  const overlay = document.createElement("div");
  overlay.id = MODAL_ID;
  overlay.className = "yap-roam-modal-backdrop";

  const card = document.createElement("div");
  card.className = "yap-roam-modal";

  const heading = document.createElement("h3");
  heading.textContent = "Recover Offline Transcript";
  card.appendChild(heading);

  const note = document.createElement("p");
  note.textContent = reason;
  card.appendChild(note);

  const area = document.createElement("textarea");
  area.className = "yap-roam-textarea";
  area.readOnly = true;
  area.rows = 8;
  area.value = text;
  card.appendChild(area);

  const feedback = document.createElement("p");
  feedback.className = "yap-roam-feedback";
  card.appendChild(feedback);

  const actions = document.createElement("div");
  actions.className = "yap-roam-actions";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "yap-roam-btn-primary";
  copyBtn.textContent = "Copy transcript";
  copyBtn.onclick = async () => {
    const ok = await copyToClipboardSafe(text);
    if (ok) {
      feedback.textContent = "Copied to clipboard.";
    } else {
      area.focus();
      area.select();
      feedback.textContent = "Transcript selected. Press Cmd/Ctrl+C to copy.";
    }
  };
  actions.appendChild(copyBtn);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "yap-roam-btn-secondary";
  closeBtn.textContent = "Close";
  closeBtn.onclick = closeModal;
  actions.appendChild(closeBtn);

  card.appendChild(actions);
  overlay.appendChild(card);
  overlay.onclick = (e) => {
    if (e.target === overlay) closeModal();
  };
  document.body.appendChild(overlay);
}

type DeliveryOutcome = "block" | "daily-note" | "clipboard" | "recovery";

async function deliverDictationText(uid: string | null, text: string, gen: number): Promise<DeliveryOutcome> {
  rememberLastTranscript(text);
  if (!isCurrent(gen)) return "recovery";

  const roam = window.roamAlphaAPI;
  const blockUid = uid ?? roam?.ui?.getFocusedBlock?.()?.["block-uid"] ?? null;
  let blockReadFailed = false;

  if (blockUid && roam?.updateBlock) {
    let pulled: Record<string, unknown> | null | undefined = null;
    try {
      pulled = roam.data?.pull?.("[:block/string]", [":block/uid", blockUid]);
    } catch {
      pulled = null;
    }
    const merged = resolveBlockInsertText(pulled, text);
    if (merged === null) {
      // Abort block write instead of overwriting unreadable block text.
      blockReadFailed = true;
    } else {
      try {
        await roam.updateBlock({ block: { uid: blockUid, string: merged } });
        return "block";
      } catch {
        blockReadFailed = true;
      }
    }
  }

  if (!isCurrent(gen)) return "recovery";

  // Fallback 1: append to today's Daily Note if available.
  const dailyUid = getTodayDailyNoteUid();
  if (dailyUid && roam?.createBlock) {
    try {
      await roam.createBlock({
        location: { "parent-uid": dailyUid, order: "last" },
        block: { string: text },
      });
      return "daily-note";
    } catch {
      // Fall through to clipboard and recovery modal.
    }
  }

  if (!isCurrent(gen)) return "recovery";

  // Fallback 2: clipboard.
  if (await copyToClipboardSafe(text)) {
    return "clipboard";
  }

  // Fallback 3: show recovery modal with selectable text so nothing is lost.
  const reason = blockReadFailed
    ? "Could not safely read or update the target block, and clipboard access was unavailable. Your transcript is preserved below."
    : "No focused block was found and clipboard access was unavailable. Your transcript is preserved below.";
  openRecoveryModal(text, reason);
  return "recovery";
}

async function deliverFileBlocks(focusedUid: string | null, blocks: string[], gen: number): Promise<DeliveryOutcome> {
  const joined = blocks.join("\n");
  rememberLastTranscript(joined);
  if (!isCurrent(gen)) return "recovery";

  const roam = window.roamAlphaAPI;
  const parentUid = focusedUid ?? getTodayDailyNoteUid();
  if (parentUid && roam?.createBlock) {
    let createdCount = 0;
    try {
      for (const blockText of blocks) {
        if (!isCurrent(gen)) return "recovery";
        await roam.createBlock({
          location: { "parent-uid": parentUid, order: "last" },
          block: { string: blockText },
        });
        createdCount++;
      }
      return focusedUid ? "block" : "daily-note";
    } catch {
      const remaining = blocks.slice(createdCount).join("\n");
      rememberLastTranscript(remaining || joined);
      if (await copyToClipboardSafe(remaining || joined)) return "clipboard";
      openRecoveryModal(
        remaining || joined,
        "Block creation stopped partway through and clipboard access was unavailable. The remaining transcript is preserved below."
      );
      return "recovery";
    }
  }

  if (!isCurrent(gen)) return "recovery";
  if (await copyToClipboardSafe(joined)) return "clipboard";

  openRecoveryModal(
    joined,
    "No target block was available and clipboard access failed. Your transcript is preserved below."
  );
  return "recovery";
}

async function toggleDictation(): Promise<void> {
  if (!loaded) return;
  const gen = loadGeneration;

  if (state === "transcribing") {
    showToast("Yap is still transcribing your previous recording locally.");
    return;
  }

  if (state === "starting") {
    cancelPendingMic = true;
    showToast("Yap: Cancelling recording...");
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
      if (!isCurrent(gen)) return;
      if (!finished || finished.pcm.length === 0) {
        showToast("Yap: No speech detected.");
        return;
      }
      const account = loadStoredAccount();
      const pro = hasActivePro(account);
      const tier = await resolveModelTier(gen);
      if (!isCurrent(gen)) return;
      const ctx = buildPostProcessContext(pro);
      const result = await getEngine().transcribe(
        finished.pcm,
        ctx.language,
        tier,
        (p) => {
          if (isCurrent(gen)) showToast(formatSpeechProgress(p), true);
        }
      );
      if (!isCurrent(gen)) return;
      const finalText = applyPostProcessing(result.text, ctx);
      if (!finalText) {
        showToast("Yap: Nothing recognized.");
        return;
      }
      const outcome = await deliverDictationText(targetBlockUid, finalText, gen);
      if (!isCurrent(gen)) return;
      if (outcome === "block") {
        showToast("Yap: Inserted offline dictation.");
      } else if (outcome === "daily-note") {
        showToast("Yap: Saved offline dictation to today's Daily Note (original block left untouched).");
      } else if (outcome === "clipboard") {
        showToast("Yap: Copied offline dictation to clipboard (also kept in Recover Last Transcript).");
      } else {
        showToast("Yap: Opened transcript recovery window so your dictation is not lost.");
      }
    } catch (err) {
      if (!isCurrent(gen)) return;
      const msg = err instanceof Error ? err.message : "Offline dictation failed.";
      showToast(`Yap: ${msg}`);
    } finally {
      if (isCurrent(gen)) {
        state = "idle";
        targetBlockUid = null;
        updateTopbarButton();
      }
    }
    return;
  }

  targetBlockUid = window.roamAlphaAPI?.ui?.getFocusedBlock?.()?.["block-uid"] ?? null;
  state = "starting";
  cancelPendingMic = false;
  updateTopbarButton();
  showToast("Yap: Requesting microphone access on device...", true);

  try {
    const session = await startMicRecording();
    if (!isCurrent(gen) || cancelPendingMic) {
      session.cancel();
      if (isCurrent(gen)) {
        state = "idle";
        cancelPendingMic = false;
        targetBlockUid = null;
        updateTopbarButton();
        showToast("Yap: Recording cancelled.");
      }
      return;
    }
    recording = session;
    state = "recording";
    updateTopbarButton();
    showToast("Yap: Listening on device... Click Yap again or press Alt+Shift+Y to finish.", true);
  } catch (err) {
    if (!isCurrent(gen)) return;
    state = "idle";
    cancelPendingMic = false;
    recording = null;
    targetBlockUid = null;
    updateTopbarButton();
    const msg = err instanceof Error ? err.message : "Could not access microphone.";
    showToast(`Yap: ${msg}`);
  }
}

async function transcribeAudioFile(): Promise<void> {
  if (!loaded) return;
  if (state !== "idle") {
    showToast("Yap is busy. Finish the active dictation first.");
    return;
  }
  const gen = loadGeneration;
  const focusedUid = window.roamAlphaAPI?.ui?.getFocusedBlock?.()?.["block-uid"] ?? null;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "audio/*,video/*,.m4a,.mp3,.wav,.ogg,.webm,.flac,.aac,.mp4,.mov";
  input.onchange = async () => {
    if (!isCurrent(gen)) return;
    const file = input.files?.[0];
    if (!file) return;
    state = "transcribing";
    updateTopbarButton();
    showToast(`Yap: Decoding ${file.name} locally...`, true);

    try {
      const account = loadStoredAccount();
      const pro = hasActivePro(account);
      const maxMinutes = pro ? PRO_LIMITS.audioMinutes : FREE_LIMITS.audioMinutes;
      const tier = await resolveModelTier(gen);
      if (!isCurrent(gen)) return;
      const buf = await file.arrayBuffer();
      if (!isCurrent(gen)) return;
      const pcm = await decodeAudioToMono16k(buf);
      if (!isCurrent(gen)) return;
      const ctx = buildPostProcessContext(pro);
      const { segments, truncated } = await getEngine().transcribeInSegments(
        pcm,
        ctx.language,
        tier,
        maxMinutes * 60,
        (p) => {
          if (isCurrent(gen)) showToast(formatSpeechProgress(p), true);
        }
      );
      if (!isCurrent(gen)) return;

      const processed = segments.map((s) => ({
        startSec: s.startSec,
        text: applyPostProcessing(s.text, ctx),
      }));
      const blocks = formatRoamSegments(processed, settingBool("includeTimestamps", true));

      if (blocks.length === 0) {
        showToast("Yap: No speech found in recording.");
        return;
      }

      const outcome = await deliverFileBlocks(focusedUid, blocks, gen);
      if (!isCurrent(gen)) return;
      const limitNote = truncated
        ? ` Stopped at the ${maxMinutes}-minute free limit (connect Yap Pro for up to 4 hours).`
        : "";
      if (outcome === "block") {
        showToast(`Yap: Added ${blocks.length} transcribed blocks offline.${limitNote}`);
      } else if (outcome === "daily-note") {
        showToast(`Yap: Added ${blocks.length} transcribed blocks to today's Daily Note.${limitNote}`);
      } else if (outcome === "clipboard") {
        showToast(`Yap: Copied ${blocks.length} transcribed lines to clipboard.${limitNote}`);
      } else {
        showToast(`Yap: Opened transcript recovery window (${blocks.length} lines).${limitNote}`);
      }
    } catch (err) {
      if (!isCurrent(gen)) return;
      const msg = err instanceof Error ? err.message : "Could not transcribe audio file.";
      showToast(`Yap: ${msg}`);
    } finally {
      if (isCurrent(gen)) {
        state = "idle";
        updateTopbarButton();
      }
    }
  };
  input.click();
}

function recoverLastTranscriptCommand(): void {
  const saved = readLastTranscript();
  if (!saved) {
    showToast("Yap: No recent transcript available to recover in this session.");
    return;
  }
  openRecoveryModal(saved, "Your most recent offline transcript from this session:");
}

async function addSelectedCustomWord(): Promise<void> {
  const selection = typeof window !== "undefined" ? window.getSelection()?.toString().trim() ?? "" : "";
  if (!selection) {
    showToast("Yap: Highlight a term or name first, then run Add Selected Text to Custom Words.");
    return;
  }
  const existing = settingStr("customWords", "");
  const lines = existing
    .split(/\r?\n|;/)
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

function openListEditorModal(settingKey: "customWords" | "savedTexts", title: string, helpText: string, placeholder: string): void {
  if (!loaded || typeof document === "undefined") return;
  closeModal();

  const overlay = document.createElement("div");
  overlay.id = MODAL_ID;
  overlay.className = "yap-roam-modal-backdrop";

  const card = document.createElement("div");
  card.className = "yap-roam-modal";

  const heading = document.createElement("h3");
  heading.textContent = title;
  card.appendChild(heading);

  const note = document.createElement("p");
  note.textContent = helpText;
  card.appendChild(note);

  const area = document.createElement("textarea");
  area.className = "yap-roam-textarea";
  area.rows = 8;
  area.placeholder = placeholder;
  area.value = settingStr(settingKey, "");
  card.appendChild(area);

  const actions = document.createElement("div");
  actions.className = "yap-roam-actions";

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "yap-roam-btn-primary";
  saveBtn.textContent = "Save";
  saveBtn.onclick = async () => {
    await apiRef?.settings.set(settingKey, area.value);
    closeModal();
    const count =
      settingKey === "customWords"
        ? parseCustomWordsText(area.value).length
        : parseSavedTextsText(area.value).length;
    showToast(`Yap: Saved ${count} ${settingKey === "customWords" ? "Custom Words" : "voice templates"}.`);
  };
  actions.appendChild(saveBtn);

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "yap-roam-btn-secondary";
  cancelBtn.textContent = "Cancel";
  cancelBtn.onclick = closeModal;
  actions.appendChild(cancelBtn);

  card.appendChild(actions);
  overlay.appendChild(card);
  overlay.onclick = (e) => {
    if (e.target === overlay) closeModal();
  };
  document.body.appendChild(overlay);
}

function openAccountModal(): void {
  if (!loaded || typeof document === "undefined") return;
  closeModal();

  const overlay = document.createElement("div");
  overlay.id = MODAL_ID;
  overlay.className = "yap-roam-modal-backdrop";

  const card = document.createElement("div");
  card.className = "yap-roam-modal";

  const heading = document.createElement("h3");
  heading.textContent = "Yap Pro Account & Offline Desktop App";
  card.appendChild(heading);

  const statusLine = document.createElement("p");
  const refreshStatusLine = () => {
    const acct = loadStoredAccount();
    if (hasActivePro(acct)) {
      const label = isFreeTrial(acct) ? "Active free trial" : "Active Yap Pro";
      statusLine.textContent = `${label} (${acct?.email ?? ""}). Up to 1,000 Custom Words and 4-hour audio transcription unlocked.`;
    } else if (acct) {
      statusLine.textContent = `Signed in as ${acct.email} (free tier). Start a 10-day free trial or get Lifetime Pro below, or sign out.`;
    } else {
      statusLine.textContent =
        "Free inside Roam (up to 60 min/file and 5 Custom Words). Sign in with your Yap account to unlock Pro limits, or get Yap for Mac & Windows ($49 first year or $99 one-time lifetime).";
    }
  };
  refreshStatusLine();
  card.appendChild(statusLine);

  const storedInitial = loadStoredAccount();
  const emailInput = document.createElement("input");
  emailInput.type = "email";
  emailInput.placeholder = "you@example.com";
  emailInput.className = "yap-roam-input";
  emailInput.value = storedInitial?.email ?? "";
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
      refreshStatusLine();
      signOutBtn.style.display = "";
      feedback.textContent = hasActivePro(res.account)
        ? "Connected! Yap Pro limits are now active."
        : "Signed in. Start a 10-day free trial or get Lifetime Pro via the link below.";
    } catch (err) {
      feedback.textContent = err instanceof Error ? err.message : "Verification failed.";
    }
  };
  actions.appendChild(verifyBtn);

  const signOutBtn = document.createElement("button");
  signOutBtn.type = "button";
  signOutBtn.className = "yap-roam-btn-secondary";
  signOutBtn.textContent = "Sign out";
  signOutBtn.style.display = storedInitial ? "" : "none";
  signOutBtn.onclick = () => {
    saveStoredAccount(null);
    emailInput.value = "";
    codeInput.value = "";
    signOutBtn.style.display = "none";
    refreshStatusLine();
    feedback.textContent = "Signed out. Stored account token removed from this browser.";
  };
  actions.appendChild(signOutBtn);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "yap-roam-btn-secondary";
  closeBtn.textContent = "Close";
  closeBtn.onclick = closeModal;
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
    if (e.target === overlay) closeModal();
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

function ensureDefaultSettings(extensionAPI: RoamExtensionAPI): void {
  for (const [key, defaultValue] of Object.entries(ROAM_DEFAULT_SETTINGS)) {
    if (extensionAPI.settings.get(key) === undefined) {
      void extensionAPI.settings.set(key, defaultValue);
    }
  }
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
        description: "base (77 MB, fast CPU default), tiny (41 MB, lightest), or best (564 MB, WebGPU Whisper large-v3-turbo; automatically falls back to base if WebGPU shader-f16 is unavailable).",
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
        id: "customWordsEditor",
        name: "Custom Words (one per line)",
        description: "Open the multiline editor. Format: Spelling = heard variation 1, variation 2. Free: 5; Yap Pro: 1,000.",
        action: {
          type: "button",
          content: "Edit Custom Words",
          onClick: () =>
            openListEditorModal(
              "customWords",
              "Custom Words",
              "One entry per line. Format: Spelling = heard variation 1, variation 2 (Free: 5; Yap Pro: 1,000).",
              "PostgreSQL = post gres, postgres\nHIPAA = hippa\nZettelkasten"
            ),
        },
      },
      {
        id: "savedTextsEditor",
        name: "Voice templates (one per line)",
        description: "Open the multiline editor. Format: spoken phrase => inserted text.",
        action: {
          type: "button",
          content: "Edit Voice Templates",
          onClick: () =>
            openListEditorModal(
              "savedTexts",
              "Voice Templates",
              "One entry per line. Format: spoken phrase => inserted text (use \\n for line breaks).",
              "daily standup => Yesterday / Today / Blockers"
            ),
        },
      },
    ],
  });
}

function onload({ extensionAPI }: { extensionAPI: RoamExtensionAPI }): void {
  loadGeneration++;
  loaded = true;
  cancelPendingMic = false;
  state = "idle";
  targetBlockUid = null;
  apiRef = extensionAPI;

  ensureDefaultSettings(extensionAPI);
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
    label: COMMAND_LABELS.recover,
    callback: () => recoverLastTranscriptCommand(),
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
      if (e.repeat) return;
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === "KeyY") {
        e.preventDefault();
        void toggleDictation();
      }
    };
    window.addEventListener("keydown", keydownHandler);
  }

  const gen = loadGeneration;
  const stored = loadStoredAccount();
  if (stored && Date.now() >= (stored.checkAgainAt ?? 0)) {
    void refreshAccount(stored, httpPost)
      .then((fresh) => {
        if (isCurrent(gen) && fresh && loadStoredAccount()?.token === stored.token) {
          saveStoredAccount(fresh);
        }
      })
      .catch(() => undefined);
  }
}

function onunload(): void {
  loadGeneration++;
  loaded = false;
  cancelPendingMic = true;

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
  closeModal();
  hideToast();
}

export default {
  onload,
  onunload,
};
