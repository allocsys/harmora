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
