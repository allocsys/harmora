import { UnknownSongError, normalizeText } from "@harmora/core";
import type { Recommendation, RecommendationEngine, UserProfile, UserStore, RatingValue } from "@harmora/core";
import type { Button, CallbackQuery, Message, TelegramApi, TelegramUser, Update } from "./api.ts";
import { TEXT, describeReason } from "./text.ts";
import type { Lang } from "./text.ts";

const PLATFORM = "telegram";
const SONGS_PER_REQUEST = 5;
const MAX_ARTISTS = 50;
const MAX_NAME_LENGTH = 100;

export interface BotOptions {
  readonly api: TelegramApi;
  readonly engine: RecommendationEngine;
  readonly store: UserStore;
  readonly log?: (message: string) => void;
}

function langOf(user: TelegramUser): Lang {
  return user.language_code?.startsWith("fa") ? "fa" : "en";
}

/** Splits "a, b، c" into names; newlines separate too. */
function parseNames(text: string): string[] {
  return text
    .split(/[,،;\n]/)
    .map((name) => name.trim().slice(0, MAX_NAME_LENGTH))
    .filter((name) => name !== "");
}

/** Adds names that are not already there; the newest are kept when full. */
function addNames(current: readonly string[], added: readonly string[]): string[] {
  const byKey = new Map([...current, ...added].map((name) => [normalizeText(name), name]));
  return [...byKey.values()].slice(-MAX_ARTISTS);
}

function songMessage(song: Recommendation, lang: Lang): string {
  const why = song.reasons.slice(0, 2).map((r) => describeReason(r, lang)).join(" · ");
  return `🎵 ${song.track.artist} — ${song.track.title}\n${TEXT[lang].because}: ${why}`;
}

function songButtons(song: Recommendation, lang: Lang): Button[][] {
  const query = encodeURIComponent(`${song.track.artist} ${song.track.title}`);
  return [
    [1, 2, 3, 4, 5].map((n) => ({ text: `${n}⭐`, callback_data: `r:${song.songId}:${n}` })),
    [{ text: TEXT[lang].listen, url: `https://www.youtube.com/results?search_query=${query}` }],
  ];
}

/** Turns Telegram updates into engine calls. Holds no music logic of its own. */
export function createBot({ api, engine, store, log = console.error }: BotOptions) {
  // Updates from one person run in order, so two messages can't create two profiles.
  const queues = new Map<number, Promise<void>>();

  const send = (chatId: number, text: string, buttons?: Button[][]) =>
    api("sendMessage", {
      chat_id: chatId,
      text,
      ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}),
    });

  async function findProfile(user: TelegramUser): Promise<UserProfile | undefined> {
    const userId = await store.findUserByAccount(PLATFORM, String(user.id));
    return userId === undefined ? undefined : store.getProfile(userId);
  }

  async function ensureProfile(user: TelegramUser): Promise<UserProfile> {
    const existing = await findProfile(user);
    if (existing) return existing;
    const persian = langOf(user) === "fa";
    const profile = await engine.createProfile(persian ? { country: "IR", languages: ["fa"] } : {});
    await store.linkAccount(profile.userId, PLATFORM, String(user.id));
    return profile;
  }

  async function suggest(chatId: number, user: TelegramUser, mood: string): Promise<void> {
    const lang = langOf(user);
    const profile = await findProfile(user);
    if (!profile || (profile.favoriteArtists.length === 0 && mood === "" && profile.country === undefined)) {
      await send(chatId, TEXT[lang].needArtists);
      return;
    }
    await send(chatId, TEXT[lang].searching);
    const { songs, failures } = await engine.recommend(profile.userId, {
      count: SONGS_PER_REQUEST,
      ...(mood !== "" ? { mood } : {}),
    });
    for (const failure of failures) {
      const { error } = failure;
      log(`${failure.providerId}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (failures.length > 0 && songs.length < SONGS_PER_REQUEST) await send(chatId, TEXT[lang].trouble);
    if (songs.length === 0) await send(chatId, TEXT[lang].nothing);
    for (const song of songs) await send(chatId, songMessage(song, lang), songButtons(song, lang));
  }

  async function onMessage(message: Message, user: TelegramUser, text: string): Promise<void> {
    const chatId = message.chat.id;
    const lang = langOf(user);
    const t = TEXT[lang];
    // "/suggest@HarmoraBot calm" -> command "suggest", argument "calm"
    const match = /^\/(\w+)(?:@\w+)?\s*([\s\S]*)$/.exec(text);
    if (!match) {
      const names = parseNames(text);
      if (names.length === 0) return;
      const profile = await ensureProfile(user);
      await engine.updateProfile(profile.userId, { favoriteArtists: addNames(profile.favoriteArtists, names) });
      await send(chatId, t.saved);
      return;
    }

    const command = match[1]?.toLowerCase();
    const argument = (match[2] ?? "").trim();
    if (command === "start") {
      await ensureProfile(user);
      await send(chatId, t.welcome);
    } else if (command === "suggest") {
      await suggest(chatId, user, argument.slice(0, MAX_NAME_LENGTH));
    } else if (command === "avoid") {
      const names = parseNames(argument);
      if (names.length === 0) return void (await send(chatId, t.avoidUsage));
      const profile = await ensureProfile(user);
      await engine.updateProfile(profile.userId, { avoidArtists: addNames(profile.avoidArtists, names) });
      await send(chatId, t.avoided);
    } else if (command === "country") {
      if (!/^[A-Za-z]{2}$/.test(argument)) return void (await send(chatId, t.countryUsage));
      const profile = await ensureProfile(user);
      await engine.updateProfile(profile.userId, { country: argument });
      await send(chatId, t.countrySaved);
    } else if (command === "delete") {
      const profile = await findProfile(user);
      if (profile) await engine.deleteUser(profile.userId);
      await send(chatId, t.deleted);
    } else {
      await send(chatId, t.help);
    }
  }

  async function onCallback(query: CallbackQuery): Promise<void> {
    const t = TEXT[langOf(query.from)];
    const answer = (text: string) => api("answerCallbackQuery", { callback_query_id: query.id, text });
    const match = /^r:([\w-]+):([1-5])$/.exec(query.data ?? "");
    const profile = await findProfile(query.from);
    if (!match?.[1] || !profile) return void (await answer(t.expired));
    try {
      await engine.recordRating(profile.userId, match[1], Number(match[2]) as RatingValue);
    } catch (error) {
      if (error instanceof UnknownSongError) return void (await answer(t.expired));
      throw error;
    }
    await answer(`${t.rated} ${match[2]}⭐`);
  }

  async function handle(update: Update): Promise<void> {
    const query = update.callback_query;
    const message = update.message;
    try {
      if (query) await onCallback(query);
      // Private chats only: a profile belongs to one person.
      else if (message?.from && message.chat.type === "private" && message.text) {
        await onMessage(message, message.from, message.text.trim());
      }
    } catch (error) {
      log(`update ${update.update_id}: ${error instanceof Error ? error.message : String(error)}`);
      const chatId = message?.chat.id ?? query?.message?.chat.id;
      const user = message?.from ?? query?.from;
      if (chatId !== undefined && user) await send(chatId, TEXT[langOf(user)].error).catch(() => {});
    }
  }

  /** Processes an update; never rejects. */
  return function dispatch(update: Update): Promise<void> {
    const key = update.callback_query?.from.id ?? update.message?.from?.id ?? 0;
    const next = (queues.get(key) ?? Promise.resolve()).then(() => handle(update));
    queues.set(key, next);
    return next.finally(() => {
      if (queues.get(key) === next) queues.delete(key);
    });
  };
}
