/** The bot's menu: one message, edited in place, with sub-menus for everything the listener can do. */
import { createHash } from "node:crypto";
import { OCCASIONS, UnknownSongError, normalizeText } from "@harmora/core";
import type { Adventure, Popularity, RecommendationEngine, UserProfile } from "@harmora/core";
import type { Button, TelegramUser } from "./api.ts";
import { OCCASION_NAMES, TEXT as TEXTS } from "./text.ts";
import type { Lang } from "./text.ts";

const PAGE_SIZE = 8;
const MAX_SONGS = 100;
const MAX_LENGTH = 100;

const GENRES: readonly (readonly [tag: string, en: string, fa: string])[] = [
  ["pop", "Pop", "پاپ"],
  ["rock", "Rock", "راک"],
  ["hip hop", "Hip hop", "هیپ‌هاپ"],
  ["electronic", "Electronic", "الکترونیک"],
  ["jazz", "Jazz", "جاز"],
  ["blues", "Blues", "بلوز"],
  ["classical", "Classical", "کلاسیک"],
  ["metal", "Metal", "متال"],
  ["indie", "Indie", "ایندی"],
  ["folk", "Folk", "فولک"],
  ["r&b", "R&B", "آر‌اند‌بی"],
  ["latin", "Latin", "لاتین"],
  ["persian pop", "Persian pop", "پاپ ایرانی"],
  ["persian traditional", "Persian traditional", "سنتی ایرانی"],
];

/** Countries Deezer publishes a chart for, offered for exploring. */
const CHARTS = ["TR", "US", "GB", "DE", "FR", "ES", "IT", "BR", "JP", "KR", "MX", "EG", "SA", "LB", "SE", "NG"];
const REGIONS = ["IR", "US", "GB", "DE", "FR", "TR", "ES", "IT", "BR", "IN", "KR", "JP"];
const ADVENTURES = ["familiar", "balanced", "adventurous"] as const;
const POPULARITIES = ["hits", "any", "obscure"] as const;
const LANGUAGES = ["fa", "en", "tr", "ar", "es", "de", "fr", "ko", "ja", "hi"];
const DECADES = [1960, 1970, 1980, 1990, 2000, 2010, 2020];
const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

const en = {
  button: "🎛 Menu",
  home: "What would you like to do?",
  byMood: "🎭 By mood",
  moodHome: "What are you in the mood for?",
  occasions: "🗓 Occasions",
  occasionsHome: "Decks for the calendar. Pick one.",
  moods: "😊 Happy|😢 Sad|😌 Calm|⚡ Energetic|💕 Romantic|🎯 Focus",
  play: "🎮 Rate & play",
  playHome: "Teach me your taste.",
  music: "🎶 My music",
  musicHome: "What should I build your suggestions on?",
  settings: "⚙️ Settings",
  settingsHome: "Settings",
  importButton: "📥 Import from ListenBrainz",
  wrapped: "📸 My month",
  askImport: "Send your ListenBrainz username.",
  askAvoid: "Send the artists you never want to hear, separated by commas.",
  help: "❓ Help",
  erase: "🗑 Delete my data",
  eraseAsk: "Erase all your data? This can't be undone.",
  eraseYes: "Yes, erase everything",
  artists: "🎤 Artists",
  genres: "🎼 Genres",
  regions: "🌍 Regions",
  songs: "❤️ Liked songs",
  avoided: "🚫 Avoided artists",
  avoidedList: "Artists you never want to hear. Tap one to allow them again.",
  artistList: "Your favorite artists. Tap one to remove it.",
  genreList: "Tap genres to add or remove them.",
  regionList: "Tap countries whose popular music you want. Some have no chart yet.",
  songList: "Songs you like (rated 4 or 5, or added). Tap one to remove it.",
  empty: "Nothing here yet.",
  add: "➕ Add",
  askArtist: "Send the artist names, separated by commas.",
  askSong: "Send the song as: Artist - Title",
  badSong: "Please send it as: Artist - Title",
  home_: "‹ Back",
  steer: "🎚 Steering",
  steerHome: "Tune how I pick songs.",
  familiar: "🏠 Familiar",
  balanced: "⚖️ Balanced",
  adventurous: "🧭 Adventurous",
  languages: "🗣 Languages",
  languageList: "Tap the languages you like.",
  strictOn: "✅ Only these languages",
  strictOff: "Only these languages",
  hits: "🔥 Hits",
  any: "🎵 Any",
  obscure: "💎 Hidden gems",
  explicitOn: "✅ No explicit lyrics",
  explicitOff: "No explicit lyrics",
  guessesOn: "✅ Show my rating guesses",
  guessesOff: "Show my rating guesses",
  decades: "📅 Decades",
  decadeList: "Tap the decades you like most.",
  age: "🎂 Age",
  askAge: "Send your age as a number (10 to 100).",
  badAge: "Please send a number between 10 and 100.",
  clearAge: "Clear my age",
  learned: "🧠 What I learned",
  alerts: "🔔 New release alerts",
  alertsOn: "✅ New release alerts",
  alertsNote: "I'll message you when your favorite artists put out something new. Tap the button again to stop.",
  collections: "📚 Collections",
  collectionsHome: "Your songs, sorted from your ratings.",
  colNew: "🌱 New artists I loved",
  colUnrated: "📌 Named, not rated yet",
  colGems: "💎 Hidden gems I loved",
  exportButton: "📤 Export",
  exportM3u: "🎧 {name} — {n} songs as a playlist file (.m3u). Links open Deezer, or a YouTube search where there is no Deezer page.",
  more: "…and {n} more. Export sends them all.",
  bubble: "🫧 Bubble score",
  explore: "🗺 Region explorer",
  radarButton: "📡 Emerging radar",
  albumButton: "💿 Album mode",
  exploreHome: "What's charting where? Pick a country.",
  bubbleLabels: "Narrow|Balanced|Wide",
  bubbleText:
    "Your taste bubble: {score}/100 ({label})\n\nYour liked songs spread over about {styles} styles and {artists} artists. The most common style is {top}, in {share}% of them.\n\nHigher means wider. To widen it, try Adventurous in Settings > Steering.",
  bubbleTry: "🎯 Challenge: try {style}",
  bubbleNone: "Rate at least 5 songs 4 or 5 first, then I can measure how wide your taste is.",
  learnedHome: "Here is what I picked up from your ratings. Check it and correct me.",
  learnedArtists: "🎤 Artists you seem to like",
  learnedTags: "🎼 Styles you seem to like",
  learnedDown: "⬇️ Pushed down",
  artistsHint: "📌 makes a favorite, 🚫 hides them.",
  tagsHint: "📌 picks the genre, 🔇 hides every song with it.",
  downHint: "Tap one to stop counting your ratings against them.",
  mutedHint: "Hidden styles. Tap to show them again:",
  noneYet: "Nothing here yet. Rate some songs first.",
  suggest: "🎵 Suggest songs",
  lists: "📁 My lists",
  listsHome: "Lists you made. Add songs with 📁 on a card.",
  newList: "➕ New list",
  askList: "Send a name for the list.",
  pickList: "Add to which list?",
  listAdded: "Added to",
  listHas: "Already on",
  listFull: "That list is full.",
  listsFull: "You have the most lists allowed. Delete one first.",
  listGone: "That song or list is gone.",
  deleteList: "🗑 Delete list",
  deleteListAsk: "Delete this list?",
  deleteListYes: "Yes, delete",
  removeHint: "Tap a song to take it off.",
};

const fa: typeof en = {
  button: "🎛 منو",
  home: "چه کار کنیم؟",
  byMood: "🎭 بر اساس حال‌وهوا",
  moodHome: "حال‌وهوایت چیست؟",
  occasions: "🗓 مناسبت‌ها",
  occasionsHome: "دسته‌آهنگ برای مناسبت‌ها. یکی را انتخاب کن.",
  moods: "😊 شاد|😢 غمگین|😌 آرام|⚡ پرانرژی|💕 عاشقانه|🎯 تمرکز",
  play: "🎮 امتیاز و بازی",
  playHome: "سلیقه‌ات را به من یاد بده.",
  music: "🎶 موسیقی من",
  musicHome: "پیشنهادها را بر چه اساسی بسازم؟",
  settings: "⚙️ تنظیمات",
  settingsHome: "تنظیمات",
  importButton: "📥 وارد کردن از ListenBrainz",
  wrapped: "📸 ماه من",
  askImport: "نام کاربری ListenBrainz را بفرست.",
  askAvoid: "خواننده‌هایی که نمی‌خواهی بشنوی را با ویرگول بفرست.",
  help: "❓ راهنما",
  erase: "🗑 پاک کردن اطلاعاتم",
  eraseAsk: "همه‌ی اطلاعاتت پاک شود؟ برگشت ندارد.",
  eraseYes: "بله، همه را پاک کن",
  artists: "🎤 خواننده‌ها",
  genres: "🎼 سبک‌ها",
  regions: "🌍 کشورها",
  songs: "❤️ آهنگ‌های محبوب",
  avoided: "🚫 خواننده‌های ردشده",
  avoidedList: "خواننده‌هایی که نمی‌خواهی بشنوی. برای اجازه‌ی دوباره روی نام بزن.",
  artistList: "خواننده‌های محبوبت. برای حذف روی نام بزن.",
  genreList: "برای اضافه یا حذف روی سبک بزن.",
  regionList: "کشورهایی که موسیقی محبوبشان را می‌خواهی انتخاب کن. بعضی‌ها هنوز فهرستی ندارند.",
  songList: "آهنگ‌هایی که دوست داری (امتیاز ۴ یا ۵، یا اضافه‌شده). برای حذف روی آن بزن.",
  empty: "هنوز چیزی اینجا نیست.",
  add: "➕ افزودن",
  askArtist: "نام خواننده‌ها را با ویرگول بفرست.",
  askSong: "آهنگ را این‌طور بفرست: خواننده - نام آهنگ",
  badSong: "لطفاً این‌طور بفرست: خواننده - نام آهنگ",
  home_: "‹ برگشت",
  steer: "🎚 تنظیم پیشنهادها",
  steerHome: "نحوه انتخاب آهنگ‌ها را تنظیم کن.",
  familiar: "🏠 آشنا",
  balanced: "⚖️ متعادل",
  adventurous: "🧭 ماجراجویانه",
  languages: "🗣 زبان‌ها",
  languageList: "زبان‌هایی که دوست داری را انتخاب کن.",
  strictOn: "✅ فقط این زبان‌ها",
  strictOff: "فقط این زبان‌ها",
  hits: "🔥 پرطرفدارها",
  any: "🎵 هرچه",
  obscure: "💎 کمترشنیده‌شده‌ها",
  explicitOn: "✅ بدون متن صریح",
  explicitOff: "بدون متن صریح",
  guessesOn: "✅ نمایش حدس امتیاز",
  guessesOff: "نمایش حدس امتیاز",
  decades: "📅 دهه‌ها",
  decadeList: "دهه‌هایی که بیشتر دوست داری را انتخاب کن.",
  age: "🎂 سن",
  askAge: "سنت را به‌صورت عدد بفرست (۱۰ تا ۱۰۰).",
  badAge: "لطفاً عددی بین ۱۰ و ۱۰۰ بفرست.",
  clearAge: "پاک کردن سن",
  learned: "🧠 چی یاد گرفتم",
  alerts: "🔔 خبر آهنگ‌های تازه",
  alertsOn: "✅ خبر آهنگ‌های تازه",
  alertsNote: "وقتی خواننده‌های محبوبت چیز تازه‌ای منتشر کنند، برایت پیام می‌فرستم. برای قطع، دوباره روی دکمه بزن.",
  collections: "📚 مجموعه‌ها",
  collectionsHome: "آهنگ‌هایت، دسته‌بندی‌شده از روی امتیازهایت.",
  colNew: "🌱 خواننده‌های تازه‌ای که دوست داشتم",
  colUnrated: "📌 نام‌برده، هنوز بدون امتیاز",
  colGems: "💎 گنج‌های کمتر شنیده‌شده‌ای که دوست داشتم",
  exportButton: "📤 خروجی",
  exportM3u: "🎧 {name} — {n} آهنگ به‌صورت فایل فهرست پخش (.m3u). پیوندها Deezer را باز می‌کنند، یا اگر صفحه‌ای در Deezer نباشد، جست‌وجوی YouTube را.",
  more: "…و {n} مورد دیگر. خروجی همه را می‌فرستد.",
  bubble: "🫧 حباب سلیقه",
  explore: "🗺 گشت‌وگذار کشورها",
  radarButton: "📡 رادار تازه‌ها",
  albumButton: "💿 حالت آلبوم",
  exploreHome: "کجا چه چیزی محبوب است؟ یک کشور انتخاب کن.",
  bubbleLabels: "تنگ|متعادل|گسترده",
  bubbleText:
    "حباب سلیقه‌ات: {score} از ۱۰۰ ({label})\n\nآهنگ‌های محبوبت حدود {styles} سبک و {artists} خواننده را در بر می‌گیرد. رایج‌ترین سبک {top} است، در {share}٪ آن‌ها.\n\nعدد بالاتر یعنی سلیقه‌ی گسترده‌تر. برای گسترده‌تر شدن، «ماجراجویانه» را در تنظیمات > تنظیم پیشنهادها امتحان کن.",
  bubbleTry: "🎯 چالش: {style} را امتحان کن",
  bubbleNone: "اول دست‌کم ۵ آهنگ را ۴ یا ۵ امتیاز بده تا بتوانم گستردگی سلیقه‌ات را بسنجم.",
  learnedHome: "این‌ها چیزهایی است که از امتیازهایت یاد گرفتم. بررسی کن و اصلاحم کن.",
  learnedArtists: "🎤 خواننده‌هایی که انگار دوست داری",
  learnedTags: "🎼 سبک‌هایی که انگار دوست داری",
  learnedDown: "⬇️ پایین‌تر برده‌شده",
  artistsHint: "📌 محبوبش می‌کند، 🚫 حذفش می‌کند.",
  tagsHint: "📌 سبک را انتخاب می‌کند، 🔇 همه‌ی آهنگ‌های آن را مخفی می‌کند.",
  downHint: "برای اینکه امتیازهایت دیگر علیه آن‌ها حساب نشود روی نامشان بزن.",
  mutedHint: "سبک‌های مخفی. برای نمایش دوباره روی آن بزن:",
  noneYet: "هنوز چیزی اینجا نیست. اول چند آهنگ امتیاز بده.",
  suggest: "🎵 آهنگ پیشنهاد بده",
  lists: "📁 فهرست‌های من",
  listsHome: "فهرست‌هایی که ساخته‌ای. با 📁 روی کارت آهنگ اضافه کن.",
  newList: "➕ فهرست تازه",
  askList: "نامی برای فهرست بفرست.",
  pickList: "به کدام فهرست اضافه شود؟",
  listAdded: "اضافه شد به",
  listHas: "از قبل هست در",
  listFull: "این فهرست پر است.",
  listsFull: "به بیشترین تعداد فهرست رسیده‌ای. اول یکی را پاک کن.",
  listGone: "این آهنگ یا فهرست دیگر نیست.",
  deleteList: "🗑 پاک کردن فهرست",
  deleteListAsk: "این فهرست پاک شود؟",
  deleteListYes: "بله، پاک کن",
  removeHint: "برای برداشتن آهنگ روی آن بزن.",
};

export interface PlaylistTrack {
  readonly artist: string;
  readonly title: string;
  readonly externalIds?: Readonly<Record<string, string | undefined>>;
}

const oneLine = (text: string) => text.replace(/[\r\n]+/g, " ").trim();

/** A safe .m3u filename from a list name, keeping Persian and other scripts. */
export function playlistFilename(name: string): string {
  const slug = oneLine(name)
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return `${slug === "" ? "harmora-playlist" : slug}.m3u`;
}

/**
 * An extended M3U playlist. No provider is asked for links: a Deezer page when
 * the track already carries that id, otherwise a YouTube search for it.
 */
export function playlistM3u(name: string, tracks: readonly PlaylistTrack[]): string {
  const lines = ["#EXTM3U", `#PLAYLIST:${oneLine(name)}`];
  for (const track of tracks) {
    const artist = oneLine(track.artist);
    const title = oneLine(track.title);
    const deezer = track.externalIds?.deezer;
    const url = deezer
      ? `https://www.deezer.com/track/${encodeURIComponent(deezer)}`
      : `https://www.youtube.com/results?search_query=${encodeURIComponent(`${artist} ${title}`)}`;
    lines.push(`#EXTINF:-1,${artist} - ${title}`, url);
  }
  return `${lines.join("\n")}\n`;
}

const TEXT: Readonly<Record<Lang, typeof en>> = { en, fa };

export const menuButton = (lang: Lang): Button => ({ text: TEXT[lang].button, callback_data: "m:home" });

/** Short stable id for a name, so button data stays within Telegram's 64 bytes. */
const idOf = (name: string) => createHash("sha256").update(normalizeText(name)).digest("base64url").slice(0, 12);

interface Screen {
  readonly text: string;
  readonly buttons: Button[][];
}

export interface MenuOptions {
  readonly engine: RecommendationEngine;
  readonly send: (chatId: number, text: string, buttons?: Button[][]) => Promise<unknown>;
  readonly edit: (method: string, chatId: number, messageId: number, content: Record<string, unknown>) => Promise<void>;
  readonly ensureProfile: (user: TelegramUser) => Promise<UserProfile>;
  /** Runs before a listener's data is erased. */
  readonly beforeDelete: (userId: string) => Promise<void>;
  readonly langOf: (user: TelegramUser) => Lang;
  /** The two actions that typed answers share with the commands. */
  readonly avoid: (chatId: number, user: TelegramUser, text: string) => Promise<void>;
  readonly importUser: (chatId: number, user: TelegramUser, text: string) => Promise<void>;
  /** Sends the picture of the listener's last 30 days. */
  readonly wrapped: (chatId: number, user: TelegramUser) => Promise<void>;
  /** Sends a playlist file (.m3u) as a document. */
  readonly sendPlaylist: (chatId: number, filename: string, content: string, caption: string) => Promise<void>;
  /** Turns new-release alerts on or off; the language is kept for the messages sent later. */
  readonly setReleaseAlerts: (userId: string, on: boolean, lang: Lang) => Promise<void>;
}

/** In the order of the `moods` labels. */
const MOODS = ["happy", "sad", "calm", "energetic", "romantic", "focus"];

export function createMenu({ engine, send, edit, ensureProfile, langOf, avoid, importUser, beforeDelete, wrapped, sendPlaylist, setReleaseAlerts }: MenuOptions) {
  // What the next typed message is meant to add. In memory only.
  const awaiting = new Map<number, "artist" | "song" | "age" | "avoid" | "import" | "list">();
  /** The song to put on the list whose name is awaited, by person. */
  const pending = new Map<number, string>();

  const back = (lang: Lang, data = "m:home"): Button => ({ text: TEXT[lang].home_, callback_data: data });

  function home(lang: Lang): Screen {
    const t = TEXT[lang];
    return {
      text: t.home,
      buttons: [
        [{ text: t.suggest, callback_data: "go" }],
        [{ text: t.byMood, callback_data: "m:md" }, { text: t.play, callback_data: "m:p" }],
        [{ text: t.music, callback_data: "m:m" }, { text: t.settings, callback_data: "m:o" }],
      ],
    };
  }

  function moods(lang: Lang): Screen {
    const t = TEXT[lang];
    const buttons: Button[][] = [];
    for (const [i, label] of t.moods.split("|").entries()) {
      const button = { text: label, callback_data: `md:${MOODS[i]}` };
      if (i % 2 === 0) buttons.push([button]);
      else buttons.at(-1)!.push(button);
    }
    buttons.push([{ text: t.occasions, callback_data: "m:oc" }], [back(lang)]);
    return { text: t.moodHome, buttons };
  }

  const play = (lang: Lang): Screen => ({
    text: TEXT[lang].playHome,
    buttons: [
      [{ text: TEXTS[lang].calibrateButton, callback_data: "cal" }],
      [{ text: TEXTS[lang].battleButton, callback_data: "battle" }],
      [{ text: TEXTS[lang].blindButton, callback_data: "blind" }],
      [{ text: TEXTS[lang].quizButton, callback_data: "guess" }],
      [{ text: TEXTS[lang].friends, callback_data: "fr" }],
      [{ text: TEXT[lang].explore, callback_data: "m:look" }],
      [{ text: TEXT[lang].radarButton, callback_data: "em" }],
      [{ text: TEXT[lang].albumButton, callback_data: "alb" }],
      [back(lang)],
    ],
  });

  const occasions = (lang: Lang): Screen => ({
    text: TEXT[lang].occasionsHome,
    buttons: [
      ...Object.keys(OCCASIONS).map((key) => [
        { text: OCCASION_NAMES[lang][key as keyof typeof OCCASIONS], callback_data: `oc:${key}` },
      ]),
      [back(lang, "m:md")],
    ],
  });

  function explore(lang: Lang): Screen {
    const names = new Intl.DisplayNames([lang], { type: "region" });
    const buttons: Button[][] = [];
    for (const [i, code] of CHARTS.entries()) {
      const button = { text: names.of(code) ?? code, callback_data: `rg:${code}` };
      if (i % 2 === 0) buttons.push([button]);
      else buttons.at(-1)!.push(button);
    }
    buttons.push([back(lang, "m:p")]);
    return { text: TEXT[lang].exploreHome, buttons };
  }

  function music(lang: Lang): Screen {
    const t = TEXT[lang];
    return {
      text: t.musicHome,
      buttons: [
        [{ text: t.artists, callback_data: "m:a:0" }, { text: t.songs, callback_data: "m:s:0" }],
        [{ text: t.genres, callback_data: "m:g" }, { text: t.avoided, callback_data: "m:v:0" }],
        [{ text: TEXTS[lang].rediscoverButton, callback_data: "redisc" }, { text: t.collections, callback_data: "m:c" }],
        [{ text: t.lists, callback_data: "m:u" }, { text: t.importButton, callback_data: "m:imp" }],
        [{ text: t.wrapped, callback_data: "m:wr" }],
        [back(lang)],
      ],
    };
  }

  function settings(lang: Lang, alertsOn: boolean): Screen {
    const t = TEXT[lang];
    return {
      text: alertsOn ? `${t.settingsHome}\n\n${t.alertsNote}` : t.settingsHome,
      buttons: [
        [{ text: t.steer, callback_data: "m:t" }, { text: t.regions, callback_data: "m:r" }],
        [{ text: t.learned, callback_data: "m:i" }],
        [{ text: alertsOn ? t.alertsOn : t.alerts, callback_data: "m:ra" }],
        [{ text: t.help, callback_data: "m:h" }],
        [{ text: t.erase, callback_data: "m:del" }],
        [back(lang)],
      ],
    };
  }

  /** A paged list with one remove button per item. */
  function list(
    lang: Lang,
    kind: "a" | "s" | "v",
    title: string,
    items: readonly { label: string; data: string }[],
    wanted: number,
  ): Screen {
    const t = TEXT[lang];
    const up = back(lang, "m:m");
    const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    const page = Math.min(wanted, pages - 1);
    const buttons: Button[][] = items
      .slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
      .map((item) => [{ text: `❌ ${item.label}`, callback_data: item.data }]);
    const nav: Button[] = [];
    if (page > 0) nav.push({ text: "‹", callback_data: `m:${kind}:${page - 1}` });
    if (page < pages - 1) nav.push({ text: "›", callback_data: `m:${kind}:${page + 1}` });
    if (nav.length > 0) buttons.push(nav);
    buttons.push([{ text: t.add, callback_data: `m:${kind}add` }, up]);
    return { text: items.length === 0 ? `${title}\n\n${t.empty}` : title, buttons };
  }

  const artists = (lang: Lang, profile: UserProfile, page = 0) =>
    list(
      lang,
      "a",
      TEXT[lang].artistList,
      profile.favoriteArtists.map((name) => ({ label: name, data: `m:ax:${idOf(name)}` })),
      page,
    );

  const avoided = (lang: Lang, profile: UserProfile, page = 0) =>
    list(
      lang,
      "v",
      TEXT[lang].avoidedList,
      profile.avoidArtists.map((name) => ({ label: name, data: `m:vx:${idOf(name)}` })),
      page,
    );

  async function songs(lang: Lang, profile: UserProfile, page = 0): Promise<Screen> {
    const liked = await engine.likedSongs(profile.userId);
    const items = liked.map(({ songId, track }) => ({
      label: `${track.artist} - ${track.title}`,
      data: `m:sx:${songId}`,
    }));
    const view = list(lang, "s", TEXT[lang].songList, items, page);
    if (items.length === 0) return view;
    return { ...view, buttons: [[{ text: TEXT[lang].exportButton, callback_data: "m:x:s" }], ...view.buttons] };
  }

  const COLLECTIONS = {
    n: ["colNew", "newArtists"],
    u: ["colUnrated", "unrated"],
    g: ["colGems", "gems"],
  } as const;
  const SHOWN = 25;
  const lineOf = ({ track }: { track: { artist: string; title: string } }) => `${track.artist} - ${track.title}`;

  async function collectionsHome(lang: Lang, profile: UserProfile): Promise<Screen> {
    const t = TEXT[lang];
    const all = await engine.collections(profile.userId);
    return {
      text: t.collectionsHome,
      buttons: [
        ...(Object.entries(COLLECTIONS) as [keyof typeof COLLECTIONS, (typeof COLLECTIONS)[keyof typeof COLLECTIONS]][]).map(
          ([key, [label, field]]) => [{ text: `${t[label]} (${all[field].length})`, callback_data: `m:cv:${key}` }],
        ),
        [back(lang, "m:m")],
      ],
    };
  }

  async function collection(lang: Lang, profile: UserProfile, key: string): Promise<Screen> {
    const t = TEXT[lang];
    const found = COLLECTIONS[key as keyof typeof COLLECTIONS];
    if (found === undefined) return collectionsHome(lang, profile);
    const items = (await engine.collections(profile.userId))[found[1]];
    const shown = items.slice(0, SHOWN).map((song, i) => `${i + 1}. ${lineOf(song)}`);
    const rest = items.length - shown.length;
    const body = items.length === 0 ? t.empty : [...shown, ...(rest > 0 ? [t.more.replace("{n}", String(rest))] : [])].join("\n");
    return {
      text: `${t[found[0]]}\n\n${body}`,
      buttons: [...(items.length > 0 ? [[{ text: t.exportButton, callback_data: `m:x:${key}` }]] : []), [back(lang, "m:c")]],
    };
  }

  /** Telegram allows 4096 characters a message; a long list goes out in several, then as a .m3u file. */
  async function exportSongs(chatId: number, user: TelegramUser, key: string): Promise<void> {
    const lang = langOf(user);
    const t = TEXT[lang];
    const profile = await ensureProfile(user);
    const found = COLLECTIONS[key as keyof typeof COLLECTIONS];
    const list = found || key === "s" ? undefined : (await engine.userLists(profile.userId)).find((l) => l.id === key);
    const items =
      key === "s"
        ? await engine.likedSongs(profile.userId)
        : found
          ? (await engine.collections(profile.userId))[found[1]]
          : (list?.songs ?? []).map((track) => ({ track }));
    if (items.length === 0) return void (await send(chatId, t.empty));
    const chunks: string[] = [];
    let current = "";
    for (const line of items.map(lineOf)) {
      if (current.length + line.length + 1 > 3500) {
        chunks.push(current);
        current = "";
      }
      current += `${current === "" ? "" : "\n"}${line}`;
    }
    chunks.push(current);
    for (const chunk of chunks) await send(chatId, chunk);
    const name = key === "s" ? t.songs : found ? t[found[0]] : (list?.name ?? t.lists);
    const caption = t.exportM3u.replace("{name}", name).replace("{n}", String(items.length));
    await sendPlaylist(chatId, playlistFilename(name), playlistM3u(name, items.map(({ track }) => track)), caption);
  }

  async function listsHome(lang: Lang, profile: UserProfile): Promise<Screen> {
    const t = TEXT[lang];
    const lists = await engine.userLists(profile.userId);
    return {
      text: t.listsHome,
      buttons: [
        ...lists.map((list) => [{ text: `${list.name} (${list.songs.length})`, callback_data: `m:uo:${list.id}` }]),
        [{ text: t.newList, callback_data: "m:un" }, back(lang, "m:m")],
      ],
    };
  }

  async function userList(lang: Lang, profile: UserProfile, listId: string): Promise<Screen> {
    const t = TEXT[lang];
    const list = (await engine.userLists(profile.userId)).find((l) => l.id === listId);
    if (!list) return listsHome(lang, profile);
    const hint = list.songs.length === 0 ? t.empty : t.removeHint;
    return {
      text: `📁 ${list.name}\n\n${hint}`,
      buttons: [
        ...list.songs.map((s) => [{ text: `❌ ${s.artist} - ${s.title}`, callback_data: `m:ux:${list.id}:${s.songId}` }]),
        ...(list.songs.length > 0 ? [[{ text: t.exportButton, callback_data: `m:x:${list.id}` }]] : []),
        [{ text: t.deleteList, callback_data: `m:ud:${list.id}` }, back(lang, "m:u")],
      ],
    };
  }

  /** The choice of lists for one song. */
  async function picker(lang: Lang, profile: UserProfile, id: string): Promise<Screen> {
    const t = TEXT[lang];
    const lists = await engine.userLists(profile.userId);
    return {
      text: t.pickList,
      buttons: [
        ...lists.map((list) => [{ text: list.name, callback_data: `m:ua:${list.id}:${id}` }]),
        [{ text: t.newList, callback_data: `m:un:${id}` }],
      ],
    };
  }

  async function added(lang: Lang, profile: UserProfile, listId: string, id: string): Promise<Screen> {
    const t = TEXT[lang];
    const name = (await engine.userLists(profile.userId)).find((l) => l.id === listId)?.name;
    let outcome;
    try {
      outcome = await engine.addToList(profile.userId, listId, id);
    } catch (error) {
      if (!(error instanceof UnknownSongError)) throw error;
    }
    if (outcome === undefined) return { text: t.listGone, buttons: [] };
    if (outcome === "full") return { text: t.listFull, buttons: [] };
    return { text: `${outcome === "added" ? t.listAdded : t.listHas} 📁 ${name}`, buttons: [] };
  }

  /** Toggle buttons, two to a row. */
  function toggles(
    lang: Lang,
    title: string,
    options: readonly { label: string; on: boolean; data: string }[],
    up = "m:m",
  ): Screen {
    const buttons: Button[][] = [];
    for (const [i, option] of options.entries()) {
      const button = { text: option.on ? `✅ ${option.label}` : option.label, callback_data: option.data };
      if (i % 2 === 0) buttons.push([button]);
      else buttons.at(-1)!.push(button);
    }
    buttons.push([back(lang, up)]);
    return { text: title, buttons };
  }

  const genres = (lang: Lang, profile: UserProfile) => {
    const presets = new Set(GENRES.map(([tag]) => tag));
    // Genres pinned from "What I learned" may not be presets; show them so they can be removed.
    const custom = (profile.genres ?? []).filter((tag) => !presets.has(tag));
    return toggles(lang, TEXT[lang].genreList, [
      ...GENRES.map(([tag, english, persian]) => ({
        label: lang === "fa" ? persian : english,
        on: profile.genres?.includes(tag) ?? false,
        data: `m:gt:${tag}`,
      })),
      ...custom.map((tag) => ({ label: tag, on: true, data: `m:gx:${idOf(tag)}` })),
    ]);
  };

  const regionsOf = (profile: UserProfile) => [
    ...new Set([...(profile.country ? [profile.country] : []), ...(profile.regions ?? [])]),
  ];

  function regions(lang: Lang, profile: UserProfile): Screen {
    const names = new Intl.DisplayNames([lang], { type: "region" });
    const chosen = regionsOf(profile);
    // A country set with /country may not be in the preset list; show it so it can be removed.
    return toggles(
      lang,
      TEXT[lang].regionList,
      [...new Set([...REGIONS, ...chosen])].map((code) => ({
        label: names.of(code) ?? code,
        on: chosen.includes(code),
        data: `m:rt:${code}`,
      })),
      "m:o",
    );
  }

  /** How to steer suggestions: adventure, popularity, languages, decades, explicit and age. */
  function steer(lang: Lang, profile: UserProfile): Screen {
    const t = TEXT[lang];
    const current = profile.adventure ?? "balanced";
    const fame = profile.popularity ?? "any";
    const buttons: Button[][] = [
      ADVENTURES.map((a) => ({ text: current === a ? `✅ ${t[a]}` : t[a], callback_data: `m:ad:${a}` })),
      POPULARITIES.map((p) => ({ text: fame === p ? `✅ ${t[p]}` : t[p], callback_data: `m:pop:${p}` })),
      [{ text: t.languages, callback_data: "m:l" }, { text: t.decades, callback_data: "m:d" }],
      [{ text: profile.strictLanguage ? t.strictOn : t.strictOff, callback_data: "m:ls" }],
      [{ text: profile.hideExplicit ? t.explicitOn : t.explicitOff, callback_data: "m:ex" }],
      [{ text: profile.hideGuesses ? t.guessesOff : t.guessesOn, callback_data: "m:gs" }],
      [{ text: profile.age === undefined ? t.age : `${t.age}: ${profile.age}`, callback_data: "m:age" }],
    ];
    if (profile.age !== undefined) buttons.push([{ text: t.clearAge, callback_data: "m:agex" }]);
    buttons.push([back(lang, "m:o")]);
    return { text: t.steerHome, buttons };
  }

  const languages = (lang: Lang, profile: UserProfile) => {
    const names = new Intl.DisplayNames([lang], { type: "language" });
    return toggles(
      lang,
      TEXT[lang].languageList,
      LANGUAGES.map((code) => ({ label: names.of(code) ?? code, on: profile.languages.includes(code), data: `m:lt:${code}` })),
      "m:t",
    );
  };

  const decades = (lang: Lang, profile: UserProfile) =>
    toggles(
      lang,
      TEXT[lang].decadeList,
      DECADES.map((decade) => ({ label: `${decade}s`, on: profile.decades?.includes(decade) ?? false, data: `m:dt:${decade}` })),
      "m:t",
    );

  const signed = (weight: number) => `${weight > 0 ? "+" : ""}${weight.toFixed(1)}`;

  function learnedHome(lang: Lang): Screen {
    const t = TEXT[lang];
    return {
      text: t.learnedHome,
      buttons: [
        [{ text: t.learnedArtists, callback_data: "m:ia" }],
        [{ text: t.learnedTags, callback_data: "m:it" }],
        [{ text: t.learnedDown, callback_data: "m:id" }],
        [{ text: t.bubble, callback_data: "m:bub" }],
        [back(lang, "m:o")],
      ],
    };
  }

  async function bubble(lang: Lang, profile: UserProfile): Promise<Screen> {
    const t = TEXT[lang];
    const up = [[back(lang, "m:i")]];
    const breadth = await engine.tasteBreadth(profile.userId);
    if (breadth === undefined) return { text: t.bubbleNone, buttons: up };
    const labels = t.bubbleLabels.split("|");
    const label = labels[breadth.score < 34 ? 0 : breadth.score < 67 ? 1 : 2]!;
    const text = t.bubbleText
      .replace("{score}", String(breadth.score))
      .replace("{label}", label)
      .replace("{styles}", String(breadth.styles))
      .replace("{artists}", String(breadth.artists))
      .replace("{top}", breadth.top.name)
      .replace("{share}", String(breadth.top.share));
    const { challenge } = breadth;
    if (challenge === undefined) return { text, buttons: up };
    const attempt = { text: t.bubbleTry.replace("{style}", challenge), callback_data: `ch:${challenge}` };
    return { text, buttons: [[attempt], ...up] };
  }

  async function learnedArtists(lang: Lang, profile: UserProfile): Promise<Screen> {
    const t = TEXT[lang];
    const { artists } = await engine.inferredTaste(profile.userId);
    const buttons: Button[][] = artists.map(({ name, weight }) => [
      { text: `📌 ${name} (${signed(weight)})`, callback_data: `m:ipa:${idOf(name)}` },
      { text: "🚫", callback_data: `m:iba:${idOf(name)}` },
    ]);
    buttons.push([back(lang, "m:i")]);
    return { text: `${t.learnedArtists}\n\n${artists.length === 0 ? t.noneYet : t.artistsHint}`, buttons };
  }

  async function learnedDown(lang: Lang, profile: UserProfile): Promise<Screen> {
    const t = TEXT[lang];
    const { pushedDown } = await engine.inferredTaste(profile.userId);
    const buttons: Button[][] = pushedDown.map(({ name, weight }) => [
      { text: `↩ ${name} (${signed(weight)})`, callback_data: `m:ir:${idOf(name)}` },
    ]);
    buttons.push([back(lang, "m:i")]);
    return { text: `${t.learnedDown}\n\n${pushedDown.length === 0 ? t.noneYet : t.downHint}`, buttons };
  }

  async function learnedTags(lang: Lang, profile: UserProfile): Promise<Screen> {
    const t = TEXT[lang];
    const { tags } = await engine.inferredTaste(profile.userId);
    const muted = profile.mutedTags ?? [];
    const buttons: Button[][] = tags.map(({ name, weight }) => [
      { text: `📌 ${name} (${signed(weight)})`, callback_data: `m:itp:${idOf(name)}` },
      { text: "🔇", callback_data: `m:itm:${idOf(name)}` },
    ]);
    for (const tag of muted) buttons.push([{ text: `↩ ${tag}`, callback_data: `m:itu:${idOf(tag)}` }]);
    buttons.push([back(lang, "m:i")]);
    const text = [t.learnedTags, tags.length === 0 ? t.noneYet : t.tagsHint, ...(muted.length > 0 ? [t.mutedHint] : [])];
    return { text: text.join("\n\n"), buttons };
  }

  const toggled = (list: readonly string[], value: string) =>
    list.includes(value) ? list.filter((v) => v !== value) : [...list, value];

  /** The screen a button leads to, after applying what the button does. */
  async function screen(user: TelegramUser, data: string): Promise<Screen> {
    const lang = langOf(user);
    const profile = await ensureProfile(user);
    const [, action, value = "", extra = ""] = data.split(":");
    switch (action) {
      case "u":
        return listsHome(lang, profile);
      case "uo":
        return userList(lang, profile, value);
      case "ux":
        await engine.removeFromList(profile.userId, value, extra);
        return userList(lang, profile, value);
      case "ud":
        return {
          text: TEXT[lang].deleteListAsk,
          buttons: [[{ text: TEXT[lang].deleteListYes, callback_data: `m:udy:${value}` }], [back(lang, `m:uo:${value}`)]],
        };
      case "udy":
        await engine.deleteList(profile.userId, value);
        return listsHome(lang, profile);
      case "ua":
        return added(lang, profile, value, extra);
      case "un":
        awaiting.set(user.id, "list");
        if (value === "") pending.delete(user.id);
        else pending.set(user.id, value);
        return { text: TEXT[lang].askList, buttons: [] };
      case "a":
        return artists(lang, profile, Number(value) || 0);
      case "ax": {
        const favoriteArtists = profile.favoriteArtists.filter((name) => idOf(name) !== value);
        return artists(lang, await engine.updateProfile(profile.userId, { favoriteArtists }));
      }
      case "gx": {
        const remaining = (profile.genres ?? []).filter((tag) => idOf(tag) !== value);
        return genres(lang, await engine.updateProfile(profile.userId, { genres: remaining }));
      }
      case "i":
        return learnedHome(lang);
      case "ia":
        return learnedArtists(lang, profile);
      case "ipa":
      case "iba": {
        const found = (await engine.inferredTaste(profile.userId, 50)).artists.find((i) => idOf(i.name) === value);
        if (found !== undefined) {
          if (action === "ipa") await engine.pinArtist(profile.userId, found.name);
          else await engine.avoidArtist(profile.userId, found.name);
        }
        return learnedArtists(lang, profile);
      }
      case "id":
        return learnedDown(lang, profile);
      case "ir": {
        const found = (await engine.inferredTaste(profile.userId, 50)).pushedDown.find((i) => idOf(i.name) === value);
        if (found !== undefined) await engine.resetArtist(profile.userId, found.name);
        return learnedDown(lang, profile);
      }
      case "it":
        return learnedTags(lang, profile);
      case "itp":
      case "itm": {
        const found = (await engine.inferredTaste(profile.userId, 50)).tags.find((i) => idOf(i.name) === value);
        if (found === undefined) return learnedTags(lang, profile);
        const updated =
          action === "itp" ? await engine.pinTag(profile.userId, found.name) : await engine.muteTag(profile.userId, found.name);
        return learnedTags(lang, updated);
      }
      case "itu": {
        const tag = (profile.mutedTags ?? []).find((t) => idOf(t) === value);
        return learnedTags(lang, tag === undefined ? profile : await engine.unmuteTag(profile.userId, tag));
      }
      case "oc":
        return occasions(lang);
      case "look":
        return explore(lang);
      case "bub":
        return bubble(lang, profile);
      case "c":
        return collectionsHome(lang, profile);
      case "cv":
        return collection(lang, profile, value);
      case "t":
        return steer(lang, profile);
      case "ad": {
        if (!ADVENTURES.some((a) => a === value)) return steer(lang, profile);
        return steer(lang, await engine.updateProfile(profile.userId, { adventure: value as Adventure }));
      }
      case "ls":
        return steer(lang, await engine.updateProfile(profile.userId, { strictLanguage: !profile.strictLanguage }));
      case "pop": {
        if (!POPULARITIES.some((p) => p === value)) return steer(lang, profile);
        return steer(lang, await engine.updateProfile(profile.userId, { popularity: value as Popularity }));
      }
      case "gs":
        return steer(lang, await engine.updateProfile(profile.userId, { hideGuesses: !profile.hideGuesses }));
      case "ex":
        return steer(lang, await engine.updateProfile(profile.userId, { hideExplicit: !profile.hideExplicit }));
      case "l":
        return languages(lang, profile);
      case "lt": {
        if (!LANGUAGES.includes(value)) return languages(lang, profile);
        return languages(lang, await engine.updateProfile(profile.userId, { languages: toggled(profile.languages, value) }));
      }
      case "d":
        return decades(lang, profile);
      case "dt": {
        const decade = Number(value);
        if (!DECADES.includes(decade)) return decades(lang, profile);
        const chosen = profile.decades ?? [];
        const next = chosen.includes(decade) ? chosen.filter((d) => d !== decade) : [...chosen, decade];
        return decades(lang, await engine.updateProfile(profile.userId, { decades: next }));
      }
      case "age":
        awaiting.set(user.id, "age");
        return { text: TEXT[lang].askAge, buttons: [[back(lang, "m:t")]] };
      case "agex":
        return steer(lang, await engine.updateProfile(profile.userId, { age: undefined }));
      case "v":
        return avoided(lang, profile, Number(value) || 0);
      case "vx": {
        const name = profile.avoidArtists.find((artist) => idOf(artist) === value);
        return avoided(lang, name === undefined ? profile : await engine.unavoidArtist(profile.userId, name));
      }
      case "s":
        return songs(lang, profile, Number(value) || 0);
      case "sx":
        await engine.unlikeSong(profile.userId, value);
        return songs(lang, profile);
      case "g":
        return genres(lang, profile);
      case "gt": {
        if (!GENRES.some(([tag]) => tag === value)) return genres(lang, profile);
        return genres(lang, await engine.updateProfile(profile.userId, { genres: toggled(profile.genres ?? [], value) }));
      }
      case "r":
        return regions(lang, profile);
      case "rt": {
        if (!/^[A-Z]{2}$/.test(value)) return regions(lang, profile);
        // All countries move into `regions`, so any of them can be switched off.
        const changes = { country: undefined, regions: toggled(regionsOf(profile), value) };
        return regions(lang, await engine.updateProfile(profile.userId, changes as { regions: string[] }));
      }
      case "aadd":
      case "sadd":
      case "vadd":
      case "imp": {
        const t = TEXT[lang];
        const [kind, ask] = (
          {
            aadd: ["artist", t.askArtist],
            sadd: ["song", t.askSong],
            vadd: ["avoid", t.askAvoid],
            imp: ["import", t.askImport],
          } as const
        )[action];
        awaiting.set(user.id, kind);
        return { text: ask, buttons: [[back(lang, "m:m")]] };
      }
      case "md":
        return moods(lang);
      case "p":
        return play(lang);
      case "m":
        return music(lang);
      case "o":
        return settings(lang, await engine.releaseAlertsOn(profile.userId));
      case "ra": {
        const on = !(await engine.releaseAlertsOn(profile.userId));
        await setReleaseAlerts(profile.userId, on, lang);
        return settings(lang, on);
      }
      case "h":
        return { text: TEXTS[lang].help, buttons: [[back(lang, "m:o")]] };
      case "del":
        return {
          text: TEXT[lang].eraseAsk,
          buttons: [[{ text: TEXT[lang].eraseYes, callback_data: "m:delyes" }], [back(lang, "m:o")]],
        };
      case "delyes":
        await beforeDelete(profile.userId);
        await engine.deleteUser(profile.userId);
        return { text: TEXTS[lang].deleted, buttons: [] };
      default:
        return home(lang);
    }
  }

  return {
    forget(user: TelegramUser): void {
      awaiting.delete(user.id);
    },

    async open(chatId: number, user: TelegramUser): Promise<void> {
      const { text, buttons } = home(langOf(user));
      await send(chatId, text, buttons);
    },

    /** Asks, in a new message, which list a song goes on. */
    async pick(chatId: number, user: TelegramUser, id: string): Promise<void> {
      awaiting.delete(user.id);
      const view = await picker(langOf(user), await ensureProfile(user), id);
      await send(chatId, view.text, view.buttons);
    },

    async press(chatId: number, messageId: number, user: TelegramUser, data: string): Promise<void> {
      awaiting.delete(user.id);
      // An export is new messages, so the screen it came from stays as it is.
      if (data.startsWith("m:x:")) return exportSongs(chatId, user, data.slice(4));
      // So is the monthly picture.
      if (data === "m:wr") return wrapped(chatId, user);
      const { text, buttons } = await screen(user, data);
      await edit("editMessageText", chatId, messageId, { text, reply_markup: { inline_keyboard: buttons } });
    },

    /** Handles typed text if the menu asked for it. Artist names are left to the caller. */
    async typed(chatId: number, user: TelegramUser, text: string): Promise<boolean> {
      const asked = awaiting.get(user.id);
      if (asked === "age") {
        const lang = langOf(user);
        const digits = text.replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)));
        const age = /^\d{1,3}$/.test(digits) ? Number(digits) : 0;
        if (age < 10 || age > 100) {
          await send(chatId, TEXT[lang].badAge, [[back(lang, "m:t")]]);
          return true;
        }
        awaiting.delete(user.id);
        const updated = await engine.updateProfile((await ensureProfile(user)).userId, { age });
        const view = steer(lang, updated);
        await send(chatId, view.text, view.buttons);
        return true;
      }
      if (asked === "avoid" || asked === "import") {
        awaiting.delete(user.id);
        await (asked === "avoid" ? avoid : importUser)(chatId, user, text);
        return true;
      }
      if (asked === "list") {
        awaiting.delete(user.id);
        const lang = langOf(user);
        const profile = await ensureProfile(user);
        const list = await engine.createList(profile.userId, text);
        const id = pending.get(user.id);
        pending.delete(user.id);
        const view = !list
          ? { text: TEXT[lang].listsFull, buttons: [] }
          : id === undefined
            ? await userList(lang, profile, list.id)
            : await added(lang, profile, list.id, id);
        await send(chatId, view.text, view.buttons);
        return true;
      }
      if (asked !== "song") {
        awaiting.delete(user.id);
        return false;
      }
      const lang = langOf(user);
      const parts = /^(.+?)\s+[-–—]\s+(.+)$/.exec(text);
      if (!parts) {
        await send(chatId, TEXT[lang].badSong, [[back(lang, "m:m")]]);
        return true;
      }
      awaiting.delete(user.id);
      const profile = await ensureProfile(user);
      const track = { artist: parts[1]!.trim().slice(0, MAX_LENGTH), title: parts[2]!.trim().slice(0, MAX_LENGTH) };
      const favoriteTracks = [...profile.favoriteTracks, track].slice(-MAX_SONGS);
      const updated = await engine.updateProfile(profile.userId, { favoriteTracks });
      const { text: title, buttons } = await songs(lang, updated);
      await send(chatId, title, buttons);
      return true;
    },
  };
}
