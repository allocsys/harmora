import type { ProxyTrait, RecommendationReason } from "@harmora/core";

export type Lang = "en" | "fa";

const en = {
  welcome:
    "Hi! I suggest music you might like.\n\nSend me some artists you love, separated by commas.\nExample: Googoosh, Ebi, Coldplay",
  help: "/menu - your artists, genres, regions and liked songs\n/suggest [mood] - get songs (mood: happy, sad, calm, energetic, romantic, focus, or any tag)\n/avoid <artist> - never suggest an artist\n/country <code> - local charts, e.g. /country IR\n/delete - erase all your data\n\nSend artist names any time to add favorites. Rate songs with 1-5 so I learn your taste.",
  saved: "Saved ✅",
  suggestButton: "🎵 Suggest songs",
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
  complaintSaved: "Thanks, I'll take that into account.",
  askNote: "Tell me what's wrong in one message. Send /help to skip.",
  noteSaved: "Thanks, noted.",
};

const fa: typeof en = {
  welcome:
    "سلام! من آهنگ‌هایی پیشنهاد می‌کنم که شاید دوست داشته باشی.\n\nچند خواننده‌ی محبوبت را با ویرگول بنویس.\nمثال: گوگوش، ابی، داریوش",
  help: "/menu - خواننده‌ها، سبک‌ها، کشورها و آهنگ‌های محبوبت\n/suggest [حال‌وهوا] - پیشنهاد آهنگ (happy, sad, calm, energetic, romantic, focus)\n/avoid <خواننده> - دیگر پیشنهاد نده\n/country <کد> - آهنگ‌های محبوب کشور، مثل /country IR\n/delete - پاک کردن همه‌ی اطلاعاتت\n\nهر وقت خواستی اسم خواننده بفرست. با امتیاز ۱ تا ۵ سلیقه‌ات را یاد می‌گیرم.",
  saved: "ذخیره شد ✅",
  suggestButton: "🎵 آهنگ پیشنهاد بده",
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
    ? `از خواننده‌های جدید، بیشتر به ${what} امتیاز کم داده‌ای. کمتر پیشنهاد بدهم؟`
    : `Among new artists, your low ratings are mostly for ${what}. Should I suggest fewer?`;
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
