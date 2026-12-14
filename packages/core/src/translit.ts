/**
 * A rough Persian-to-Latin romanization, for singing along. Persian leaves short vowels out
 * of its writing, so the vowels here are guessed: expect "men" where a speaker says "man".
 * It is not a standard transliteration and is meant to be read as an aid, not as a spelling.
 */

const CONSONANTS: Readonly<Record<string, string>> = {
  ب: "b", پ: "p", ت: "t", ث: "s", ج: "j", چ: "ch", ح: "h", خ: "kh", د: "d", ذ: "z",
  ر: "r", ز: "z", ژ: "zh", س: "s", ش: "sh", ص: "s", ض: "z", ط: "t", ظ: "z", ع: "'",
  غ: "gh", ف: "f", ق: "gh", ک: "k", ك: "k", گ: "g", ل: "l", م: "m", ن: "n", ه: "h",
  ة: "h", ء: "'", ئ: "'", ؤ: "'",
};

const SHORT_VOWELS: Readonly<Record<string, string>> = {
  "\u064E": "a", // fatha
  "\u0650": "e", // kasra
  "\u064F": "o", // damma
};

const MARKS: Readonly<Record<string, string>> = { "،": ",", "؛": ";", "؟": "?", "٪": "%" };

/** Consonant pairs a Persian word can end in, as in "dust" or "dard". */
const FINAL_CLUSTERS = new Set(["st", "sht", "ft", "kht", "nd", "rd", "rg", "rz", "rs", "nj", "ng", "mp"]);

/** Persian (۰-۹) and Arabic-Indic (٠-٩) digits to 0-9. */
function digit(ch: string): string | undefined {
  const code = ch.charCodeAt(0);
  if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0);
  if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
  return undefined;
}

const isLetter = (ch: string | undefined): boolean =>
  ch !== undefined && (ch in CONSONANTS || "اآأإوی".includes(ch) || ch === "ي" || ch === "ى");

const isConsonantLetter = (ch: string | undefined): boolean => ch !== undefined && ch in CONSONANTS;

function romanizeWord(word: string): string {
  const chars = [...word];
  let out = "";
  /** Consonants written since the last vowel. */
  let run = "";
  let hadVowel = false;
  let lastLetter: string | undefined;

  const vowel = (v: string) => {
    out += v;
    run = "";
    hadVowel = true;
  };
  const consonant = (c: string, atEnd: boolean) => {
    if (run !== "" && !(atEnd && hadVowel && FINAL_CLUSTERS.has(run + c))) {
      out += "e";
      run = "";
    }
    out += c;
    run += c;
  };

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i] as string;
    const next = chars[i + 1];
    const atEnd = !chars.slice(i + 1).some((c) => isLetter(c) || c in SHORT_VOWELS || c === "\u0651");
    const afterConsonant = run !== "";
    const beforeConsonantOrEnd = next === undefined || isConsonantLetter(next);

    if (ch in SHORT_VOWELS) {
      vowel(SHORT_VOWELS[ch] as string);
    } else if (ch === "\u0651") {
      // Shadda doubles the consonant before it.
      const last = out.slice(-1);
      if (last !== "" && !"aeiou".includes(last)) out += last;
    } else if (ch === "\u0652" || ch === "\u200c") {
      // Sukun marks no vowel; a half-space ends the syllable.
      if (ch === "\u200c") run = "";
    } else if (ch === "آ") {
      vowel("a");
    } else if (ch === "ا" || ch === "أ" || ch === "إ") {
      vowel("a");
    } else if (ch === "و") {
      if (afterConsonant && beforeConsonantOrEnd) vowel("u");
      else consonant("v", atEnd);
    } else if (ch === "ی" || ch === "ي" || ch === "ى") {
      if (afterConsonant && beforeConsonantOrEnd) vowel("i");
      else consonant("y", atEnd);
    } else if (ch === "ه" && atEnd && afterConsonant && lastLetter !== undefined) {
      // A word-final heh after a consonant is the vowel "e", as in "khane".
      vowel("e");
    } else if (ch in CONSONANTS) {
      consonant(CONSONANTS[ch] as string, atEnd);
    }
    if (isLetter(ch)) lastLetter = ch;
  }
  return out;
}

/** The text with its Persian-script parts romanized; Latin text and spacing stay as they are. */
export function romanizePersian(text: string): string {
  let out = "";
  let word = "";
  const flush = () => {
    out += romanizeWord(word);
    word = "";
  };
  for (const ch of text) {
    const mark = MARKS[ch];
    const num = digit(ch);
    if (mark !== undefined || num !== undefined) {
      flush();
      out += mark ?? num ?? "";
    } else if (/[\u0600-\u06FF\u200c]/.test(ch)) {
      word += ch;
    } else {
      flush();
      out += ch;
    }
  }
  flush();
  return out;
}

/** Whether the text has any Persian or Arabic script in it. */
export function hasPersianScript(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}
