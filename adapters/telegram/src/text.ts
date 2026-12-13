import type { ProxyTrait, RecommendationReason, SongProblem } from "@harmora/core";

export type Lang = "en" | "fa";

const en = {
  welcome:
    "Hi! I suggest music you might like.\n\nSend me some artists you love, separated by commas.\nExample: Googoosh, Ebi, Coldplay",
  help: "/menu - your artists, genres, regions and liked songs\n/suggest [mood] - get songs (mood: happy, sad, calm, energetic, romantic, focus, or any tag)\n/blind - rate songs before you see who sings them\n/battle - this or that: pick between songs to teach me your taste\n/avoid <artist> - never suggest an artist\n/country <code> - local charts, e.g. /country IR\n/delete - erase all your data\n\nSend artist names any time to add favorites, paste a song link or forward a song to seed from it, or /import <ListenBrainz username>. Rate songs with 1-5 so I learn your taste.",
  saved: "Saved ✅",
  suggestButton: "🎵 Suggest songs",
  calibrateButton: "🎯 Quick taste check (5 songs)",
  calibrateHint: "Do you like it?",
  battleButton: "⚔️ This or that",
  blindButton: "🙈 Blind rating",
  mystery: "Mystery song",
  blindHint: "Play it and rate it to see who it is.",
  alreadyRated: "Already rated.",
  thisOrThat: "Which would you rather hear?",
  neither: "🤷 Neither",
  stop: "Stop",
  champion: "🏆 Your champion:",
  noChampion: "No champion this time.",
  preview: "▶️ Preview",
  tooFast: "That's a lot of lookups at once. Try again in a minute.",
  crowded: "Lots of people are asking for songs right now. Try again in a moment.",
  slowDown: "One preview at a time, please. Try again in a moment.",
  noPreview: "No preview available for that song right now.",
  battleOver: "That match is over. Send /battle for a new one.",
  calibrated: "Thanks, now I know you better.",
  didYouMean: "Did you mean one of these instead of",
  keepTyped: "Keep as typed",
  nameFixed: "Saved as",
  seeded: "Seeded with",
  seedFailed: "I couldn't read that song link. Send artist names, or a YouTube, Spotify or Deezer track link.",
  importUsage: "Usage: /import <ListenBrainz username> - brings in your top artists",
  imported: "Imported artists:",
  importFailed: "No public ListenBrainz artists found for that username.",
  back: "‹ Back",
  next: "Next ›",
  more: "🔄 More songs",
  searching: "Looking for songs…",
  busy: "Still working on your songs. Please wait a moment.",
  nothing: "I couldn't find anything new. Add more artists or try another mood.",
  trouble: "Some music sources are not answering, so results may be limited.",
  needArtists: "First tell me some artists you love, separated by commas.",
  avoidUsage: "Usage: /avoid <artist>",
  avoided: "OK, I won't suggest that artist.",
  countryUsage: "Usage: /country <two-letter code>, e.g. /country IR",
  countrySaved: "Country saved.",
  deleted: "All your data has been erased. Send /start to begin again.",
  rated: "Thanks!",
  expired: "I no longer know that song. Send /suggest for new ones.",
  error: "Something went wrong. Please try again.",
  listen: "▶️ YouTube",
  yes: "Yes, fewer of those",
  no: "No, that's not it",
  other: "Something else",
  lowSongs: "You rated these new songs low:",
  whatWrong: "Tap a song to say what was wrong.",
  whatWrongWith: "What was wrong with",
  skip: "Skip",
  singer: "Don't like the singer",
  style: "Wrong style",
  language: "Wrong language",
  song: "Just this song",
  complaintSaved: "Thanks, I'll take that into account.",
  askNote: "Tell me what's wrong in one message. Send /help to skip.",
  noteSaved: "Thanks, noted.",
};

const fa: typeof en = {
  welcome:
    "سلام! من آهنگ‌هایی پیشنهاد می‌کنم که شاید دوست داشته باشی.\n\nچند خواننده‌ی محبوبت را با ویرگول بنویس.\nمثال: گوگوش، ابی، داریوش",
  help: "/menu - خواننده‌ها، سبک‌ها، کشورها و آهنگ‌های محبوبت\n/suggest [حال‌وهوا] - پیشنهاد آهنگ (happy, sad, calm, energetic, romantic, focus)\n/blind - امتیاز بده، بعد ببین خواننده کیست\n/battle - این یا آن: بین آهنگ‌ها انتخاب کن تا سلیقه‌ات را بشناسم\n/avoid <خواننده> - دیگر پیشنهاد نده\n/country <کد> - آهنگ‌های محبوب کشور، مثل /country IR\n/delete - پاک کردن همه‌ی اطلاعاتت\n\nهر وقت خواستی اسم خواننده بفرست، لینک آهنگ بچسبان یا آهنگی فوروارد کن، یا /import <نام کاربری ListenBrainz>. با امتیاز ۱ تا ۵ سلیقه‌ات را یاد می‌گیرم.",
  saved: "ذخیره شد ✅",
  suggestButton: "🎵 آهنگ پیشنهاد بده",
  calibrateButton: "🎯 سنجش سریع سلیقه (۵ آهنگ)",
  calibrateHint: "دوستش داری؟",
  battleButton: "⚔️ این یا آن",
  blindButton: "🙈 امتیاز ناشناس",
  mystery: "آهنگ ناشناس",
  blindHint: "گوش کن و امتیاز بده تا ببینی کیست.",
  alreadyRated: "قبلاً امتیاز داده‌ای.",
  thisOrThat: "کدام را ترجیح می‌دهی؟",
  neither: "🤷 هیچ‌کدام",
  stop: "بس است",
  champion: "🏆 قهرمان تو:",
  noChampion: "این بار قهرمانی در کار نیست.",
  preview: "▶️ پیش‌نمایش",
  tooFast: "خیلی سریع درخواست دادی. یک دقیقه دیگر دوباره امتحان کن.",
  crowded: "الان خیلی‌ها آهنگ می‌خواهند. کمی بعد دوباره امتحان کن.",
  slowDown: "هر بار فقط یک پیش‌نمایش. کمی بعد دوباره امتحان کن.",
  noPreview: "فعلاً پیش‌نمایشی برای این آهنگ در دسترس نیست.",
  battleOver: "این دور تمام شده. برای دور جدید /battle را بفرست.",
  calibrated: "ممنون، حالا بهتر می‌شناسمت.",
  didYouMean: "منظورت یکی از این‌ها بود به‌جای",
  keepTyped: "همان که نوشتم",
  nameFixed: "ذخیره شد:",
  seeded: "با این آهنگ شروع می‌کنم:",
  seedFailed: "این لینک آهنگ را نتوانستم بخوانم. اسم خواننده بفرست، یا لینک آهنگ یوتیوب، اسپاتیفای یا دیزر.",
  importUsage: "روش استفاده: /import <نام کاربری ListenBrainz> - خواننده‌های محبوبت را می‌آورد",
  imported: "خواننده‌های واردشده:",
  importFailed: "برای این نام کاربری، خواننده‌ی عمومی در ListenBrainz پیدا نشد.",
  back: "قبلی",
  next: "بعدی",
  more: "🔄 آهنگ‌های بیشتر",
  searching: "دارم دنبال آهنگ می‌گردم…",
  busy: "هنوز دارم آهنگ پیدا می‌کنم. کمی صبر کن.",
  nothing: "چیز تازه‌ای پیدا نکردم. خواننده‌های بیشتری اضافه کن.",
  trouble: "بعضی منابع موسیقی جواب نمی‌دهند، شاید نتیجه‌ها کم باشد.",
  needArtists: "اول چند خواننده‌ی محبوبت را با ویرگول بنویس.",
  avoidUsage: "روش استفاده: /avoid <خواننده>",
  avoided: "باشه، دیگر پیشنهادش نمی‌دهم.",
  countryUsage: "روش استفاده: /country <کد دوحرفی>، مثل /country IR",
  countrySaved: "کشور ذخیره شد.",
  deleted: "همه‌ی اطلاعاتت پاک شد. برای شروع دوباره /start را بفرست.",
  rated: "ممنون!",
  expired: "این آهنگ را دیگر ندارم. دوباره /suggest را بفرست.",
  error: "مشکلی پیش آمد. دوباره تلاش کن.",
  listen: "▶️ یوتیوب",
  yes: "بله، کمتر باشد",
  no: "نه، مشکل این نیست",
  other: "چیز دیگر",
  lowSongs: "به این آهنگ‌های جدید امتیاز کم دادی:",
  whatWrong: "روی هر آهنگ بزن و بگو مشکلش چه بود.",
  whatWrongWith: "مشکل این چه بود:",
  skip: "رد کردن",
  singer: "خواننده را دوست ندارم",
  style: "سبکش مناسب نیست",
  language: "زبانش مناسب نیست",
  song: "فقط همین آهنگ",
  complaintSaved: "ممنون، در نظر می‌گیرم.",
  askNote: "در یک پیام بنویس مشکل چیست. برای رد کردن /help را بفرست.",
  noteSaved: "ممنون، یادداشت شد.",
};

export const TEXT: Readonly<Record<Lang, typeof en>> = { en, fa };

/** The yes/no question about what the low-rated new artists have in common. */
export function askAbout(trait: ProxyTrait, lang: Lang): string {
  const isFa = lang === "fa";
  let what: string;
  if (trait.kind === "script") {
    what =
      trait.value === "persian"
        ? isFa ? "آهنگ‌های فارسی" : "Persian-script songs"
        : isFa ? "آهنگ‌های غیرفارسی" : "Latin-script songs";
  } else if (trait.kind === "country") {
    const name = new Intl.DisplayNames([lang], { type: "region" }).of(trait.value) ?? trait.value;
    what = isFa ? `خواننده‌هایی از ${name}` : `artists from ${name}`;
  } else {
    what = isFa ? `سبک «${trait.value}»` : `“${trait.value}” songs`;
  }
  return isFa
    ? `بیشترشان ${what} هستند. از این‌ها کمتر پیشنهاد بدهم؟`
    : `Most of them are ${what}. Should I suggest fewer of those?`;
}

export function describeReason(reason: RecommendationReason, lang: Lang): string {
  const isFa = lang === "fa";
  switch (reason.kind) {
    case "similar-track":
      return isFa ? `شبیه ${reason.seed.title}` : `Similar to ${reason.seed.title}`;
    case "similar-artist":
      return isFa ? `چون ${reason.seed} را دوست داری` : `Because you like ${reason.seed}`;
    case "favorite-artist":
      return isFa ? "از خواننده‌ای که دوست داری" : "From an artist you like";
    case "tag":
      return isFa ? `سبک ${reason.tag}` : `${reason.tag} you like`;
    case "mood":
      return isFa ? `حال‌وهوای ${reason.mood}` : `${reason.mood} mood`;
    case "country-chart":
      return isFa ? "محبوب در کشورت" : `popular in ${reason.country}`;
  }
}
