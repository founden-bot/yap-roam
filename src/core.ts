export {
  addWord,
  applyWikilinks,
  applyWords,
  extractVaultWords,
  formatTimestamp,
  normalizeTexts,
  normalizeWords,
  polish,
  smartSpace,
  writeMine,
} from "./shared/text-processing";
export {
  hasActivePro,
  isFreeTrial,
  readLease,
  sendSignInCode,
  verifySignInCode,
  refreshAccount,
  getPlansUrl,
} from "./shared/account";
export type { CustomWord, SavedText, YapAccount } from "./shared/types";
export type { SpeechProgress } from "./shared/speech-engine";

import { formatTimestamp, normalizeTexts, normalizeWords, smartSpace } from "./shared/text-processing";
import type { SpeechProgress } from "./shared/speech-engine";
import type { CustomWord, SavedText } from "./shared/types";

export const ROAM_LINKS = {
  download: "https://yapapp.cc/download?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam",
  pricing: "https://yapapp.cc/pricing?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam",
  switcher: "https://yapapp.cc/switch?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam",
  audioToText: "https://yapapp.cc/audio-to-text?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam",
} as const;

export const ROAM_DEFAULT_SETTINGS: Readonly<Record<string, string | boolean>> = {
  language: "en",
  modelTier: "base",
  autoPunctuate: true,
  removeFillers: true,
  spokenPunctuation: false,
  useVaultWords: true,
  autoWikilinkVaultTitles: false,
  includeTimestamps: true,
  customWords: "",
  savedTexts: "",
};

/**
 * Merges newly dictated text onto existing block text without duplicating the dictated text.
 * smartSpace() already returns the text with any needed leading space.
 */
export function mergeBlockText(existing: string, dictated: string): string {
  if (!dictated) return existing;
  if (!existing) return dictated;
  return `${existing}${smartSpace(existing.slice(-1), dictated)}`;
}

/**
 * Validates that a Roam pull result actually returned a readable :block/string before merging.
 * Returns null if the block could not be read, so callers abort rather than overwriting existing content.
 */
export function resolveBlockInsertText(
  pulled: Record<string, unknown> | null | undefined,
  dictated: string
): string | null {
  if (!pulled || typeof pulled[":block/string"] !== "string") return null;
  return mergeBlockText(pulled[":block/string"], dictated);
}

/**
 * Formats progress updates from LocalSpeechEngine.
 * chunkIndex from transcribeInSegments is already 1-based, so never add 1 again.
 */
export function formatSpeechProgress(p: SpeechProgress): string {
  if (p.stage === "wasm") return "Yap: Preparing local speech runtime...";
  if (p.stage === "model") {
    const mb = p.loadedBytes ? ` (${Math.round(p.loadedBytes / 1_048_576)} MB)` : "";
    return p.saved ? `Yap: Loading cached speech model${mb}...` : `Yap: Downloading local speech model once${mb}...`;
  }
  if (p.stage === "warming") return "Yap: Warming up local speech model...";
  if (p.stage === "transcribing") {
    if (p.chunkCount && p.chunkCount > 1 && typeof p.chunkIndex === "number" && p.chunkIndex >= 1) {
      const current = Math.min(Math.max(1, Math.floor(p.chunkIndex)), p.chunkCount);
      return `Yap: Transcribing locally (${current}/${p.chunkCount})...`;
    }
    return "Yap: Transcribing locally...";
  }
  return "Yap: Ready";
}

/**
 * Parses Custom Words lines (newline-separated or semicolon-separated):
 *   PostgreSQL = post gres, postgres
 *   HIPAA = hippa
 *   Zettelkasten
 */
export function parseCustomWordsText(raw: string): CustomWord[] {
  const entries: CustomWord[] = [];
  for (const line of String(raw ?? "").split(/\r?\n|;/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq >= 0) {
      const word = trimmed.slice(0, eq).trim();
      const heard = trimmed
        .slice(eq + 1)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (word) entries.push({ word, heard });
    } else {
      entries.push({ word: trimmed, heard: [] });
    }
  }
  return normalizeWords(entries);
}

/**
 * Parses voice templates (newline-separated or semicolon-separated):
 *   meeting template => ## Notes | - Action items:
 */
export function parseSavedTextsText(raw: string): SavedText[] {
  const items: SavedText[] = [];
  for (const line of String(raw ?? "").split(/\r?\n|;/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const sep = trimmed.indexOf("=>");
    if (sep < 0) continue;
    const name = trimmed.slice(0, sep).trim();
    const text = trimmed.slice(sep + 2).trim().replace(/\\n/g, "\n");
    if (name && text) items.push({ name, text });
  }
  return normalizeTexts(items);
}

/**
 * Formats Custom Words as a Yap Desktop compatible custom-words.json payload.
 */
export function buildDesktopCustomWordsJson(words: CustomWord[]): string {
  const normalized = normalizeWords(words);
  return JSON.stringify(
    {
      version: 1,
      words: normalized.map((w) => ({
        spelling: w.word,
        spoken: w.heard,
      })),
    },
    null,
    2
  );
}

/**
 * Formats transcribed audio segments as Roam child blocks.
 * Never appends promotional or upgrade links into the user's graph.
 */
export function formatRoamSegments(
  segments: Array<{ startSec: number; text: string }>,
  includeTimestamps: boolean
): string[] {
  const blocks: string[] = [];
  for (const seg of segments) {
    const clean = seg.text.trim();
    if (!clean) continue;
    blocks.push(includeTimestamps ? `**[${formatTimestamp(seg.startSec)}]** ${clean}` : clean);
  }
  return blocks;
}

/**
 * Extracts unique Roam page titles from a roamAlphaAPI.q query result.
 */
export function extractRoamPageTitles(rows: unknown): string[] {
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of rows) {
    const title = Array.isArray(row) ? row[0] : row;
    if (typeof title !== "string") continue;
    const trimmed = title.trim();
    if (trimmed.length < 3 || trimmed.length > 80) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}
