/** The "My taste" menu: one message, edited in place, to view, add and remove what the listener likes. */
import { createHash } from "node:crypto";
import { normalizeText } from "@harmora/core";
import type { RecommendationEngine, UserProfile } from "@harmora/core";
import type { Button, TelegramUser } from "./api.ts";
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

const REGIONS = ["IR", "US", "GB", "DE", "FR", "TR", "ES", "IT", "BR", "IN", "KR", "JP"];

const en = {
  button: "🎛 My taste",
  home: "What should I build your suggestions on?",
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
  home_: "‹ Menu",
  suggest: "🎵 Suggest songs",
};

const fa: typeof en = {
  button: "🎛 سلیقه‌ی من",
  home: "پیشنهادها را بر چه اساسی بسازم؟",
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
  home_: "‹ منو",
  suggest: "🎵 آهنگ پیشنهاد بده",
};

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
  readonly langOf: (user: TelegramUser) => Lang;
}

export function createMenu({ engine, send, edit, ensureProfile, langOf }: MenuOptions) {
  // What the next typed message is meant to add. In memory only.
  const awaiting = new Map<number, "artist" | "song">();

  const back = (lang: Lang): Button => ({ text: TEXT[lang].home_, callback_data: "m:home" });

  function home(lang: Lang): Screen {
    const t = TEXT[lang];
    return {
      text: t.home,
      buttons: [
        [{ text: t.artists, callback_data: "m:a:0" }, { text: t.genres, callback_data: "m:g" }],
        [{ text: t.regions, callback_data: "m:r" }, { text: t.songs, callback_data: "m:s:0" }],
        [{ text: t.avoided, callback_data: "m:v:0" }],
        [{ text: t.suggest, callback_data: "go" }],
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
    const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    const page = Math.min(wanted, pages - 1);
    const buttons: Button[][] = items
      .slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
      .map((item) => [{ text: `❌ ${item.label}`, callback_data: item.data }]);
    const nav: Button[] = [];
    if (page > 0) nav.push({ text: "‹", callback_data: `m:${kind}:${page - 1}` });
    if (page < pages - 1) nav.push({ text: "›", callback_data: `m:${kind}:${page + 1}` });
    if (nav.length > 0) buttons.push(nav);
    buttons.push(
      kind === "v" ? [back(lang)] : [{ text: t.add, callback_data: kind === "a" ? "m:aadd" : "m:sadd" }, back(lang)],
    );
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
    return list(lang, "s", TEXT[lang].songList, items, page);
  }

  /** Toggle buttons, two to a row. */
  function toggles(lang: Lang, title: string, options: readonly { label: string; on: boolean; data: string }[]): Screen {
    const buttons: Button[][] = [];
    for (const [i, option] of options.entries()) {
      const button = { text: option.on ? `✅ ${option.label}` : option.label, callback_data: option.data };
      if (i % 2 === 0) buttons.push([button]);
      else buttons.at(-1)!.push(button);
    }
    buttons.push([back(lang)]);
    return { text: title, buttons };
  }

  const genres = (lang: Lang, profile: UserProfile) =>
    toggles(
      lang,
      TEXT[lang].genreList,
      GENRES.map(([tag, english, persian]) => ({
        label: lang === "fa" ? persian : english,
        on: profile.genres?.includes(tag) ?? false,
        data: `m:gt:${tag}`,
      })),
    );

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
    );
  }

  const toggled = (list: readonly string[], value: string) =>
    list.includes(value) ? list.filter((v) => v !== value) : [...list, value];

  /** The screen a button leads to, after applying what the button does. */
  async function screen(user: TelegramUser, data: string): Promise<Screen> {
    const lang = langOf(user);
    const profile = await ensureProfile(user);
    const [, action, value = ""] = data.split(":");
    switch (action) {
      case "a":
        return artists(lang, profile, Number(value) || 0);
      case "ax": {
        const favoriteArtists = profile.favoriteArtists.filter((name) => idOf(name) !== value);
        return artists(lang, await engine.updateProfile(profile.userId, { favoriteArtists }));
      }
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
      case "sadd": {
        const kind = action === "aadd" ? "artist" : "song";
        awaiting.set(user.id, kind);
        return { text: kind === "artist" ? TEXT[lang].askArtist : TEXT[lang].askSong, buttons: [[back(lang)]] };
      }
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

    async press(chatId: number, messageId: number, user: TelegramUser, data: string): Promise<void> {
      awaiting.delete(user.id);
      const { text, buttons } = await screen(user, data);
      await edit("editMessageText", chatId, messageId, { text, reply_markup: { inline_keyboard: buttons } });
    },

    /** Handles typed text if the menu asked for it. Artist names are left to the caller. */
    async typed(chatId: number, user: TelegramUser, text: string): Promise<boolean> {
      if (awaiting.get(user.id) !== "song") {
        awaiting.delete(user.id);
        return false;
      }
      const lang = langOf(user);
      const parts = /^(.+?)\s+[-–—]\s+(.+)$/.exec(text);
      if (!parts) {
        await send(chatId, TEXT[lang].badSong, [[back(lang)]]);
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
