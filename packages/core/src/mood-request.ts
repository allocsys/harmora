import { normalizeText } from "./normalize.ts";

export type MoodName = "happy" | "sad" | "calm" | "energetic" | "romantic" | "focus";

/** Words that stand for each mood, Persian and English, already normalized. */
const MOOD_WORDS: Readonly<Record<MoodName, readonly string[]>> = {
  happy: ["happy", "upbeat", "cheerful", "joyful", "feel good", "شاد", "شادی", "خوشحال", "بامزه", "شادی بخش"],
  sad: ["sad", "melancholy", "melancholic", "heartbroken", "crying", "غمگین", "غم", "گریه", "دلتنگ", "دلگیر", "ناراحت"],
  calm: ["calm", "chill", "relaxing", "relax", "peaceful", "quiet", "آرام", "ارام", "آرامش", "شل", "ریلکس"],
  energetic: ["energetic", "energy", "workout", "gym", "party", "dance", "pumped", "پرانرژی", "انرژی", "ورزش", "رقص", "پارتی", "شلوغ"],
  romantic: ["romantic", "romance", "love", "date night", "عاشقانه", "عاشقی", "عشق", "رمانتیک"],
  focus: ["focus", "study", "studying", "concentrate", "concentration", "work", "تمرکز", "درس", "مطالعه", "کار"],
};

/** Phrases that make a message a request rather than an artist name. */
const REQUEST_CUES = [
  "something", "play", "give me", "i want", "i need", "i feel", "feeling", "in the mood", "music for", "songs for", "song for", "suggest",
  "یه چیزی", "یک چیزی", "آهنگ", "اهنگ", "موزیک", "میخوام", "می خوام", "میخواهم", "می خواهم", "حالم", "حال و هوا", "پیشنهاد", "بزن", "برام",
];

const MAX_WORDS = 8;

/**
 * Reads a plain-text request such as "something sad" or "یه آهنگ آرام میخوام" as a mood.
 * It is deliberately strict: with no request cue, or with too many words, it returns
 * `undefined`, so artist names like "Sad Cafe" are still treated as artists.
 */
export function parseMoodRequest(text: string): MoodName | undefined {
  const normalized = normalizeText(text).replace(/[.,!?؟،]/g, " ").replace(/\s+/g, " ").trim();
  if (normalized === "" || normalized.split(" ").length > MAX_WORDS) return undefined;
  const padded = ` ${normalized} `;
  if (!REQUEST_CUES.some((cue) => padded.includes(` ${normalizeText(cue)} `))) return undefined;
  const found = new Set<MoodName>();
  for (const [mood, words] of Object.entries(MOOD_WORDS) as [MoodName, readonly string[]][]) {
    if (words.some((word) => padded.includes(` ${normalizeText(word)} `))) found.add(mood);
  }
  // Two different moods in one message is unclear: let the person use the menu.
  return found.size === 1 ? [...found][0] : undefined;
}
