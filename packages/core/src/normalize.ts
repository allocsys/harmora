import type { TrackRef } from "./types.ts";

// Arabic-script marks that are optional or typographic: harakat, superscript alef, tatweel.
const ARABIC_MARKS = /[\u064B-\u065F\u0670\u0640]/g;
// Invisible bidi controls (LRM, RLM, embeddings/overrides, isolates) that differ between sources.
const BIDI_CONTROLS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const ARABIC_INDIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;

/**
 * Normalizes free text for matching across sources. Case, whitespace and
 * Unicode composition are normalized, and Persian/Arabic orthographic variants
 * are unified:
 * - Arabic yeh/alef maksura (ي ى) -> Persian yeh (ی)
 * - Arabic kaf (ك) -> Persian keheh (ک)
 * - ZWNJ (half-space) -> a regular space
 * - harakat and tatweel removed, bidi controls removed
 * - Arabic-Indic and Persian digits -> ASCII digits
 * Latin diacritics and other scripts are preserved so distinct titles are
 * never merged by accident.
 */
export function normalizeText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(BIDI_CONTROLS, "")
    .replace(/\u200C/g, " ")
    .replace(ARABIC_MARKS, "")
    .replace(/[\u064A\u0649]/g, "\u06CC")
    .replace(/\u0643/g, "\u06A9")
    .replace(ARABIC_INDIC_DIGITS, (d) => String(d.charCodeAt(0) & 0xf))
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

/** Normalized key used to dedupe tracks across providers by artist+title. */
export function trackKey(ref: TrackRef): string {
  return `${normalizeText(ref.artist)}\u0000${normalizeText(ref.title)}`;
}

// Words that mark another version of the same song, not another song.
const VERSION_WORDS =
  /\b(remix(?:ed)?|mix|live|remaster(?:ed)?|acoustic|instrumental|karaoke|demo|edit|version|session|sessions|unplugged|reprise|rework|re-?recorded|mono|stereo|deluxe|bonus track|bootleg|extended|feat\.?|ft\.?|featuring)\b|ریمیکس|ریمیکس‌|زنده|اجرای زنده|کارائوکی|بی‌کلام/i;

/**
 * The title with its version marks taken off: "Sorrow (Remix 2019)", "Sorrow - 2011 Remastered
 * Version" and "Sorrow (Live at Wembley)" all become "sorrow". Brackets and dash endings are only
 * cut when they hold a version word, so "(I Can't Get No) Satisfaction" and "Part 2" stay as they are.
 */
export function workTitle(title: string): string {
  const cut = title
    .replace(/[([{][^)\]}]*[)\]}]/g, (group) => (VERSION_WORDS.test(group) ? " " : group))
    .replace(/\s+[-–—:]\s+(.*)$/, (rest, tail: string) => (VERSION_WORDS.test(tail) ? "" : rest));
  const plain = normalizeText(cut).replace(/[\s\-–—:,.;]+$/g, "");
  return plain === "" ? normalizeText(title) : plain;
}

/** Whether the title names a version rather than the song itself. */
export function isVersion(title: string): boolean {
  return workTitle(title) !== normalizeText(title);
}

/**
 * Whether two recordings with these names could be a song and someone else's version of it: the
 * same title once version marks are off, and neither artist credit contains the other.
 */
export function isOtherVersion(of: TrackRef, found: TrackRef): boolean {
  if (workTitle(found.title) !== workTitle(of.title)) return false;
  const a = normalizeText(of.artist);
  const b = normalizeText(found.artist);
  if (a === "" || b === "" || a.includes(b) || b.includes(a)) return false;
  return !/karaoke|tribute|کارائوکی/i.test(`${found.artist} ${found.title}`);
}
