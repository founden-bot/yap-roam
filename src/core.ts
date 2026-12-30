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

import { formatTimestamp, normalizeTexts, normalizeWords } from "./shared/text-processing";
import type { CustomWord, SavedText } from "./shared/types";

export const ROAM_LINKS = {
  download: "https://yapapp.cc/download?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam",
  pricing: "https://yapapp.cc/pricing?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam",
  switcher: "https://yapapp.cc/switch?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam",
  audioToText: "https://yapapp.cc/audio-to-text?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam",
} as const;

/**
 * Parses multiline Custom Words lines:
 *   PostgreSQL = post gres, postgres
 *   HIPAA = hippa
 *   Zettelkasten
 */
export function parseCustomWordsText(raw: string): CustomWord[] {
  const entries: CustomWord[] = [];
  for (const line of String(raw ?? "").split(/\r?\n/)) {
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
 * Parses multiline voice templates:
 *   meeting template => ## Notes | - Action items:
 */
export function parseSavedTextsText(raw: string): SavedText[] {
  const items: SavedText[] = [];
  for (const line of String(raw ?? "").split(/\r?\n/)) {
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
 */
export function formatRoamSegments(
  segments: Array<{ startSec: number; text: string }>,
  includeTimestamps: boolean,
  truncatedAtMinutes?: number | null
): string[] {
  const blocks: string[] = [];
  for (const seg of segments) {
    const clean = seg.text.trim();
    if (!clean) continue;
    blocks.push(includeTimestamps ? `**[${formatTimestamp(seg.startSec)}]** ${clean}` : clean);
  }
  if (truncatedAtMinutes) {
    blocks.push(
      `Stopped at ${truncatedAtMinutes} minutes (free limit). [Upgrade to Yap Pro](${ROAM_LINKS.pricing}) ($49 first year or $99 one-time lifetime) and run 'Yap: Connect Yap Pro Account' to transcribe recordings up to 4 hours locally.`
    );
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
