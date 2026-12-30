import { createHash } from "node:crypto";
import { OCCASIONS, UnknownSongError, hasPersianScript, normalizeText, parseMoodRequest, romanizePersian } from "@harmora/core";
import type { TrackRef, Occasion, ProxyLow, ProxyTrait, RecommendOptions, Recommendation, SongProblem, RecommendationEngine, UserProfile, UserStore, RatingValue } from "@harmora/core";
import type { Button, CallbackQuery, Message, TelegramApi, TelegramUser, Update, InlineQuery } from "./api.ts";
import { BATTLE_SONGS, asBattle, battleView, createBattle, playMatch } from "./battle.ts";
import type { Battle } from "./battle.ts";
import { asQuiz, createQuiz, guess, nextRound, quizView, scoreOf } from "./quiz.ts";
import type { Quiz } from "./quiz.ts";
import { createFriends } from "./friends.ts";
import { createMenu, menuButton } from "./menu.ts";
import { ALERT_LANG_SESSION } from "./alerts.ts";
import { loadCovers, renderWrapped } from "./wrapped.ts";
import { listenBrainzArtists, seedFromAudio, seedFromLink } from "./seed.ts";
import type { SeedTrack } from "./seed.ts";
import { inlineResult } from "./inline.ts";
import { TEXT, askAbout, describeReason } from "./text.ts";
import type { Lang } from "./text.ts";
import { googleTranslateUrl, pieces } from "./translate.ts";

const PLATFORM = "telegram";
const SONGS_PER_REQUEST = 8;
const CALIBRATION_SONGS = 5;
/** A blind set is short; more are asked for because only songs with a preview can be judged unseen. */
const BLIND_SONGS = 5;
const BLIND_CANDIDATES = 12;
/** Songs fetched for one guessing game. */
const QUIZ_SONGS = 12;
const QUIZ_SESSION = "song-quiz";
/** Names from one message that are checked against the catalogues. */
const MAX_CHECKED_NAMES = 5;
const MAX_DECKS = 500;
/** Searches one person may start per window: each costs many data-source requests. */
const MAX_SEARCHES = 10;
const SEARCH_WINDOW_MS = 60_000;
/** Lookups one person may cost per window, in requests to the music sources: a typed name is two, a link two, an import three. */
const MAX_LOOKUPS = 20;
const LOOKUP_WINDOW_MS = 60_000;
/** Searches running at once for everyone: each is dozens of requests to sources that allow few. */
const MAX_CONCURRENT_SEARCHES = 4;
/** People an allowance remembers before it sweeps out those who stopped asking. */
const MAX_TRACKED_PEOPLE = 2_000;
/** Previews one person may ask for per window: each is a data-source request and a message in the chat. */
const MAX_PREVIEWS = 10;
const PREVIEW_WINDOW_MS = 60_000;
/** A fresh link is reused this long, well inside its lifetime of minutes. */
const PREVIEW_REUSE_MS = 60_000;
const MAX_ARTISTS = 50;
/** The same cap the menu uses for liked songs. */
const MAX_SONGS = 100;
const MAX_NAME_LENGTH = 100;
/** A pasted line for /translate: a few verses, not a whole song. */
const MAX_LINE_LENGTH = 500;
const INLINE_RESULTS = 10;
/** Inline searches per person and minute. */
const MAX_INLINE_SEARCHES = 20;
/** Shown for songs without a cover, so every card is a photo and keeps its size. */
const PLACEHOLDER_COVER = "https://raw.githubusercontent.com/allocsys/harmora/main/adapters/telegram/assets/cover.png";

export interface BotOptions {
  readonly api: TelegramApi;
  readonly engine: RecommendationEngine;
  readonly store: UserStore;
  readonly log?: (message: string) => void;
  /** Injectable for tests; used to read pasted song links and imports. */
  readonly fetch?: typeof fetch;
  /**
   * Plays each song's preview under its card by itself, and takes it away when the card moves
   * on. Off by default: it asks the data source for a link for every card that is looked at.
   */
  readonly autoPreview?: boolean;
  /** How long a card must stay on a song before its preview is fetched. Default 1000 ms. */
  readonly autoPreviewDelayMs?: number;
  /** How long typing must pause before an inline search runs. Default 400 ms. */
  readonly inlineDelayMs?: number;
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

/** The question on a card: the songs still unanswered and what they share. */
interface Asking {
  lows: readonly ProxyLow[];
  /** How many songs the question started with, for "2 of 3". */
  readonly total: number;
  trait?: ProxyTrait | undefined;
}

/** A blind set restored from session storage, if it still looks like one and belongs to this card. */
function asBlindDeck(value: unknown, chatId: number, messageId: number): Deck | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const saved = value as Record<string, any>;
  const { songs, ratings, guilty, index, lang } = saved;
  if (saved.chatId !== chatId || saved.messageId !== messageId) return undefined;
  if ((lang !== "en" && lang !== "fa") || !Array.isArray(songs) || !Array.isArray(ratings) || !Array.isArray(guilty)) {
    return undefined;
  }
  const valid = songs.every(
    (song) =>
      typeof song?.songId === "string" &&
      typeof song.track?.title === "string" &&
      typeof song.track.artist === "string" &&
      Array.isArray(song.reasons),
  );
  if (!valid || !Number.isInteger(index) || index < 0 || index >= songs.length) return undefined;
  return { songs, ratings: new Map(ratings), guilty: new Set(guilty), index, lang, blind: true };
}

/** The text and buttons the question adds to a card. */
function question({ lows, total, trait }: Asking, lang: Lang): { text: string; buttons: Button[][] } {
  const t = TEXT[lang];
  const short = (text: string) => (text.length > 40 ? `${text.slice(0, 39)}…` : text);
  const name = ({ track, value }: ProxyLow) => `${short(track.title)} — ${short(track.artist)} (${value}⭐)`;
  const other = { text: t.other, callback_data: "c:other" };
  if (trait) {
    const list = lows.map((low, i) => `${i + 1}. ${name(low)}`).join("\n");
    return {
      text: `${t.lowSongs}\n${list}\n\n${askAbout(trait, lang)}`,
      buttons: [
        ...(["yes", "no"] as const).map((id): Button[] => [
          { text: t[id], callback_data: `c:${id}`, style: id === "yes" ? "success" : "danger" },
        ]),
        [other, { text: t.skip, callback_data: "c:skip" }],
      ],
    };
  }
  // One song at a time: an answer or a skip brings up the next.
  const low = lows[0]!;
  // Blue: what to steer away from. Green: only this song, no change of taste.
  const answers = low.problems.map((p) => ({
    text: t[p],
    callback_data: `w:${low.songId}:${p}`,
    style: p === "song" ? ("success" as const) : ("primary" as const),
  }));
  return {
    text: `${t.lowSong} (${total - lows.length + 1}/${total})\n${name(low)}\n\n${t.whatWrong}`,
    buttons: [
      answers.slice(0, 2),
      answers.slice(2),
      [other, { text: t.skip, callback_data: `x:${low.songId}` }],
    ].filter((row) => row.length > 0),
  };
}

/** What a search is for: a batch of suggestions, a taste check, a "this or that" battle, or a blind set. */
type SearchKind = "batch" | "calibrate" | "battle" | "blind" | "rediscover" | "quiz" | "blend";

/** One batch of suggestions, browsed inside a single message. */
interface Deck {
  readonly songs: readonly Recommendation[];
  readonly ratings: Map<string, number>;
  readonly lang: Lang;
  index: number;
  /** A taste check: thumbs instead of stars, one song after another. */
  readonly calibrating?: boolean;
  /** Each song stays anonymous until it is rated. */
  readonly blind?: boolean;
  /** The country being explored, when the songs come from its chart. */
  readonly chart?: string | undefined;
  /** Only songs still under the radar. */
  readonly emerging?: boolean;
  /** Each card is an album: its best song and a few more from it. */
  readonly albums?: boolean;
  /** The calendar occasion the deck is for. */
  readonly occasion?: Occasion | undefined;
  /** The friend this blend was made with. */
  readonly blend?: string | undefined;
  /** The friend who sent these songs as a present. */
  readonly gift?: string | undefined;
  /** The friend whose own taste this present is made from. */
  readonly giftFrom?: string | undefined;
  /** Songs the listener already liked, brought back. */
  readonly rediscover?: boolean;
  /** The stars the bot expects each song to get, made before any of them is rated. */
  guesses?: Map<string, number>;
  /** Songs whose guess was already scored. */
  scored?: Set<string>;
  /** The running tally of how close the guesses were, once one was scored. */
  tally?: string;
  /** Songs marked as a guilty pleasure on this deck. */
  guilty?: Set<string>;
  /** Songs marked as already known on this deck. */
  known?: Set<string>;
  /** Whether the card is also asking what is wrong with the new artists. */
  asking?: Asking | undefined;
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The cover, caption and buttons of the song the deck is on. */
function card(deck: Deck) {
  const { songs, index, lang, ratings } = deck;
  const song = songs[index]!;
  const t = TEXT[lang];
  const { track } = song;
  const reason = song.reasons[0];
  const rated = ratings.get(song.songId);
  const hidden = deck.blind === true && rated === undefined;
  const query = encodeURIComponent(`${track.artist} ${track.title}`);
  const nav: Button[] = [];
  const turn = deck.blind ? "bp" : "p";
  if (index > 0) nav.push({ text: t.back, callback_data: `${turn}:${index - 1}` });
  nav.push(
    index < songs.length - 1
      ? { text: t.next, callback_data: `${turn}:${index + 1}` }
      : { text: t.more, callback_data: deck.blind ? "blind" : deck.rediscover ? "redisc" : deck.chart ? `rg:${deck.chart}` : deck.emerging ? "em" : deck.albums ? "alb" : deck.occasion ? `oc:${deck.occasion}` : deck.blend ? `bl:${deck.blend}` : deck.gift ? `gf:${deck.gift}` : deck.giftFrom ? `gv:${deck.giftFrom}` : "go" },
  );
  const starStyle = (n: number) => (n <= 2 ? { style: "danger" as const } : n >= 4 ? { style: "success" as const } : {});
  const stars: Button[] = [1, 2, 3, 4, 5].map((n) => ({
    text: rated === n ? `✅ ${n}` : `${n}⭐`,
    callback_data: `${deck.blind ? "q" : "r"}:${song.songId}:${n}`,
    ...starStyle(n),
  }));
  const thumbs: Button[] = (["down", "skip", "up"] as const).map((id) => ({
    text: { down: "👎", skip: "⏭", up: "👍" }[id],
    callback_data: `k:${song.songId}:${id}`,
    ...(id === "down" ? { style: "danger" as const } : id === "up" ? { style: "success" as const } : {}),
  }));
  const asked = deck.asking ? question(deck.asking, lang) : undefined;
  const guess = deck.calibrating ? undefined : deck.guesses?.get(song.songId);
  // Before or after rating; a blind song waits until it is revealed.
  const guiltyRow: Button[][] =
    !hidden && !deck.calibrating
      ? [[
          { text: deck.guilty?.has(song.songId) ? t.guiltyOff : t.guiltyOn, callback_data: `g:${song.songId}` },
          { text: t.addToList, callback_data: `lp:${song.songId}` },
        ]]
      : [];
  // The words come in the chat, so a blind song (named by them) and a taste check wait.
  const lyricsRow: Button[][] =
    !hidden && !deck.calibrating ? [[{ text: t.lyricsHere, callback_data: `ly:${song.songId}` }]] : [];
  // Only new suggestions can be "known already" or worth following.
  const followRow: Button[][] =
    !deck.blind && !deck.calibrating && !deck.rediscover
      ? [
          [
            { text: t.deepDive, callback_data: `ad:${song.songId}` },
            { text: t.versions, callback_data: `tv:${song.songId}` },
          ],
          [
            { text: deck.known?.has(song.songId) ? t.knownOn : t.knowIt, callback_data: `al:${song.songId}` },
            { text: t.moreLike, callback_data: `ml:${song.songId}` },
          ],
        ]
      : [];
  return {
    // Cover, names and reason would all give the artist away.
    photo: hidden || asked ? PLACEHOLDER_COVER : (track.artworkUrl ?? PLACEHOLDER_COVER),
    // An open question is about earlier songs, so the song on the deck stays out of the card.
    caption: asked
      ? escapeHtml(asked.text)
      : (hidden
        ? `<b>${t.mystery}</b>\n${t.blindHint}\n\n`
        : deck.albums && track.album
          ? `<b>${escapeHtml(track.album)}</b>\n${escapeHtml(track.artist)}\n\n` +
            [song, ...(song.albumMates ?? [])].map((s) => `• ${escapeHtml(s.track.title)}`).join("\n") +
            "\n\n" +
            (reason ? `<i>${escapeHtml(describeReason(reason, lang))}</i>\n` : "")
          : `<b>${escapeHtml(track.title)}</b>\n${escapeHtml(track.artist)}\n` +
          // A single is named after its song, which would only repeat the title.
          (track.album && normalizeText(track.album) !== normalizeText(track.title)
            ? `💿 ${escapeHtml(track.album)}\n\n`
            : "\n") +
          (reason ? `<i>${escapeHtml(describeReason(reason, lang))}</i>\n` : "")) +
      `${index + 1} / ${songs.length}` +
      (deck.calibrating ? `\n${t.calibrateHint}` : "") +
      (deck.rediscover ? `\n${t.rediscoverHint}` : "") +
      (guess !== undefined && !hidden
        ? rated === undefined
          ? `\n${t.guess} ${guess}⭐`
          : `\n${t.guess} ${guess}⭐ · ${t.guessOn} ${rated}⭐ (${guess === rated ? t.guessExact : `${t.guessOff} ${Math.abs(guess - rated)}`})` +
            (deck.tally ? `\n${deck.tally}` : "")
        : ""),
    parse_mode: "HTML",
    reply_markup: {
      // While a question is open, only its answers show: the song's own rating, navigation and
      // preview would be mistaken for answers about the song being asked about.
      inline_keyboard: asked
        ? asked.buttons
        : [
            [
              // The preview link expires within minutes, so the tap fetches a fresh one.
              track.previewUrl
                ? { text: t.preview, callback_data: `${hidden ? "bv" : "v"}:${song.songId}`, style: "primary" as const }
                : { text: t.listen, url: `https://www.youtube.com/results?search_query=${query}` },
              // A blind song would be named by it.
              ...(hidden ? [] : [{ text: t.lyrics, url: `https://www.google.com/search?q=${query}%20lyrics` }]),
            ],
            ...(deck.calibrating ? [thumbs] : [stars, nav, ...guiltyRow, ...lyricsRow, ...followRow]),
          ],
    },
  };
}

/** `max` units of work per `windowMs` for each person; false, and nothing counted, when a request would go over. */
export function createAllowance(
  max: number,
  windowMs: number,
): ((id: number, cost?: number) => boolean) & { readonly tracked: () => number } {
  const asks = new Map<number, { at: number; cost: number }[]>();
  const allow = (id: number, cost = 1): boolean => {
    const now = Date.now();
    if (asks.size > MAX_TRACKED_PEOPLE) {
      for (const [other, list] of asks) if (now - list[list.length - 1]!.at >= windowMs) asks.delete(other);
    }
    const recent = (asks.get(id) ?? []).filter((ask) => now - ask.at < windowMs);
    if (recent.reduce((sum, ask) => sum + ask.cost, 0) + cost > max) {
      if (recent.length === 0) asks.delete(id);
      else asks.set(id, recent);
      return false;
    }
    asks.set(id, [...recent, { at: now, cost }]);
    return true;
  };
  return Object.assign(allow, { tracked: () => asks.size });
}

/** Turns Telegram updates into engine calls. Holds no music logic of its own. */
export function createBot({
  api,
  engine,
  store,
  log = console.error,
  fetch: doFetch = globalThis.fetch,
  autoPreview = false,
  autoPreviewDelayMs = 1000,
  inlineDelayMs = 400,
}: BotOptions) {
  // Updates from one person run in order, so two messages can't create two profiles.
  const queues = new Map<number, Promise<void>>();

  // In memory only: after a restart, "next" simply fetches a fresh batch.
  const decks = new Map<string, Deck>();

  const searching = new Set<number>();
  /** People whose next typed message answers "what is wrong?". In memory only. */
  const awaitingNote = new Set<number>();
  const allowSearch = createAllowance(MAX_SEARCHES, SEARCH_WINDOW_MS);
  const allowLookup = createAllowance(MAX_LOOKUPS, LOOKUP_WINDOW_MS);
  const allowPreview = createAllowance(MAX_PREVIEWS, PREVIEW_WINDOW_MS);
  /** People with a preview lookup under way. */
  const previewing = new Set<number>();
  /** Fresh preview links by person and song, so repeated taps cost nothing. */
  const freshPreviews = new Map<string, { at: number; url: string; title: string; artist: string }>();
  /** The preview audio sent under each card by itself, by card. */
  const playing = new Map<string, { audioId: number; songId: string; hidden: boolean }>();
  /** Previews waiting out the delay, by card. */
  const waiting = new Map<string, { timer: ReturnType<typeof setTimeout>; songId: string; hidden: boolean }>();
  /** Running battles by message. In memory only. */
  const battles = new Map<string, Battle>();
  /** Artist names waiting for "did you mean?", by person and name. In memory only. */
  const spellings = new Map<string, { typed: string; suggestions: readonly string[] }>();

  async function edit(method: string, chatId: number, messageId: number, content: Record<string, unknown>): Promise<void> {
    try {
      await api(method, { chat_id: chatId, message_id: messageId, ...content });
    } catch (error) {
      // Tapping the same button twice changes nothing, which Telegram reports as an error.
      if (!(error instanceof Error && error.message.includes("not modified"))) throw error;
    }
  }

  /** Runs a call with the card's cover; if Telegram can't load it, again with the placeholder. */
  async function withCover<T>(cover: string, call: (cover: string) => Promise<T>): Promise<T> {
    try {
      return await call(cover);
    } catch (error) {
      const unloadable =
        error instanceof Error && /HTTP URL|web page content|WEBPAGE_|IMAGE_PROCESS|PHOTO_/i.test(error.message);
      if (!unloadable || cover === PLACEHOLDER_COVER) throw error;
      return call(PLACEHOLDER_COVER);
    }
  }

  /** Keeps a blind set across restarts, so its card can still be rated and revealed. */
  async function saveBlind(chatId: number, messageId: number, deck: Deck): Promise<void> {
    if (!deck.blind) return;
    try {
      const userId = await store.findUserByAccount(PLATFORM, String(chatId));
      if (userId === undefined) return;
      const { songs, index, lang } = deck;
      const ratings = [...deck.ratings];
      const guilty = [...(deck.guilty ?? [])];
      await store.saveSession(userId, "blind", { chatId, messageId, songs, index, lang, ratings, guilty });
    } catch (error) {
      log(`blind session: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** The blind set a tapped card belonged to before a restart. */
  async function restoreBlind(chatId: number, messageId: number): Promise<Deck | undefined> {
    const userId = await store.findUserByAccount(PLATFORM, String(chatId));
    if (userId === undefined) return undefined;
    const deck = asBlindDeck(await store.getSession(userId, "blind"), chatId, messageId);
    if (deck) {
      if (decks.size >= MAX_DECKS) decks.delete(decks.keys().next().value!);
      decks.set(`${chatId}:${messageId}`, deck);
    }
    return deck;
  }

  /** Swaps the photo in place, so the card never collapses between songs. */
  async function showCard(chatId: number, messageId: number, deck: Deck): Promise<void> {
    await saveBlind(chatId, messageId, deck);
    const { photo, caption, parse_mode, reply_markup } = card(deck);
    await withCover(photo, (media) =>
      edit("editMessageMedia", chatId, messageId, {
        media: { type: "photo", media, caption, parse_mode },
        reply_markup,
      }),
    );
    syncAudio(chatId, messageId, deck);
  }

  /** Takes the preview under a card away, and cancels one that was still waiting. */
  async function dropAudio(key: string, chatId: number): Promise<void> {
    const pending = waiting.get(key);
    if (pending) clearTimeout(pending.timer);
    waiting.delete(key);
    const audio = playing.get(key);
    playing.delete(key);
    if (audio) await removeAudio(chatId, audio.audioId);
  }

  /** Deletes an audio message; if Telegram refuses (flood limits while paging fast), tries once more. */
  async function removeAudio(chatId: number, messageId: number): Promise<void> {
    try {
      await api("deleteMessage", { chat_id: chatId, message_id: messageId });
    } catch (error) {
      log(`delete preview: ${error instanceof Error ? error.message : String(error)}`);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await api("deleteMessage", { chat_id: chatId, message_id: messageId }).catch(() => {});
    }
  }

  /** A new card or battle took over the chat: previews under the other cards go. */
  function dropOthers(chatId: number, except: string): void {
    for (const key of new Set([...playing.keys(), ...waiting.keys()])) {
      if (key !== except && key.startsWith(`${chatId}:`)) void dropAudio(key, chatId).catch(() => {});
    }
  }

  /**
   * Keeps the preview under a card in step with the song on show: gone as soon as the song changes
   * or is rated, and sent again once the card has stayed on the new song for a moment. Never
   * throws or holds the card up.
   */
  function syncAudio(chatId: number, messageId: number, deck: Deck): void {
    if (!autoPreview) return;
    const key = `${chatId}:${messageId}`;
    const song = deck.songs[deck.index];
    if (!song) return;
    const rated = deck.ratings.has(song.songId);
    const hidden = deck.blind === true && !rated;
    // While a complaint is open the card is about earlier songs, so the next song stays silent.
    const wanted = song.track.previewUrl !== undefined && !rated && deck.asking === undefined;
    const same = (x?: { songId: string; hidden: boolean }) => x?.songId === song.songId && x.hidden === hidden;
    if (wanted && (same(playing.get(key)) || same(waiting.get(key)))) return;
    void dropAudio(key, chatId)
      .then(() => {
        if (!wanted) return;
        const timer = setTimeout(() => {
          waiting.delete(key);
          void playAudio(chatId, key, deck, song.songId, hidden).catch((error: unknown) =>
            log(`auto preview: ${error instanceof Error ? error.message : String(error)}`),
          );
        }, autoPreviewDelayMs);
        timer.unref?.();
        waiting.set(key, { timer, songId: song.songId, hidden });
      })
      .catch(() => {});
  }

  /** Whether the card is still on this unrated song. */
  const stillOn = (key: string, deck: Deck, songId: string) =>
    decks.get(key) === deck && deck.songs[deck.index]?.songId === songId && !deck.ratings.has(songId);

  async function playAudio(chatId: number, key: string, deck: Deck, songId: string, hidden: boolean): Promise<void> {
    const current = playing.get(key);
    if (!stillOn(key, deck, songId) || (current?.songId === songId && current.hidden === hidden)) return;
    const userId = await store.findUserByAccount(PLATFORM, String(chatId));
    // Same allowance as the Preview button; past it the card just stays silent.
    if (userId === undefined || previewing.has(chatId) || !allowPreview(chatId)) return;
    previewing.add(chatId);
    try {
      const found = await lookupPreview(userId, songId);
      if (found === undefined || !stillOn(key, deck, songId)) return;
      const t = TEXT[deck.lang];
      const title = hidden ? t.mystery : found.title;
      const performer = hidden ? "???" : found.artist;
      let sent: { message_id?: number } | undefined;
      try {
        sent = (await api("sendAudio", { chat_id: chatId, audio: found.url, title, performer })) as { message_id?: number };
      } catch (error) {
        log(`preview: ${error instanceof Error ? error.message : String(error)}`);
        sent = (await send(chatId, `${hidden ? title : `${title} — ${performer}`}\n${found.url}`)) as { message_id?: number };
      }
      if (sent?.message_id === undefined) return;
      // The card may have moved on while the audio was being sent.
      if (!stillOn(key, deck, songId)) {
        await removeAudio(chatId, sent.message_id);
        return;
      }
      // Two overlapping lookups must not leave two audios under one card.
      const old = playing.get(key);
      if (old) await removeAudio(chatId, old.audioId);
      playing.set(key, { audioId: sent.message_id, songId, hidden });
    } finally {
      previewing.delete(chatId);
    }
  }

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

  /** Turns new-release alerts on or off, keeping the language the messages will be sent in. */
  async function setReleaseAlerts(userId: string, on: boolean, lang: Lang): Promise<void> {
    await engine.setReleaseAlerts(userId, on);
    if (on) await store.saveSession(userId, ALERT_LANG_SESSION, lang);
    else await store.deleteSession(userId, ALERT_LANG_SESSION);
  }

  /** With `cardId`, the new batch takes over that card instead of arriving as a new message. */
  const friends = createFriends({ api, engine, store, send, langOf, log });
  const menu = createMenu({ engine, send, edit, ensureProfile, langOf, avoid, importUser, beforeDelete: friends.forget, wrapped: sendWrapped, sendPlaylist, setReleaseAlerts });

  /**
   * `release` lets this person's next updates run while the search goes on, so
   * ratings and paging don't wait for it. Only one search runs at a time.
   */
  async function suggest(chatId: number, user: TelegramUser, release: () => void, mood: string, cardId?: number, kind: SearchKind = "batch", only: Pick<RecommendOptions, "moodOnly" | "like" | "chart" | "emerging" | "albums" | "artist" | "occasion"> & { readonly blend?: string; readonly gift?: string; readonly giftFrom?: string } = {}): Promise<void> {
    const t = TEXT[langOf(user)];
    if (searching.has(user.id)) return void (await send(chatId, t.busy));
    // Everyone shares the sources' quotas: past a few searches at once, wait for one to end.
    if (searching.size >= MAX_CONCURRENT_SEARCHES) return void (await send(chatId, t.crowded));
    if (!allowSearch(user.id)) return void (await send(chatId, t.busy));
    searching.add(user.id);
    try {
      await search(chatId, user, release, mood, cardId, kind, only);
    } finally {
      searching.delete(user.id);
    }
  }

  async function search(chatId: number, user: TelegramUser, release: () => void, mood: string, cardId: number | undefined, kind: SearchKind, only: Pick<RecommendOptions, "moodOnly" | "like" | "chart" | "emerging" | "albums" | "artist" | "occasion"> & { readonly blend?: string; readonly gift?: string; readonly giftFrom?: string }): Promise<void> {
    const lang = langOf(user);
    const calibrating = kind === "calibrate";
    // Taste checks, games and blind sets are how a brand-new listener can start, profile or not.
    let exploring = kind === "calibrate" || kind === "battle" || kind === "quiz";
    // Looking around a country needs nothing about the listener either.
    const touring = only.chart !== undefined || only.artist !== undefined || only.occasion !== undefined || only.blend !== undefined || only.gift !== undefined || only.giftFrom !== undefined;
    const profile = exploring || touring || kind === "blind" ? await ensureProfile(user) : await findProfile(user);
    const nothingToGoOn =
      profile &&
      !exploring &&
      kind !== "rediscover" &&
      mood === "" &&
      profile.country === undefined &&
      [profile.favoriteArtists, profile.favoriteTracks, profile.genres ?? [], profile.regions ?? []].every(
        (list) => list.length === 0,
      );
    // With nothing to go on, a blind set spreads across styles like a taste check.
    if (nothingToGoOn && kind === "blind") exploring = true;
    if (!profile || (nothingToGoOn && !exploring && !touring)) {
      await send(chatId, TEXT[lang].needArtists, [[menuButton(lang)]]);
      return;
    }
    const previous = cardId === undefined ? undefined : decks.get(`${chatId}:${cardId}`);
    const retry = {
      inline_keyboard: [
        [
          kind === "quiz"
            ? { text: TEXT[lang].quizButton, callback_data: "guess" }
            : kind === "battle"
            ? { text: TEXT[lang].battleButton, callback_data: "battle" }
            : kind === "calibrate"
              ? { text: TEXT[lang].calibrateButton, callback_data: "cal" }
              : kind === "blind"
              ? { text: TEXT[lang].blindButton, callback_data: "blind" }
              : kind === "rediscover"
                ? { text: TEXT[lang].rediscoverButton, callback_data: "redisc" }
                : { text: TEXT[lang].more, callback_data: only.chart ? `rg:${only.chart}` : only.emerging ? "em" : only.albums ? "alb" : only.occasion ? `oc:${only.occasion}` : only.blend ? `bl:${only.blend}` : only.gift ? `gf:${only.gift}` : only.giftFrom ? `gv:${only.giftFrom}` : "go" },
        ],
      ],
    };
    let messageId = cardId;
    // Editing without a keyboard removes it, so the button can't be tapped twice while we search.
    if (messageId !== undefined) {
      await edit("editMessageCaption", chatId, messageId, { caption: TEXT[lang].searching });
    } else {
      messageId = ((await send(chatId, TEXT[lang].searching)) as { message_id: number }).message_id;
    }
    release();
    let result;
    try {
      result =
        kind === "rediscover"
          ? { songs: await engine.rediscover(profile.userId, SONGS_PER_REQUEST), failures: [] }
          : only.gift !== undefined
            ? await engine.gift(profile.userId, SONGS_PER_REQUEST)
          : only.giftFrom !== undefined
            ? await engine.gift(profile.userId, SONGS_PER_REQUEST, only.giftFrom)
          : only.blend !== undefined
            ? await engine.blend(profile.userId, only.blend, SONGS_PER_REQUEST)
            : await engine.recommend(profile.userId, {
              count:
                kind === "blind"
                  ? BLIND_CANDIDATES
                  : calibrating
                    ? CALIBRATION_SONGS
                    : kind === "quiz"
                      ? QUIZ_SONGS
                      : kind === "battle"
                      ? BATTLE_SONGS
                      : SONGS_PER_REQUEST,
              ...(exploring ? { calibration: true } : {}),
              ...(kind === "batch" ? { arc: true } : {}),
              ...(mood !== "" ? { mood } : {}),
              ...only,
            });
    } catch (error) {
      // Put the card back so its buttons work again.
      if (cardId !== undefined) {
        await (previous
          ? showCard(chatId, cardId, previous)
          : edit("editMessageCaption", chatId, cardId, { caption: TEXT[lang].error, reply_markup: retry })
        ).catch(() => {});
      }
      throw error;
    }
    const { failures } = result;
    // A blind song can only be judged by ear, and a YouTube search link would name it.
    const songs =
      kind === "blind" ? result.songs.filter((song) => song.track.previewUrl).slice(0, BLIND_SONGS) : result.songs;
    // They may have erased their data while we searched.
    if (!(await findProfile(user))) return;
    for (const failure of failures) {
      const { error } = failure;
      log(`${failure.providerId}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const battle = kind === "battle" ? createBattle(songs, lang) : undefined;
    const score = kind === "quiz" ? scoreOf(await store.getSession(profile.userId, QUIZ_SESSION)) : undefined;
    const quiz = score && createQuiz(songs, { lang, chatId, messageId, ...score });
    if (songs.length === 0 || (kind === "battle" && !battle) || (kind === "quiz" && !quiz)) {
      const text =
        kind === "rediscover" ? TEXT[lang].rediscoverNone : failures.length > 0 ? TEXT[lang].trouble : TEXT[lang].nothing;
      return void (await (cardId === undefined
        ? edit("editMessageText", chatId, messageId, { text, reply_markup: retry })
        : edit("editMessageCaption", chatId, messageId, { caption: text, reply_markup: retry })));
    }
    // The searching text becomes the question; the clip arrives under it.
    if (quiz) return askQuiz(profile.userId, quiz);
    if (battle) {
      // A battle is a photo card like the rest; the searching text goes away.
      const view = battleView(battle);
      let sent: { message_id: number };
      try {
        sent = (await withCover(view.photo ?? PLACEHOLDER_COVER, (cover) =>
          api("sendPhoto", {
            chat_id: chatId,
            photo: cover,
            caption: view.text,
            reply_markup: { inline_keyboard: view.buttons },
          }),
        )) as { message_id: number };
      } catch (error) {
        // Don't leave "searching" hanging: put the retry button there instead.
        log(`battle card: ${error instanceof Error ? error.message : String(error)}`);
        const text = TEXT[lang].error;
        await (cardId === undefined
          ? edit("editMessageText", chatId, messageId, { text, reply_markup: retry })
          : edit("editMessageCaption", chatId, messageId, { caption: text, reply_markup: retry })
        ).catch(() => {});
        return;
      }
      // One live battle per chat: tapping an older card just says it is over.
      for (const key of [...battles.keys()]) if (key.startsWith(`${chatId}:`)) battles.delete(key);
      if (battles.size >= MAX_DECKS) battles.delete(battles.keys().next().value!);
      battles.set(`${chatId}:${sent.message_id}`, battle);
      dropOthers(chatId, `${chatId}:${sent.message_id}`);
      await store
        .saveSession(profile.userId, "battle", { chatId, messageId: sent.message_id, battle })
        .catch((error: unknown) => log(`battle session: ${error instanceof Error ? error.message : String(error)}`));
      await api("deleteMessage", { chat_id: chatId, message_id: messageId }).catch(() => {});
      return;
    }
    const deck: Deck = { songs, ratings: new Map(), lang, index: 0, ...(calibrating ? { calibrating } : {}), ...(kind === "blind" ? { blind: true } : {}), ...(kind === "rediscover" ? { rediscover: true } : {}), ...(only.emerging ? { emerging: true } : {}), ...(only.albums ? { albums: true } : {}), chart: only.chart, occasion: only.occasion, blend: only.blend, gift: only.gift, giftFrom: only.giftFrom };
    // Guessed now, before any rating of this batch changes the taste. Blind sets keep the guess hidden.
    if (kind === "batch" && !calibrating && !profile.hideGuesses) {
      const guesses = await engine
        .guessRatings(profile.userId, songs.map((s) => s.songId))
        .catch((error: unknown) => (log(`guesses: ${error instanceof Error ? error.message : String(error)}`), undefined));
      if (guesses && guesses.size > 0) deck.guesses = guesses;
    }
    if (cardId !== undefined) {
      decks.set(`${chatId}:${cardId}`, deck);
      return showCard(chatId, cardId, deck);
    }
    // A text message can't become a photo, so the card is a new message.
    const { photo, ...content } = card(deck);
    const sent = (await withCover(photo, (cover) => api("sendPhoto", { chat_id: chatId, photo: cover, ...content }))) as {
      message_id: number;
    };
    if (decks.size >= MAX_DECKS) decks.delete(decks.keys().next().value!);
    decks.set(`${chatId}:${sent.message_id}`, deck);
    await saveBlind(chatId, sent.message_id, deck);
    await api("deleteMessage", { chat_id: chatId, message_id: messageId }).catch(() => {});
    dropOthers(chatId, `${chatId}:${sent.message_id}`);
    syncAudio(chatId, sent.message_id, deck);
  }

  /** Sends the round's clip with nothing that names it. Returns a note for the card if it couldn't. */
  async function playClip(userId: string, quiz: Quiz): Promise<string | undefined> {
    const t = TEXT[quiz.lang];
    const { chatId } = quiz;
    // The same allowance as the Preview button.
    if (previewing.has(chatId) || !allowPreview(chatId)) return t.slowDown;
    previewing.add(chatId);
    try {
      const found = await lookupPreview(userId, quiz.songs[quiz.answer]!.songId);
      if (found === undefined) return t.noPreview;
      let sent: { message_id?: number } | undefined;
      try {
        sent = (await api("sendAudio", { chat_id: chatId, audio: found.url, title: t.mystery, performer: "???" })) as { message_id?: number };
      } catch (error) {
        log(`preview: ${error instanceof Error ? error.message : String(error)}`);
        sent = (await send(chatId, `${t.mystery}\n${found.url}`)) as { message_id?: number };
      }
      // One clip at a time under a game.
      const old = quiz.audioId;
      quiz.audioId = sent?.message_id;
      if (old !== undefined) await removeAudio(chatId, old);
      return undefined;
    } catch (error) {
      log(`quiz clip: ${error instanceof Error ? error.message : String(error)}`);
      return t.noPreview;
    } finally {
      previewing.delete(chatId);
    }
  }

  async function showQuiz(userId: string, quiz: Quiz, note?: string): Promise<void> {
    await store.saveSession(userId, QUIZ_SESSION, quiz);
    const view = quizView(quiz, note);
    await edit("editMessageText", quiz.chatId, quiz.messageId, {
      text: view.text,
      reply_markup: { inline_keyboard: view.buttons },
    });
  }

  /** Plays the round first, so the game is saved with its clip before any button can be tapped. */
  async function askQuiz(userId: string, quiz: Quiz): Promise<void> {
    if (quiz.audioId !== undefined) await removeAudio(quiz.chatId, quiz.audioId);
    quiz.audioId = undefined;
    dropOthers(quiz.chatId, "");
    await showQuiz(userId, quiz, await playClip(userId, quiz));
  }

  /** One tap in a guessing game. The game lives in the store, so it outlasts a restart. */
  async function onQuiz(query: CallbackQuery, action: string, round: number, option: number): Promise<void> {
    const t = TEXT[langOf(query.from)];
    const chatId = query.message?.chat.id;
    const messageId = query.message?.message_id;
    const userId = await store.findUserByAccount(PLATFORM, String(query.from.id));
    const answer = (text?: string) => api("answerCallbackQuery", { callback_query_id: query.id, ...(text ? { text } : {}) });
    if (userId === undefined || chatId === undefined || messageId === undefined) return void (await answer(t.quizOver));
    const quiz = asQuiz(await store.getSession(userId, QUIZ_SESSION), chatId, messageId);
    if (!quiz) return void (await answer(t.quizOver));
    await answer();
    // A button from an earlier round: show where the game is now.
    if (round !== quiz.round) return showQuiz(userId, quiz);
    if (action === "a") {
      if (guess(quiz, option)) await showQuiz(userId, quiz);
    } else if (action === "n") {
      if (quiz.picked !== undefined && nextRound(quiz)) await askQuiz(userId, quiz);
    } else if (action === "p") {
      const note = await playClip(userId, quiz);
      await showQuiz(userId, quiz, note);
    } else {
      if (quiz.audioId !== undefined) await removeAudio(chatId, quiz.audioId);
      quiz.audioId = undefined;
      quiz.stopped = true;
      await store.saveSession(userId, QUIZ_SESSION, quiz);
      await edit("editMessageText", chatId, messageId, {
        text: `${t.quizStopped}\n🔥 ${t.streak} ${quiz.streak} · 🏅 ${t.best} ${quiz.best}`,
        reply_markup: { inline_keyboard: [[{ text: t.playAgain, callback_data: "guess" }]] },
      });
    }
  }

  async function showBattle(chatId: number, messageId: number, battle: Battle): Promise<void> {
    const view = battleView(battle);
    await withCover(view.photo ?? PLACEHOLDER_COVER, (cover) =>
      edit("editMessageMedia", chatId, messageId, {
        media: { type: "photo", media: cover, caption: view.text },
        reply_markup: { inline_keyboard: view.buttons },
      }),
    );
  }

  /**
   * One tap in a battle. A pick counts as a like, and winning the final as a
   * love. The song passed over isn't marked down: losing a match isn't disliking.
   */
  async function onBattle(query: CallbackQuery, match: number, choice: "a" | "b" | "neither" | "stop"): Promise<void> {
    const t = TEXT[langOf(query.from)];
    const chatId = query.message?.chat.id;
    const messageId = query.message?.message_id;
    const key = `${chatId}:${messageId}`;
    const userId = await store.findUserByAccount(PLATFORM, String(query.from.id));
    let battle = battles.get(key);
    if (!battle && userId !== undefined) {
      // After a restart the bracket comes back from session storage.
      const saved = (await store.getSession(userId, "battle")) as
        | { chatId?: unknown; messageId?: unknown; battle?: unknown }
        | undefined;
      if (saved && saved.chatId === chatId && saved.messageId === messageId) battle = asBattle(saved.battle);
      if (battle) battles.set(key, battle);
    }
    // A tap from the previous match's card: its edit must have failed, or it is a second tap.
    // Show where the bracket stands, without rating again.
    const stale = battle !== undefined && match === battle.played - 1;
    const live = battle !== undefined && match === battle.played && !battle.champion && !battle.over;
    if (!battle || !(stale || live) || userId === undefined || chatId === undefined || messageId === undefined) {
      return void (await api("answerCallbackQuery", { callback_query_id: query.id, text: t.battleOver }));
    }
    await api("answerCallbackQuery", { callback_query_id: query.id });
    if (stale) return showBattle(chatId, messageId, battle);
    if (choice === "stop") {
      battles.delete(key);
      await store.deleteSession(userId, "battle");
      return edit("editMessageCaption", chatId, messageId, {
        caption: t.calibrated,
        reply_markup: { inline_keyboard: [[{ text: t.suggestButton, callback_data: "go" }]] },
      });
    }
    const winner = playMatch(battle, choice);
    const finished = battle.champion !== undefined || battle.over === true;
    // Saved before any network call that can fail, so the bracket is never lost.
    if (!finished) await store.saveSession(userId, "battle", { chatId, messageId, battle });
    if (choice !== "neither") await engine.recordRating(userId, winner.songId, battle.champion ? 5 : 4);
    await showBattle(chatId, messageId, battle);
    if (finished) {
      battles.delete(key);
      await store.deleteSession(userId, "battle");
    }
  }

  /** Sends a preview as audio in the chat, from a link fetched just now. */
  /** A fresh preview link for a song, reusing one found within the last minute. */
  async function lookupPreview(userId: string, id: string) {
    const key = `${userId}:${id}`;
    let preview = freshPreviews.get(key);
    if (preview === undefined || Date.now() - preview.at >= PREVIEW_REUSE_MS) {
      freshPreviews.delete(key);
      const found = await engine.previewFor(userId, id);
      preview = found && { ...found, at: Date.now() };
      if (preview !== undefined) {
        if (freshPreviews.size >= MAX_DECKS) freshPreviews.delete(freshPreviews.keys().next().value!);
        freshPreviews.set(key, preview);
      }
    }
    return preview;
  }

  async function onPreview(query: CallbackQuery, id: string, release: () => void, hidden: boolean): Promise<void> {
    const t = TEXT[langOf(query.from)];
    const chatId = query.message?.chat.id;
    const userId = await store.findUserByAccount(PLATFORM, String(query.from.id));
    const answer = (text?: string) => api("answerCallbackQuery", { callback_query_id: query.id, ...(text ? { text } : {}) });
    if (chatId === undefined || userId === undefined) return void (await answer(t.expired));
    // One lookup at a time and a few a minute, whatever the song: each one is a
    // request to the data source, which everyone shares, and a message in the chat.
    if (previewing.has(query.from.id) || !allowPreview(query.from.id)) return void (await answer(t.slowDown));
    previewing.add(query.from.id);
    try {
      // Looking the link up can take a moment; the person's other taps needn't wait.
      release();
      let preview;
      try {
        preview = await lookupPreview(userId, id);
      } catch (error) {
        if (!(error instanceof UnknownSongError)) throw error;
        return void (await answer(t.expired));
      }
      if (preview === undefined) return void (await answer(t.noPreview));
      await answer();
      const title = hidden ? t.mystery : preview.title;
      const performer = hidden ? "???" : preview.artist;
      let sent: { message_id?: number } | undefined;
      try {
        sent = (await api("sendAudio", { chat_id: chatId, audio: preview.url, title, performer })) as { message_id?: number };
      } catch (error) {
        // If Telegram can't fetch it, the link itself still works for a few minutes.
        log(`preview: ${error instanceof Error ? error.message : String(error)}`);
        sent = (await send(chatId, `${hidden ? title : `${title} — ${performer}`}\n${preview.url}`)) as { message_id?: number };
      }
      // With auto preview on, a tapped preview is the card's audio too: one per card, gone when it moves on.
      const cardId = query.message?.message_id;
      if (autoPreview && sent?.message_id !== undefined && cardId !== undefined) {
        const key = `${chatId}:${cardId}`;
        const deck = decks.get(key);
        if (deck) {
          if (!stillOn(key, deck, id)) return void (await removeAudio(chatId, sent.message_id));
          const pending = waiting.get(key);
          if (pending) clearTimeout(pending.timer);
          waiting.delete(key);
          const old = playing.get(key);
          playing.set(key, { audioId: sent.message_id, songId: id, hidden });
          if (old) await removeAudio(chatId, old.audioId);
        }
      }
    } finally {
      previewing.delete(query.from.id);
    }
  }

  /** Saves artists in the catalogue's spelling where it is sure, and asks about the rest. */
  async function addArtists(chatId: number, user: TelegramUser, names: readonly string[]): Promise<void> {
    const lang = langOf(user);
    const t = TEXT[lang];
    const profile = await ensureProfile(user);
    const known = new Set(profile.favoriteArtists.map(normalizeText));
    const fresh = names.filter((name) => !known.has(normalizeText(name))).slice(0, MAX_CHECKED_NAMES);
    // Checking spellings costs requests to shared sources. Past the allowance the
    // names are saved as typed, without suggestions, rather than dropped.
    const checked = fresh.length > 0 && allowLookup(user.id, fresh.length * 2);
    const matches = new Map(
      checked ? await Promise.all(fresh.map(async (name) => [name, await engine.matchArtist(name)] as const)) : [],
    );
    const spelled = names.map((name) => matches.get(name)?.exact ?? name);
    await engine.updateProfile(profile.userId, { favoriteArtists: addNames(profile.favoriteArtists, spelled) });
    await send(chatId, t.saved, [
      [{ text: t.suggestButton, callback_data: "go" }],
      [{ text: t.calibrateButton, callback_data: "cal" }],
      [{ text: t.battleButton, callback_data: "battle" }],
      [menuButton(lang)],
    ]);
    for (const [typed, { suggestions }] of matches) {
      if (suggestions.length === 0) continue;
      const id = createHash("sha256").update(normalizeText(typed)).digest("base64url").slice(0, 12);
      if (spellings.size >= MAX_DECKS) spellings.delete(spellings.keys().next().value!);
      spellings.set(`${user.id}:${id}`, { typed, suggestions });
      await send(chatId, `${t.didYouMean} “${typed}”?`, [
        ...suggestions.map((name, i) => [{ text: name, callback_data: `n:${id}:${i}` }]),
        [{ text: t.keepTyped, callback_data: `n:${id}:keep` }],
      ]);
    }
  }

  /** The answer to "did you mean?": swaps the typed name for the chosen one. */
  async function respell(user: TelegramUser, id: string, choice: string): Promise<string | undefined> {
    const key = `${user.id}:${id}`;
    const pending = spellings.get(key);
    const profile = await findProfile(user);
    if (!pending || !profile) return undefined;
    spellings.delete(key);
    const name = choice === "keep" ? pending.typed : pending.suggestions[Number(choice)];
    if (name === undefined) return undefined;
    const typed = normalizeText(pending.typed);
    // Removed from the list since we asked: don't bring it back.
    if (name !== pending.typed && profile.favoriteArtists.some((a) => normalizeText(a) === typed)) {
      const rest = profile.favoriteArtists.filter((a) => normalizeText(a) !== typed);
      await engine.updateProfile(profile.userId, { favoriteArtists: addNames(rest, [name]) });
    }
    return name;
  }

  /** A pasted link or forwarded song becomes a liked song to seed suggestions from. */
  async function seedSong(chatId: number, user: TelegramUser, seed: SeedTrack): Promise<void> {
    const lang = langOf(user);
    const t = TEXT[lang];
    const profile = await ensureProfile(user);
    const track = { artist: seed.artist.slice(0, MAX_NAME_LENGTH), title: seed.title.slice(0, MAX_NAME_LENGTH) };
    const known = profile.favoriteTracks.some(
      (f) => normalizeText(f.artist) === normalizeText(track.artist) && normalizeText(f.title) === normalizeText(track.title),
    );
    if (!known) {
      await engine.updateProfile(profile.userId, {
        favoriteTracks: [...profile.favoriteTracks, track].slice(-MAX_SONGS),
      });
    }
    await send(chatId, `${t.seeded} ${track.artist} - ${track.title}`, [
      [{ text: t.suggestButton, callback_data: "go" }],
      [{ text: t.calibrateButton, callback_data: "cal" }],
      [menuButton(lang)],
    ]);
  }

  async function avoid(chatId: number, user: TelegramUser, text: string): Promise<void> {
    const t = TEXT[langOf(user)];
    const names = parseNames(text);
    if (names.length === 0) return void (await send(chatId, t.avoidUsage));
    const profile = await ensureProfile(user);
    await engine.updateProfile(profile.userId, { avoidArtists: addNames(profile.avoidArtists, names) });
    await send(chatId, t.avoided, [[menuButton(langOf(user))]]);
  }

  async function importUser(chatId: number, user: TelegramUser, text: string): Promise<void> {
    const lang = langOf(user);
    const t = TEXT[lang];
    const username = text.trim().split(/\s+/)[0] ?? "";
    if (username === "") return void (await send(chatId, t.importUsage));
    if (!allowLookup(user.id, 3)) return void (await send(chatId, t.tooFast));
    const artists = await listenBrainzArtists(username, doFetch);
    if (artists.length === 0) return void (await send(chatId, t.importFailed));
    const profile = await ensureProfile(user);
    await engine.updateProfile(profile.userId, { favoriteArtists: addNames(profile.favoriteArtists, artists) });
    await send(chatId, `${t.imported} ${new Set(artists.map(normalizeText)).size}`, [
      [{ text: t.suggestButton, callback_data: "go" }],
      [{ text: t.calibrateButton, callback_data: "cal" }],
      [menuButton(lang)],
    ]);
  }

  /** A playlist file (.m3u) as a document; the File name is what Telegram shows. */
  async function sendPlaylist(chatId: number, filename: string, content: string, caption: string): Promise<void> {
    const document = new File([content], filename, { type: "audio/x-mpegurl" });
    await api("sendDocument", { chat_id: chatId, document, caption }, 60_000);
  }

  /** The last 30 days as a picture to forward. */
  async function sendWrapped(chatId: number, user: TelegramUser): Promise<void> {
    const lang = langOf(user);
    const t = TEXT[lang];
    const profile = await ensureProfile(user);
    const summary = await engine.monthly(profile.userId);
    if (!summary) return void (await send(chatId, t.wrappedNone, [[menuButton(lang)]]));
    if (!allowLookup(user.id, 4)) return void (await send(chatId, t.tooFast));
    const image = await renderWrapped(summary, lang, await loadCovers(summary, doFetch));
    await api("sendPhoto", { chat_id: chatId, photo: new Blob([new Uint8Array(image)], { type: "image/png" }), caption: t.wrappedCaption }, 60_000);
  }

  async function onMessage(message: Message, user: TelegramUser, text: string, release: () => void): Promise<void> {
    const chatId = message.chat.id;
    const lang = langOf(user);
    const t = TEXT[lang];
    // "/suggest@HarmoraBot calm" -> command "suggest", argument "calm"
    const match = /^\/(\w+)(?:@\w+)?\s*([\s\S]*)$/.exec(text);
    if (!match) {
      if (awaitingNote.delete(user.id)) {
        const profile = await findProfile(user);
        if (profile) {
          await engine.noteProxyFeedback(profile.userId, text);
          await send(chatId, t.noteSaved);
          return;
        }
      }
      if (await menu.typed(chatId, user, text)) return;
      if (/https?:\/\//i.test(text)) {
        if (!allowLookup(user.id, 2)) return void (await send(chatId, t.tooFast));
        const seed = await seedFromLink(text, doFetch);
        if (seed) return seedSong(chatId, user, seed);
        return void (await send(chatId, t.seedFailed));
      }
      const requested = parseMoodRequest(text);
      if (requested) return suggest(chatId, user, release, requested);
      const names = parseNames(text);
      if (names.length === 0) return;
      await addArtists(chatId, user, names);
      return;
    }

    const command = match[1]?.toLowerCase();
    const argument = (match[2] ?? "").trim();
    menu.forget(user);
    awaitingNote.delete(user.id);
    if (command === "start") {
      const { userId } = await ensureProfile(user);
      const invite = /^f_([A-Za-z0-9-]+)_([0-9a-f]+)$/.exec(argument);
      if (invite) return friends.opened(chatId, user, userId, invite[1]!, invite[2]!);
      await send(chatId, t.welcome, [[menuButton(lang)]]);
    } else if (command === "menu") {
      await menu.open(chatId, user);
    } else if (command === "battle") {
      await suggest(chatId, user, release, "", undefined, "battle");
    } else if (command === "wrapped") {
      await sendWrapped(chatId, user);
    } else if (command === "friends") {
      await friends.home(chatId, user, (await ensureProfile(user)).userId);
    } else if (command === "guess") {
      await suggest(chatId, user, release, "", undefined, "quiz");
    } else if (command === "blind") {
      await suggest(chatId, user, release, "", undefined, "blind");
    } else if (command === "suggest") {
      await suggest(chatId, user, release, argument.slice(0, MAX_NAME_LENGTH));
    } else if (command === "artist") {
      if (argument === "") return void (await send(chatId, t.artistUsage));
      await suggest(chatId, user, release, "", undefined, "batch", { artist: argument.slice(0, MAX_NAME_LENGTH) });
    } else if (command === "translate") {
      if (argument === "") return void (await send(chatId, t.translateUsage));
      if (!allowLookup(user.id)) return void (await send(chatId, t.tooFast));
      const line = argument.slice(0, MAX_LINE_LENGTH);
      await sendAids(chatId, line, lang);
    } else if (command === "avoid") {
      await avoid(chatId, user, argument);
    } else if (command === "country") {
      if (!/^[A-Za-z]{2}$/.test(argument)) return void (await send(chatId, t.countryUsage));
      const profile = await ensureProfile(user);
      await engine.updateProfile(profile.userId, { country: argument });
      await send(chatId, t.countrySaved);
    } else if (command === "import") {
      await importUser(chatId, user, argument);
    } else if (command === "delete") {
      const profile = await findProfile(user);
      if (profile) {
        await friends.forget(profile.userId);
        await engine.deleteUser(profile.userId);
      }
      await send(chatId, t.deleted);
    } else {
      await send(chatId, t.help, [[menuButton(lang)]]);
    }
  }

  async function onCallback(query: CallbackQuery, release: () => void): Promise<void> {
    const t = TEXT[langOf(query.from)];
    const answer = (text?: string) =>
      api("answerCallbackQuery", { callback_query_id: query.id, ...(text ? { text } : {}) });
    const data = query.data ?? "";
    const chatId = query.message?.chat.id;
    const messageId = query.message?.message_id;
    let deck = decks.get(`${chatId}:${messageId}`);
    // Rating, paging or marking a blind song whose card outlived a restart.
    if (!deck && chatId !== undefined && messageId !== undefined && /^(q|bp|g):/.test(data)) {
      deck = await restoreBlind(chatId, messageId);
    }

    const page = /^b?p:(\d{1,2})$/.exec(data);
    if (data === "go" || page) {
      await answer();
      if (chatId === undefined || messageId === undefined) return;
      const index = Number(page?.[1]);
      if (deck && page && index < deck.songs.length) {
        deck.index = index;
        deck.asking = undefined;
        return showCard(chatId, messageId, deck);
      }
      const kind = data.startsWith("bp:") ? "blind" : "batch";
      return suggest(chatId, query.from, release, "", query.message?.photo ? messageId : undefined, kind);
    }

    if (data === "redisc") {
      await answer();
      if (chatId === undefined || messageId === undefined) return;
      return suggest(chatId, query.from, release, "", query.message?.photo ? messageId : undefined, "rediscover");
    }

    // A game is its own message, like a battle.
    if (data === "guess") {
      await answer();
      if (chatId === undefined) return;
      return suggest(chatId, query.from, release, "", undefined, "quiz");
    }

    const quizTap = /^g([anpx]):(\d{1,3})(?::([0-3]))?$/.exec(data);
    if (quizTap) return onQuiz(query, quizTap[1]!, Number(quizTap[2]), Number(quizTap[3]));

    if (data === "blind") {
      await answer();
      if (chatId === undefined || messageId === undefined) return;
      return suggest(chatId, query.from, release, "", query.message?.photo ? messageId : undefined, "blind");
    }

    const mood = /^md:(happy|sad|calm|energetic|romantic|focus)$/.exec(data)?.[1];
    if (mood) {
      await answer();
      if (chatId === undefined) return;
      return suggest(chatId, query.from, release, mood);
    }

    const challenge = /^ch:([a-z ]{1,20})$/.exec(data)?.[1];
    if (challenge) {
      await answer();
      if (chatId === undefined) return;
      return suggest(chatId, query.from, release, challenge, undefined, "batch", { moodOnly: true });
    }

    const chart = /^rg:([A-Z]{2})$/.exec(data)?.[1];
    if (chart) {
      await answer();
      if (chatId === undefined) return;
      const card = query.message?.photo ? messageId : undefined;
      return suggest(chatId, query.from, release, "", card, "batch", { chart });
    }

    if (data === "em") {
      await answer();
      if (chatId === undefined) return;
      const card = query.message?.photo ? messageId : undefined;
      return suggest(chatId, query.from, release, "", card, "batch", { emerging: true });
    }

    const occasion = /^oc:([a-z]+)$/.exec(data)?.[1];
    if (occasion && Object.hasOwn(OCCASIONS, occasion)) {
      await answer();
      if (chatId === undefined) return;
      const card = query.message?.photo ? messageId : undefined;
      return suggest(chatId, query.from, release, "", card, "batch", { occasion: occasion as Occasion });
    }

    const social = /^(?:(fr|fi|fn)|(fx|bl|gs|gg|gt|gm|gf|gv):([A-Za-z0-9-]+)|(fy):([A-Za-z0-9-]+):([0-9a-f]+))$/.exec(data);
    if (social) {
      await answer();
      if (chatId === undefined) return;
      const [, plain, verb, other, yes, from, token] = social;
      if (plain === "fn") return void (await send(chatId, t.declined));
      const { userId } = await ensureProfile(query.from);
      if (plain === "fr") return friends.home(chatId, query.from, userId);
      if (plain === "fi") return friends.invite(chatId, query.from, userId);
      if (yes) return friends.accept(chatId, query.from, userId, from!, token!);
      if (verb === "fx") return friends.stop(chatId, query.from, userId, other!);
      if (verb === "gs") return friends.giftChoice(chatId, query.from, userId, other!);
      const giftKind = verb === "gg" ? "mine" : verb === "gt" ? "theirs" : verb === "gm" ? "mixed" : undefined;
      if (giftKind) return friends.gift(chatId, query.from, userId, other!, giftKind);
      // A blend or a gift only with someone who is still sharing.
      if (!(await friends.list(userId)).some((f) => f.userId === other)) return void (await send(chatId, t.inviteGone));
      const card = query.message?.photo ? messageId : undefined;
      return suggest(chatId, query.from, release, "", card, "batch", verb === "gf" ? { gift: other! } : verb === "gv" ? { giftFrom: other! } : { blend: other! });
    }

    if (data === "alb") {
      await answer();
      if (chatId === undefined) return;
      const card = query.message?.photo ? messageId : undefined;
      return suggest(chatId, query.from, release, "", card, "batch", { albums: true });
    }

    if (data === "cal") {
      await answer();
      if (chatId === undefined || messageId === undefined) return;
      return suggest(chatId, query.from, release, "", query.message?.photo ? messageId : undefined, "calibrate");
    }

    // A battle always arrives as a new message; it never takes over an existing card.
    if (data === "battle") {
      await answer();
      if (chatId === undefined) return;
      return suggest(chatId, query.from, release, "", undefined, "battle");
    }

    const spelling = /^n:([\w-]+):([0-2]|keep)$/.exec(data);
    if (spelling) {
      const name = await respell(query.from, spelling[1]!, spelling[2]!);
      await answer(name === undefined ? t.expired : undefined);
      if (name !== undefined && chatId !== undefined && messageId !== undefined) {
        await edit("editMessageText", chatId, messageId, { text: `${t.nameFixed} ${name}` });
      }
      return;
    }

    const preview = /^(b?)v:([\w-]{1,32})$/.exec(data);
    if (preview) return onPreview(query, preview[2]!, release, preview[1] === "b");

    const tap = /^b:(\d):(a|b|neither|stop)$/.exec(data);
    if (tap) return onBattle(query, Number(tap[1]), tap[2] as "a" | "b" | "neither" | "stop");

    const thumb = /^k:([\w-]+):(up|down|skip)$/.exec(data);
    if (thumb) {
      const userId = await store.findUserByAccount(PLATFORM, String(query.from.id));
      // A card from before a restart, or a second tap on a song already passed.
      if (!deck?.calibrating || deck.songs[deck.index]?.songId !== thumb[1] || userId === undefined) {
        return void (await answer(t.expired));
      }
      if (thumb[2] !== "skip") await engine.recordRating(userId, thumb[1]!, thumb[2] === "up" ? 4 : 2);
      await answer();
      if (chatId === undefined || messageId === undefined) return;
      if (deck.index < deck.songs.length - 1) {
        deck.index++;
        return showCard(chatId, messageId, deck);
      }
      decks.delete(`${chatId}:${messageId}`);
      await dropAudio(`${chatId}:${messageId}`, chatId);
      return edit("editMessageCaption", chatId, messageId, {
        caption: t.calibrated,
        reply_markup: { inline_keyboard: [[{ text: t.suggestButton, callback_data: "go" }]] },
      });
    }

    if (data.startsWith("m:")) {
      awaitingNote.delete(query.from.id);
      await answer();
      if (chatId !== undefined && messageId !== undefined) await menu.press(chatId, messageId, query.from, data);
      return;
    }

    const reply = /^c:(yes|no|other|skip)$/.exec(data)?.[1];
    const problem = /^w:([\w-]+):(singer|style|language|song)$/.exec(data);
    const passed = /^x:([\w-]+)$/.exec(data)?.[1];
    if (reply !== undefined || passed !== undefined || problem) {
      const profile = await findProfile(query.from);
      if (!profile) return void (await answer());
      const asking = deck?.asking;
      let done = false;
      if (passed !== undefined) {
        await answer();
        // Only the song on the button, so a second tap doesn't skip the next one too.
        if (asking) asking.lows = asking.lows.filter((low) => low.songId !== passed);
        done = asking?.lows.length === 0;
        if (done) await engine.skipProxyQuestion(profile.userId);
      } else if (problem) {
        const id = problem[1]!;
        await engine.answerProxySong(profile.userId, id, problem[2] as SongProblem);
        await answer(t.complaintSaved);
        if (asking) {
          asking.lows = asking.lows.filter((low) => low.songId !== id);
          done = asking.lows.length === 0;
        }
      } else if (reply === "yes" || reply === "no") {
        await engine.answerProxyTrait(profile.userId, reply === "yes");
        await answer(t.complaintSaved);
        // After a no, the songs are asked about one by one.
        if (asking) asking.trait = undefined;
        done = reply === "yes";
      } else {
        await engine.skipProxyQuestion(profile.userId);
        await answer();
        done = true;
      }
      if (reply === "other" && chatId !== undefined) {
        menu.forget(query.from);
        awaitingNote.add(query.from.id);
        await send(chatId, t.askNote);
      } else awaitingNote.delete(query.from.id);
      if (chatId === undefined || messageId === undefined || !deck) return;
      if (done) deck.asking = undefined;
      return showCard(chatId, messageId, deck);
    }

    const listed = /^lp:([\w-]+)$/.exec(data)?.[1];
    if (listed) {
      await answer();
      if (chatId !== undefined) await menu.pick(chatId, query.from, listed);
      return;
    }

    const guiltyMatch = /^g:([\w-]+)$/.exec(data);
    if (guiltyMatch?.[1]) {
      const owner = await store.findUserByAccount(PLATFORM, String(query.from.id));
      if (owner === undefined || !deck) return void (await answer(t.expired));
      const on = !deck.guilty?.has(guiltyMatch[1]);
      // Not rated yet: the mark waits and goes on with the rating.
      if (deck.ratings.has(guiltyMatch[1]) && (await engine.setGuilty(owner, guiltyMatch[1], on)) === undefined) {
        return void (await answer(t.expired));
      }
      deck.guilty ??= new Set();
      if (on) deck.guilty.add(guiltyMatch[1]);
      else deck.guilty.delete(guiltyMatch[1]);
      await answer(on ? t.guiltyNoted : t.guiltyCleared);
      if (chatId !== undefined && messageId !== undefined) await showCard(chatId, messageId, deck);
      return;
    }

    const follow = /^(al|ml|ad|tv|ly):([\w-]+)$/.exec(data);
    if (follow) {
      const owner = await store.findUserByAccount(PLATFORM, String(query.from.id));
      const song = deck?.songs.find((s) => s.songId === follow[2]);
      if (owner === undefined || !deck || !song || chatId === undefined || messageId === undefined) {
        return void (await answer(t.expired));
      }
      if (follow[1] === "ad") {
        await answer();
        return suggest(chatId, query.from, release, "", undefined, "batch", { artist: song.track.artist });
      }
      if (follow[1] === "ly") {
        const lang = langOf(query.from);
        if (!allowLookup(query.from.id, 2)) return void (await answer(TEXT[lang].tooFast));
        await answer();
        release();
        return sendLyrics(chatId, owner, song.songId, lang);
      }
      if (follow[1] === "tv") {
        const lang = langOf(query.from);
        if (!allowLookup(query.from.id, 4)) return void (await answer(TEXT[lang].tooFast));
        await answer();
        // The sources are slow; other taps shouldn't wait for them.
        release();
        return sendVersions(chatId, owner, song.songId, lang);
      }
      if (follow[1] === "ml") {
        await answer();
        // A new card, so the rest of this batch stays where it is.
        const { title, artist } = song.track;
        return suggest(chatId, query.from, release, "", undefined, "batch", { like: { title, artist } });
      }
      const on = !deck.known?.has(song.songId);
      try {
        await engine.setKnown(owner, song.songId, on);
      } catch (error) {
        if (error instanceof UnknownSongError) return void (await answer(t.expired));
        throw error;
      }
      deck.known ??= new Set();
      if (on) deck.known.add(song.songId);
      else deck.known.delete(song.songId);
      await answer(on ? t.knownNoted : t.knownCleared);
      if (on && deck.songs[deck.index] === song && deck.index < deck.songs.length - 1) deck.index++;
      return showCard(chatId, messageId, deck);
    }

    const match = /^[rq]:([\w-]+):([1-5])$/.exec(data);
    const userId = await store.findUserByAccount(PLATFORM, String(query.from.id));
    if (!match?.[1] || userId === undefined) return void (await answer(t.expired));
    const value = Number(match[2]) as RatingValue;
    const blind = data.startsWith("q:");
    if (blind) {
      // Without the card there is nothing to reveal; after the reveal the rating is no longer blind.
      if (!deck?.blind) return void (await answer(t.expired));
      if (deck.ratings.has(match[1])) return void (await answer(t.alreadyRated));
    }
    try {
      await engine.recordRating(userId, match[1], value);
      // An album card rates every song it lists.
      for (const mate of deck?.albums ? (deck.songs.find((s) => s.songId === match[1])?.albumMates ?? []) : []) {
        await engine.recordRating(userId, mate.songId, value);
      }
    } catch (error) {
      if (error instanceof UnknownSongError) return void (await answer(t.expired));
      throw error;
    }
    // Only the first rating of a song scores the guess made before it.
    const guess = deck?.guesses?.get(match[1]);
    if (deck && guess !== undefined && !blind && !deck.scored?.has(match[1])) {
      (deck.scored ??= new Set()).add(match[1]);
      const stats = await engine.scoreGuess(userId, guess as RatingValue, value);
      deck.tally = `${t.guessStats} ${stats.close}/${stats.total}`;
    }
    // A new rating replaces the old one, so the mark is set again.
    if (deck?.guilty?.has(match[1])) await engine.setGuilty(userId, match[1], true);
    await answer(`${t.rated} ${value}⭐`);
    // Without a card to show it on, any question waits for the next rating.
    if (!deck || chatId === undefined || messageId === undefined) return;
    deck.ratings.set(match[1], value);
    // Rating a song moves on to the next one; a blind song stays to be revealed.
    if (!blind && deck.songs[deck.index]?.songId === match[1] && deck.index < deck.songs.length - 1) deck.index++;
    // The engine says when enough new songs were rated low; the question goes on the card.
    const { due, lows, trait } = await engine.proxyFeedback(userId);
    // An unanswered question stays on the card until a newer one replaces it.
    if (due) deck.asking = { lows, total: lows.length, trait };
    await showCard(chatId, messageId, deck);
    // Recorded only after the question was shown, so a failed edit asks again later.
    if (due) {
      await engine.askedProxyQuestion(userId, { songIds: lows.map((l) => l.songId), ...(trait ? { trait } : {}) });
    }
  }

  /** Telegram refuses messages over 4096 characters, so long text goes in several, cut at line breaks. */
  async function sendChunks(
    chatId: number,
    head: string,
    text: string,
    markup?: { inline_keyboard: Button[][] },
  ): Promise<void> {
    const chunks = pieces(text, 3000);
    for (const [i, chunk] of chunks.entries()) {
      await api("sendMessage", {
        chat_id: chatId,
        text: `${i === 0 ? `${head}\n\n` : ""}${escapeHtml(chunk)}`,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        // Under the last message, so it is the one thing left to tap.
        ...(markup && i === chunks.length - 1 ? { reply_markup: markup } : {}),
      });
    }
  }

  /** A button that opens the text in Google Translate: into English for Persian, into the person's language otherwise. */
  function translateButton(text: string, lang: Lang): { inline_keyboard: Button[][] } | undefined {
    const url = googleTranslateUrl(text, hasPersianScript(text) ? "en" : lang);
    return url === undefined ? undefined : { inline_keyboard: [[{ text: TEXT[lang].translateGoogle, url }]] };
  }

  /** Persian text again in Latin letters with the Google Translate button under it; other text only gets the button. */
  async function sendAids(chatId: number, text: string, lang: Lang): Promise<void> {
    const t = TEXT[lang];
    const markup = translateButton(text, lang);
    if (hasPersianScript(text)) return sendChunks(chatId, `<b>${t.lyricsRoman}</b>`, romanizePersian(text), markup);
    if (markup) await api("sendMessage", { chat_id: chatId, text: t.translateOpen, reply_markup: markup });
  }

  /** Lyrics are fetched when asked for and never kept. */
  async function sendLyrics(chatId: number, userId: string, id: string, lang: Lang): Promise<void> {
    const t = TEXT[lang];
    let found;
    try {
      found = await engine.lyricsOf(userId, id);
    } catch (error) {
      if (error instanceof UnknownSongError) return void (await send(chatId, t.expired));
      throw error;
    }
    const { track, lyrics, failed } = found;
    if (lyrics === undefined) return void (await send(chatId, failed ? t.lyricsFailed : t.lyricsNone));
    const head = `<b>${escapeHtml(track.title)}</b> — ${escapeHtml(track.artist)}`;
    if (lyrics.instrumental) {
      return void (await api("sendMessage", { chat_id: chatId, text: `${head}\n\n${t.lyricsInstrumental}`, parse_mode: "HTML" }));
    }
    const persian = hasPersianScript(lyrics.text);
    // Latin-letter lyrics carry the button themselves; Persian ones get it under their Latin spelling.
    await sendChunks(chatId, head, lyrics.text, persian ? undefined : translateButton(lyrics.text, lang));
    if (persian) await sendAids(chatId, lyrics.text, lang);
  }

  async function sendVersions(chatId: number, userId: string, id: string, lang: Lang): Promise<void> {
    const t = TEXT[lang];
    let found;
    try {
      found = await engine.versionsOf(userId, id);
    } catch (error) {
      if (error instanceof UnknownSongError) return void (await send(chatId, t.expired));
      throw error;
    }
    const { original, versions, failed } = found;
    if (versions.length === 0) return void (await send(chatId, failed ? t.versionsFailed : t.versionsNone));
    const line = ({ track, crosses }: (typeof versions)[number]) => {
      const deezer = track.externalIds.deezer;
      const url = deezer
        ? `https://www.deezer.com/track/${encodeURIComponent(deezer)}`
        : `https://www.youtube.com/results?search_query=${encodeURIComponent(`${track.artist} ${track.title}`)}`;
      return `• ${crosses ? "🔀 " : ""}<a href="${url}">${escapeHtml(track.artist)}</a> — ${escapeHtml(track.title)}`;
    };
    const section = (title: string, confirmed: boolean) => {
      const lines = versions.filter((v) => v.confirmed === confirmed).map(line);
      return lines.length === 0 ? "" : `\n\n<b>${title}</b>\n${lines.join("\n")}`;
    };
    await api("sendMessage", {
      chat_id: chatId,
      text:
        `${t.versionsTitle} <b>${escapeHtml(original.title)}</b> — ${escapeHtml(original.artist)}` +
        section(t.versionsCovers, true) +
        section(t.versionsSameTitle, false),
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
  }

  async function handle(update: Update, release: () => void): Promise<void> {
    const query = update.callback_query;
    const message = update.message;
    try {
      if (query) await onCallback(query, release);
      // Private chats only: a profile belongs to one person.
      else if (message?.from && message.chat.type === "private" && message.audio) {
        const seed = seedFromAudio(message.audio, message.caption);
        if (seed) await seedSong(message.chat.id, message.from, seed);
        else await send(message.chat.id, TEXT[langOf(message.from)].seedFailed);
      } else if (message?.from && message.chat.type === "private" && message.text) {
        await onMessage(message, message.from, message.text.trim(), release);
      }
    } catch (error) {
      log(`update ${update.update_id}: ${error instanceof Error ? error.message : String(error)}`);
      const chatId = message?.chat.id ?? query?.message?.chat.id;
      const user = message?.from ?? query?.from;
      if (chatId !== undefined && user) await send(chatId, TEXT[langOf(user)].error).catch(() => {});
    }
  }

  const allowInline = createAllowance(MAX_INLINE_SEARCHES, SEARCH_WINDOW_MS);
  /** The newest inline query of each person still typing. */
  const typing = new Map<number, string>();

  /** Answers "@bot words" from any chat: a search, or the person's liked songs when empty. */
  async function onInline({ id, from, query }: InlineQuery): Promise<void> {
    const words = query.trim().slice(0, MAX_NAME_LENGTH);
    typing.set(from.id, id);
    try {
      let tracks: readonly TrackRef[] = [];
      if (words === "") {
        const userId = await store.findUserByAccount("telegram", String(from.id));
        if (userId !== undefined) tracks = (await engine.likedSongs(userId)).map((song) => song.track);
      } else {
        // Every keystroke arrives; only the words left standing are searched.
        await new Promise((done) => setTimeout(done, inlineDelayMs));
        if (typing.get(from.id) !== id || !allowInline(from.id)) return;
        tracks = await engine.searchSongs(words, INLINE_RESULTS);
      }
      const lang = langOf(from);
      await api("answerInlineQuery", {
        inline_query_id: id,
        results: tracks.slice(0, INLINE_RESULTS).map((track, i) => inlineResult(track, i, lang)),
        // Liked songs are private; an empty or failed list must not stick.
        is_personal: true,
        cache_time: words === "" || tracks.length === 0 ? 0 : 300,
      });
    } catch (error) {
      log(`inline: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (typing.get(from.id) === id) typing.delete(from.id);
    }
  }

  /** Processes an update; never rejects. */
  return function dispatch(update: Update): Promise<void> {
    // Outside the person's queue: it must not wait behind a search.
    if (update.inline_query) return onInline(update.inline_query);
    const key = update.callback_query?.from.id ?? update.message?.from?.id ?? 0;
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const done = (queues.get(key) ?? Promise.resolve()).then(() => handle(update, release));
    const slot = Promise.race([done, released]);
    queues.set(key, slot);
    void slot.finally(() => {
      if (queues.get(key) === slot) queues.delete(key);
    });
    return done;
  };
}
