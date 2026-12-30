import { matchTastes } from "./social.ts";
import { createHash, randomUUID } from "node:crypto";
import { resolveArtistKeys } from "./aliases.ts";
import type { ArtistKey } from "./aliases.ts";
import { activeAnswers, sharedTrait, traitsOf } from "./feedback.ts";
import { isVersion, normalizeText, trackKey, workTitle } from "./normalize.ts";
import type { ProviderFailure, ProviderRegistry, TrackQueryResult } from "./provider.ts";
import { buildTaste, regionsOf, scoreTrack } from "./scoring.ts";
import type { SourceKind, Taste } from "./scoring.ts";
import type { Lyrics, RatingValue, RecommendationGroup, Release, Track, TrackRef, UserId } from "./types.ts";
import type { Adventure, Popularity, ProfileInput, ProxyAnswer, ProxyComplaint, ProxyQuestion, ProxyTrait, SongProblem, StoredRating, UserProfile, UserStore } from "./user.ts";

const PER_SOURCE_LIMIT = 30;
const MIN_CALIBRATION_POOL = 5;
const MAX_NAME_SUGGESTIONS = 3;
/** Styles a taste check spreads across when the listener has given nothing yet. */
const CALIBRATION_TAGS = ["pop", "rock", "electronic", "hip hop", "jazz"] as const;
const PERSIAN_CALIBRATION_TAGS = ["persian pop", "persian traditional", "pop", "rock", "electronic"] as const;
/** A name check happens while the listener waits for a reply. */
const NAME_LOOKUP_MS = 5_000;
const MAX_SEED_TRACKS = 5;
const MAX_SEED_ARTISTS = 3;
const MAX_SIMILAR_ARTISTS = 6;
const MAX_TAGS = 3;
const MAX_GENRES = 5;
const MAX_REGIONS = 4;
const MAX_PER_ARTIST = 2;
const MAX_COUNT = 50;
const MAX_PROXY_ARTISTS = 8;
const MAX_NOTE_LENGTH = 300;
/** Phrases in a typed answer that mean one of the known complaints (English and Persian). */
const NOTE_PATTERNS: readonly (readonly [ProxyComplaint, RegExp])[] = [
  ["wrong-language", /language|persian|farsi|english|زبان|فارسی|انگلیسی/i],
  ["wrong-era", /too (old|new)|\b(older|newer)\b|قدیمی|خیلی جدید/i],
  ["already-known", /already (know|heard)|می‌?شناسم|تکراری/i],
  ["too-different", /different|not my (style|taste)|سلیقه|فرق/i],
];
/** A listener whose taste on an artist is this low or lower never sees that artist again. */
const REJECTED_TASTE = -1;
/** Low-rated proxy songs needed before asking about them, and the most listed at once. */
const FEEDBACK_MIN_LOWS = 3;
const FEEDBACK_MAX_LOWS = 5;
/** Tags pushed down when the style of a song was the problem. */
const MAX_STYLE_TAGS = 3;
const MAX_GOOD_EXAMPLES = 20;
const MAX_ANSWERS = 20;
const DEFAULT_MAX_ALIAS_LOOKUPS = 12;
const DEFAULT_ALIAS_TIMEOUT_MS = 800;
/**
 * Tag lookups made when a rating lands on a song without tags: each costs the shared
 * sources a couple of requests, so only this many run at once (a lookup that timed
 * out still counts until it ends) and a song that came back empty isn't asked again.
 */
const MAX_TAG_LOOKUPS = 4;
const DEFAULT_TAG_TIMEOUT_MS = 2500;
const DEFAULT_SEEN_DAYS = 7;
const MONTH_DAYS = 30;
const MIN_MONTH_RATINGS = 5;
const DAY_MS = 86_400_000;
const MAX_REMEMBERED_UNTAGGED = 500;
/** Artists checked for new releases, favorites first, and how many are asked about at once. */
const MAX_RELEASE_ARTISTS = 20;
/** How often each listener with alerts on is looked at. */
const RELEASE_CHECK_MS = 24 * 60 * 60 * 1000;
/** A source may list a release late, so this much of the past is looked at again. */
const RELEASE_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
/** Announced releases remembered: more than one lookback can find. */
const MAX_ANNOUNCED = 400;

/** What makes two listings of a release the same one. */
const releaseKey = (release: Release) => `${normalizeText(release.artist)}|${normalizeText(release.title)}`;
const RELEASE_LOOKUPS_AT_ONCE = 4;
const RELEASES_PER_ARTIST = 10;

const MOOD_TAGS: Readonly<Record<string, readonly string[]>> = {
  happy: ["happy", "upbeat"],
  sad: ["sad", "melancholy"],
  calm: ["chill", "ambient"],
  energetic: ["energetic", "dance"],
  romantic: ["romantic", "love"],
  focus: ["instrumental", "study"],
};

/**
 * Calendar decks: the playlist searches that stand for each occasion, Persian first. A source
 * returns its best playlist per search, so several searches are what give a deck variety.
 */
export const OCCASIONS = {
  yalda: ["شب یلدا", "yalda", "persian winter"],
  nowruz: ["نوروز", "nowruz", "آهنگ عید"],
  ramadan: ["رمضان", "ramadan", "ربنا"],
  rain: ["باران", "tehran rain", "rainy day"],
} as const;
export type Occasion = keyof typeof OCCASIONS;

/** How much two listeners have in common. */
export interface Compatibility {
  /** 0 to 100. */
  readonly score: number;
  readonly artists: readonly string[];
  readonly tags: readonly string[];
}

/** Why a song was picked, as data. Adapters turn this into words. */
export type RecommendationReason =
  | { readonly kind: "similar-track"; readonly seed: TrackRef }
  | { readonly kind: "similar-artist"; readonly seed: string; readonly artist: string }
  | { readonly kind: "favorite-artist"; readonly artist: string }
  | { readonly kind: "tag"; readonly tag: string }
  | { readonly kind: "mood"; readonly mood: string }
  | { readonly kind: "occasion"; readonly occasion: Occasion }
  | { readonly kind: "blend"; readonly from: "you" | "friend" | "both" }
  | { readonly kind: "gift"; readonly from: "you" | "friend" }
  | { readonly kind: "country-chart"; readonly country: string }
  | { readonly kind: "artist-catalog"; readonly artist: string };

export interface Recommendation {
  /** Short, stable id to pass back to `recordRating`. */
  readonly songId: string;
  readonly track: Track;
  readonly group: RecommendationGroup;
  readonly score: number;
  readonly reasons: readonly RecommendationReason[];
  /** Album mode: other songs picked from the same album as `track`, best first. */
  readonly albumMates?: readonly Recommendation[];
}

export interface RecommendOptions {
  /** A known mood (happy, sad, calm, energetic, romantic, focus) or any tag. */
  readonly mood?: string;
  /** Deals only songs found for `mood`, not the listener's usual mix. */
  readonly moodOnly?: boolean;
  /** A calendar deck: only songs found for this occasion. */
  readonly occasion?: Occasion;
  /**
   * Deals only songs from this country's chart, whatever the listener's own regions and
   * languages: they asked to look around there.
   */
  readonly chart?: string;
  /**
   * Deals only songs still under the radar: ones with a known popularity below
   * `EMERGING_POPULARITY`. Songs with no popularity reading are left out, since they can't be
   * called underground.
   */
  readonly emerging?: boolean;
  /**
   * Deals albums instead of single songs: each pick is the best song of an album, with up to
   * `MAX_ALBUM_MATES` more from it in `albumMates`. Songs with no album, and singles, are left out.
   */
  readonly albums?: boolean;
  /**
   * Deals only this artist's songs, best known first and the deep cuts after, skipping songs
   * already rated or marked known.
   */
  readonly artist?: string;
  /** Deals only songs close to this one: its similar tracks and similar artists. */
  readonly like?: TrackRef;
  readonly count: number;
  /** A short, varied batch to learn taste from: one song per artist, not counted as new-artist suggestions. */
  readonly calibration?: boolean;
  /**
   * Songs shown within this many days are not suggested again unless nothing else is left.
   * 0 turns it off. Defaults to the engine's `seenDays`. A longer memory (a premium tier) also
   * needs the store to keep unrated songs that long.
   */
  readonly seenDays?: number;
  /** Order the batch to be heard in a row: familiar songs first and last, the newest ones in the middle. */
  readonly arc?: boolean;
}

export interface RecommendResult {
  readonly songs: readonly Recommendation[];
  /** Data sources that failed; the songs come from the ones that worked. */
  readonly failures: readonly ProviderFailure[];
}

/** One low-rated song the listener is asked about. */
export interface ProxyLow {
  readonly songId: string;
  readonly track: Track;
  readonly value: RatingValue;
  /** The problems that can be named for this song. */
  readonly problems: readonly SongProblem[];
}

/** Whether the listener should be asked about low-rated suggestions that are new to them. */
export interface ProxyFeedbackState {
  readonly due: boolean;
  /** The songs to ask about; empty unless `due`. */
  readonly lows: readonly ProxyLow[];
  /** What most of them have in common, if anything. */
  readonly trait?: ProxyTrait;
}

/** How wide a listener's taste is. See `tasteBreadth`. */
export interface TasteBreadth {
  /** 0 (one narrow groove) to 100 (everything). */
  readonly score: number;
  /** About how many styles their liked songs spread evenly over. */
  readonly styles: number;
  readonly artists: number;
  /** The style most of their liked songs share, and the percent of them that have it. */
  readonly top: { readonly name: string; readonly share: number };
  /** A broad style none of their liked songs has, to widen the taste with. */
  readonly challenge?: string;
}

/** A listener's last 30 days, for a shareable summary. See `monthly`. */
export interface MonthlySummary {
  readonly rated: number;
  readonly liked: number;
  /** Liked artists they had never rated before and had not named as favorites. */
  readonly newArtists: number;
  /** Liked artists and styles, most liked songs first. */
  readonly artists: readonly { readonly name: string; readonly songs: number }[];
  readonly styles: readonly string[];
  /** Their best-rated songs, newest first among equals. */
  readonly songs: readonly Track[];
}

export interface SongVersion {
  readonly track: Track;
  readonly confirmed: boolean;
  /** Sung or written in the other script (Persian or Latin) from the song asked about. */
  readonly crosses: boolean;
}

/** Other artists' versions of a song. See `versionsOf`. */
export interface SongVersions {
  readonly original: Track;
  readonly versions: readonly SongVersion[];
  /** Every source failed, so an empty list says nothing. */
  readonly failed: boolean;
}

/** The words of a song the listener was shown. See `lyricsOf`. */
export interface SongLyrics {
  readonly track: Track;
  /** Undefined when no source has them. */
  readonly lyrics: Lyrics | undefined;
  /** A source failed and none had them, so "not found" may only be a bad moment. */
  readonly failed: boolean;
}

/** Fresh releases by artists the listener likes. See `newReleases`. */
export interface NewReleases {
  /** Newest first. */
  readonly releases: readonly Release[];
  /** Artists whose releases could not be looked up this time. */
  readonly failed: number;
}

/** How close the bot's star guesses were. See `scoreGuess`. */
/** A collection the listener named and filled themselves. */
export interface UserList {
  readonly id: string;
  readonly name: string;
  readonly songs: readonly { readonly songId: string; readonly title: string; readonly artist: string }[];
}

export interface GuessStats {
  readonly total: number;
  /** Guesses that matched the rating exactly. */
  readonly exact: number;
  /** Guesses off by at most one star. */
  readonly close: number;
}

/** Ratings needed before the bot guesses stars. */
const MIN_GUESS_HISTORY = 8;
const GUESS_SESSION = "guess-stats";
/** Songs the listener said they already know; the newest are kept. */
/** How far down a chart to look when exploring one country. */
const CHART_DEPTH = 50;
/** Artists each side brings to a blend, and songs from each. */
const BLEND_ARTISTS = 4;
const BLEND_PER_ARTIST = 2;
/** A gift draws on more of the artists, fewer songs from each. */
const GIFT_ARTISTS = 8;
const SHARED_SHOWN = 5;
const KNOWN_SESSION = "known-songs";
const MAX_KNOWN_SONGS = 1000;
const LISTS_SESSION = "user-lists";
export const MAX_LISTS = 10;
export const MAX_LIST_SONGS = 30;
const MAX_LIST_NAME = 40;

/** One listener's likings, as far as another may draw on them. */
interface SharedTaste {
  readonly profile: UserProfile;
  readonly all: readonly StoredRating[];
  readonly taste: Taste;
  readonly keyOf: ArtistKey;
  readonly names: ReadonlyMap<string, string>;
}

/** Songs the listener likes, sorted three ways. See `collections`. */
export interface Collections {
  /** Rated 4 or 5, suggested as songs by artists new to them. */
  readonly newArtists: readonly LikedSong[];
  /** Named by the listener, never rated. */
  readonly unrated: readonly LikedSong[];
  /** Rated 4 or 5 and not widely known. */
  readonly gems: readonly LikedSong[];
}

/** Below this, a song counts as a hidden gem. */
const GEM_POPULARITY = 0.35;
/** The popularity under which a song counts as emerging (Deezer rank below about 150,000). */
const EMERGING_POPULARITY = 0.15;
/** How many more songs of an album are shown with its best one. */
const MAX_ALBUM_MATES = 2;
/** How many of one artist's songs a deep-dive looks at. */
const DEEP_DIVE_DEPTH = 50;

/** Songs rated this long ago count as ones to hear again. */
const REDISCOVER_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_BREADTH_SONGS = 5;
/** Broad styles a listener can be challenged to try. */
const CHALLENGE_STYLES = ["jazz", "classical", "folk", "electronic", "hip hop", "rock", "soul", "blues", "reggae", "latin", "metal", "country"];
/** Styles spread evenly over this many (or more) count as a fully wide taste. */
const BREADTH_FULL_STYLES = 10;

export interface LikedSong {
  readonly songId: string;
  readonly track: TrackRef;
}

/** One thing the ratings say about the listener's taste. Positive weights are liked, negative disliked. */
export interface InferredItem {
  readonly name: string;
  readonly weight: number;
}

/** What the engine has worked out from ratings, so the listener can check it. */
export interface InferredTaste {
  /** Artists they seem to like that are not yet favorites, strongest first. */
  readonly artists: readonly InferredItem[];
  /** Artists their ratings count against, strongest first. */
  readonly pushedDown: readonly InferredItem[];
  /** Styles they seem to like that they haven't picked or muted. */
  readonly tags: readonly InferredItem[];
}

export interface EngineOptions {
  readonly registry: ProviderRegistry;
  readonly store: UserStore;
  /** Injectable for deterministic tests. */
  readonly random?: () => number;
  readonly now?: () => number;
  /** Artists looked up per recommendation to merge their spellings (0 turns it off). Default 12. */
  readonly maxAliasLookups?: number;
  /** How long a recommendation waits for those lookups. Default 800. */
  readonly aliasTimeoutMs?: number;
  /** How long a rating waits for tags of a song that has none. Default 2500. */
  readonly tagTimeoutMs?: number;
  /** How many days a song shown but not rated stays out of new suggestions. Default 7. */
  readonly seenDays?: number;
}

export class UnknownUserError extends Error {
  constructor(userId: UserId) {
    super(`Unknown user: ${userId}`);
    this.name = "UnknownUserError";
  }
}

export class UnknownSongError extends Error {
  constructor(id: string) {
    super(`Song was never recommended to this user: ${id}`);
    this.name = "UnknownSongError";
  }
}

/** Preview links expire within minutes, so they are never stored. */
/** Stands in for a preview link that has not been fetched yet; `previewFor` gets the real one. */
const PREVIEW_ON_TAP = "on-tap";

function withoutPreview(track: Track): Track {
  const { previewUrl: _expired, ...rest } = track;
  return rest;
}

const MAX_VERSIONS = 10;

function isPersianScript(track: TrackRef): boolean {
  return /[\u0600-\u06FF]/.test(`${track.title} ${track.artist}`);
}

/** Same artist and title give the same id, whatever the spelling variant. */
export function songId(track: TrackRef): string {
  return createHash("sha256").update(trackKey(track)).digest("base64url").slice(0, 16);
}

interface Pooled {
  track: Track;
  providerWeight: number;
  proxySupport: number;
  readonly sources: Set<SourceKind>;
  readonly reasons: Map<string, RecommendationReason>;
}

function cleanList(values: readonly string[] | undefined): string[] {
  return (values ?? []).map((v) => v.trim()).filter((v) => v !== "");
}

function countryCode(value: string): string {
  const code = value.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) throw new RangeError(`Expected an ISO 3166-1 alpha-2 country code, got "${value}"`);
  return code;
}

const ADVENTURES: readonly Adventure[] = ["familiar", "balanced", "adventurous"];
const POPULARITIES: readonly Popularity[] = ["hits", "any", "obscure"];
const PERSO_ARABIC = /[\u0600-\u06FF]/;

function decadeStart(value: number): number {
  if (!Number.isInteger(value) || value % 10 !== 0 || value < 1900 || value > 2020) {
    throw new RangeError(`Expected the first year of a decade between 1900 and 2020, got ${value}`);
  }
  return value;
}

/** Writing systems that narrow down what a song is sung in, with the languages each can be. */
const SCRIPT_LANGUAGES: readonly (readonly [RegExp, readonly string[]])[] = [
  [PERSO_ARABIC, ["fa", "ar"]],
  [/\p{Script=Hangul}/u, ["ko"]],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, ["ja"]],
  [/\p{Script=Han}/u, ["ja", "zh"]],
  [/\p{Script=Devanagari}/u, ["hi"]],
  [/\p{Script=Cyrillic}/u, ["ru", "uk"]],
  [/\p{Script=Greek}/u, ["el"]],
  [/\p{Script=Hebrew}/u, ["he"]],
  [/\p{Script=Thai}/u, ["th"]],
];

/**
 * Songs in a language the listener didn't pick are out. Most songs don't state one, so their
 * writing system stands in; Latin script could be any of many languages and stays.
 */
function languageAllowed(track: Track, languages: readonly string[]): boolean {
  if (track.language !== undefined) return languages.includes(track.language);
  const name = `${track.artist} ${track.title}`;
  // The first match decides: Japanese titles mix kana with Han.
  const script = SCRIPT_LANGUAGES.find(([pattern]) => pattern.test(name));
  return script === undefined || script[1].some((language) => languages.includes(language));
}

/** Trims and validates user input into the stored shape. */
function buildProfile(userId: UserId, input: ProfileInput): UserProfile {
  const country = input.country === undefined ? undefined : countryCode(input.country);
  return {
    userId,
    ...(input.age !== undefined ? { age: input.age } : {}),
    ...(input.sex !== undefined ? { sex: input.sex } : {}),
    ...(country !== undefined ? { country } : {}),
    regions: [...new Set((input.regions ?? []).map(countryCode))],
    genres: [...new Set(cleanList(input.genres).map((g) => g.toLowerCase()))],
    languages: cleanList(input.languages).map((l) => l.toLowerCase()),
    favoriteArtists: cleanList(input.favoriteArtists),
    favoriteTracks: (input.favoriteTracks ?? []).filter((t) => t.title.trim() !== "" && t.artist.trim() !== ""),
    avoidArtists: cleanList(input.avoidArtists),
    ...(input.adventure !== undefined && ADVENTURES.includes(input.adventure) ? { adventure: input.adventure } : {}),
    ...(input.strictLanguage === true ? { strictLanguage: true } : {}),
    ...(input.mutedTags !== undefined && input.mutedTags.length > 0
      ? { mutedTags: [...new Set(input.mutedTags.map(normalizeText).filter((tag) => tag !== ""))] }
      : {}),
    ...(input.decades !== undefined && input.decades.length > 0
      ? { decades: [...new Set(input.decades.map(decadeStart))].sort((a, b) => a - b) }
      : {}),
    ...(input.hideExplicit === true ? { hideExplicit: true } : {}),
    ...(input.hideGuesses === true ? { hideGuesses: true } : {}),
    ...(input.popularity !== undefined && input.popularity !== "any" && POPULARITIES.includes(input.popularity)
      ? { popularity: input.popularity }
      : {}),
    ...(input.proxyFeedback !== undefined ? { proxyFeedback: input.proxyFeedback } : {}),
  };
}

/** The result, or undefined if it takes longer than `ms`. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Moves songs so that the same artist is not heard twice in a row, where the list allows it. */
function apart<T>(items: readonly T[], artistOf: (item: T) => string): T[] {
  const out = [...items];
  for (let i = 1; i < out.length; i++) {
    const before = artistOf(out[i - 1]!);
    if (artistOf(out[i]!) !== before) continue;
    const swap = out.findIndex((item, j) => j > i && artistOf(item) !== before);
    if (swap > i) [out[i], out[swap]] = [out[swap]!, out[i]!];
  }
  return out;
}

/**
 * Orders a batch as an arc: it warms up on what is familiar, peaks on what is newest to the
 * listener, and cools down on familiar ground again. There is no tempo or energy data, so
 * familiarity (group, then popularity) stands in for it.
 */
function arc(songs: readonly Recommendation[]): Recommendation[] {
  const familiar = (song: Recommendation) => GROUPS.length - GROUPS.indexOf(song.group) + (song.track.popularity ?? 0.5) / 2;
  const sorted = [...songs].sort((a, b) => familiar(b) - familiar(a));
  const opening = sorted.filter((_, i) => i % 2 === 0);
  const closing = sorted.filter((_, i) => i % 2 === 1).reverse();
  return [...opening, ...closing];
}

/** Where each listener's learned artist spellings are kept, and how many. */
const ALIAS_SESSION = "artist-aliases";
const MAX_ALIAS_GROUPS = 300;
const MAX_ALIAS_GROUP = 20;

const GROUPS: readonly RecommendationGroup[] = ["favorite", "proxy", "wildcard"];

/**
 * Each group's share of a batch. Balanced is about half favorites, three eighths proxies and the
 * rest wildcards (4 / 3 / 1 of 8); familiar leans on favorites, adventurous on the other two.
 */
function quotas(count: number, adventure: Adventure = "balanced"): Record<RecommendationGroup, number> {
  const shares: Record<Adventure, { favorites: number; proxies: number }> = {
    familiar: { favorites: 0.75, proxies: 0.25 },
    balanced: { favorites: 0.5, proxies: 0.375 },
    adventurous: { favorites: 0.25, proxies: 0.375 },
  };
  const { favorites, proxies } = shares[adventure];
  const favorite = Math.ceil(count * favorites);
  const proxy = Math.min(Math.round(count * proxies), count - favorite);
  return { favorite, proxy, wildcard: count - favorite - proxy };
}

/** Orders picks so the groups alternate, taking from the group with most left and not repeating one. */
function interleave(picks: Record<RecommendationGroup, Recommendation[]>): Recommendation[] {
  const left = { favorite: [...picks.favorite], proxy: [...picks.proxy], wildcard: [...picks.wildcard] };
  const out: Recommendation[] = [];
  let last: RecommendationGroup | undefined;
  for (;;) {
    const next = GROUPS.filter((g) => left[g].length > 0).sort(
      (a, b) => left[b].length - left[a].length || Number(a === last) - Number(b === last),
    )[0];
    if (next === undefined) return out;
    out.push(left[next].shift()!);
    last = next;
  }
}

export class RecommendationEngine {
  readonly #registry: ProviderRegistry;
  readonly #store: UserStore;
  readonly #random: () => number;
  readonly #now: () => number;
  readonly #maxAliasLookups: number;
  readonly #aliasTimeoutMs: number;
  readonly #seenDays: number;
  readonly #tagTimeoutMs: number;
  #tagLookups = 0;
  /** Songs the sources had no tags for, so tapping them again doesn't ask again. */
  readonly #untagged = new Set<string>();

  constructor(options: EngineOptions) {
    this.#registry = options.registry;
    this.#store = options.store;
    this.#random = options.random ?? Math.random;
    this.#now = options.now ?? Date.now;
    this.#maxAliasLookups = options.maxAliasLookups ?? DEFAULT_MAX_ALIAS_LOOKUPS;
    this.#aliasTimeoutMs = options.aliasTimeoutMs ?? DEFAULT_ALIAS_TIMEOUT_MS;
    this.#tagTimeoutMs = options.tagTimeoutMs ?? DEFAULT_TAG_TIMEOUT_MS;
    this.#seenDays = options.seenDays ?? DEFAULT_SEEN_DAYS;
  }

  async createProfile(input: ProfileInput): Promise<UserProfile> {
    const profile = buildProfile(randomUUID(), input);
    await this.#store.createUser(profile);
    return profile;
  }

  /**
   * Checks a typed artist name against the catalogues. `exact` is the catalogue's
   * spelling of the same name; without it, `suggestions` are names that may have
   * been meant. Both are empty when nothing answers in time.
   */
  async matchArtist(name: string): Promise<{ readonly exact?: string; readonly suggestions: readonly string[] }> {
    const key = normalizeText(name);
    const { items: found } = await this.#registry.querySearchArtists(name, MAX_NAME_SUGGESTIONS, NAME_LOOKUP_MS);
    const exact = found.find((a) => normalizeText(a.name) === key)?.name;
    if (exact !== undefined) return { exact, suggestions: [] };
    // The typed name is a known alias (e.g. the Persian spelling): it is right as typed.
    if (found.some((a) => (a.aliases ?? []).some((alias) => normalizeText(alias) === key))) {
      return { exact: name, suggestions: [] };
    }
    const suggestions = [...new Map(found.map((a) => [normalizeText(a.name), a.name])).values()]
      .filter((suggestion) => normalizeText(suggestion) !== key)
      .slice(0, MAX_NAME_SUGGESTIONS);
    return { suggestions };
  }

  /** Replaces the fields given in `changes` and keeps the rest. */
  async updateProfile(userId: UserId, changes: ProfileInput): Promise<UserProfile> {
    const current = await this.#profile(userId);
    const profile = buildProfile(userId, { ...current, ...changes });
    await this.#store.updateProfile(profile);
    return profile;
  }

  async recommend(userId: UserId, options: RecommendOptions): Promise<RecommendResult> {
    const { count, calibration = false } = options;
    if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
      throw new RangeError(`count must be an integer between 1 and ${MAX_COUNT}, got ${count}`);
    }
    const seenDays = options.seenDays ?? this.#seenDays;
    if (!Number.isFinite(seenDays) || seenDays < 0) {
      throw new RangeError(`seenDays must be 0 or more, got ${seenDays}`);
    }
    const profile = await this.#profile(userId);
    const ratings = await this.#store.listRatings(userId);
    const remembered = await this.#rememberedAliases(userId);
    const { keyOf, failures: aliasFailures, learned } = await resolveArtistKeys(
      this.#registry,
      this.#tasteArtists(profile, ratings),
      { maxLookups: this.#maxAliasLookups, timeoutMs: this.#aliasTimeoutMs, known: remembered },
    );
    await this.#rememberAliases(userId, remembered, learned);
    const taste = buildTaste(profile, ratings, keyOf, this.#now());
    const { pool, proxySupport, failures: collectFailures } = await this.#collect(profile, ratings, taste, options.mood, calibration, options.like, options.chart, options.artist, options.occasion);
    const failures = [...aliasFailures, ...collectFailures];

    const avoided = new Set(profile.avoidArtists.map(keyOf));
    const known = new Set([...ratings.map((r) => r.songId), ...profile.favoriteTracks.map(songId)]);
    // A remix, live take or remaster of a song already rated or named is that song again.
    const workOf = (track: TrackRef) => `${keyOf(track.artist)}\u0000${workTitle(track.title)}`;
    const marked = [...(await this.#knownSongs(userId)), ...(options.like ? [options.like] : [])];
    const knownWorks = new Set([...ratings.map((r) => r.track), ...profile.favoriteTracks, ...marked].map(workOf));
    // Shown lately without a rating: kept out unless the batch would come up short.
    const seen = seenDays > 0 ? await this.#store.listSeenSongs(userId, this.#now() - seenDays * DAY_MS) : [];
    const seenIds = new Set(seen.map((song) => song.songId));
    const seenWorks = new Set(seen.map((song) => workOf(song.track)));
    const repeats = new Set<string>();

    const feedback = activeAnswers(profile.proxyFeedback?.answers ?? [], ratings);
    // Deezer songs often lack country and tags, so ask about the artists when an answer needs them.
    if ([...feedback.dislikes.keys()].some((id) => !id.startsWith("script:"))) {
      const items = [...pool.values()].filter((i) => i.sources.has("similar-artist") || i.sources.has("similar-track"));
      const enriched = await this.#withArtistInfo(items.map((i) => i.track));
      items.forEach((item, i) => (item.track = enriched[i]!));
    }

    const muted = new Set(profile.mutedTags ?? []);
    const pickedGenres = new Set((profile.genres ?? []).map(normalizeText));
    const scored: Recommendation[] = [];
    for (const item of pool.values()) {
      const id = songId(item.track);
      const artist = keyOf(item.track.artist);
      const liking = taste.artists.get(artist) ?? 0;
      if (known.has(id) || knownWorks.has(workOf(item.track)) || avoided.has(artist) || liking <= REJECTED_TASTE) continue;
      if (options.moodOnly && !item.sources.has("mood")) continue;
      if (options.artist !== undefined && artist !== keyOf(options.artist)) continue;
      if (options.emerging && !(item.track.popularity !== undefined && item.track.popularity < EMERGING_POPULARITY)) continue;
      const strict = profile.strictLanguage && profile.languages.length > 0 && options.chart === undefined;
      if (strict && !languageAllowed(item.track, profile.languages)) continue;
      if (profile.hideExplicit && item.track.explicit === true) continue;
      if (muted.size > 0 && item.track.tags.some((tag) => muted.has(normalizeText(tag)))) continue;
      // A song from a genre the listener picked is a new artist in their taste, not a random stab.
      const inPickedGenre =
        pickedGenres.size > 0 &&
        [...item.reasons.values()].some((r) => r.kind === "tag" && pickedGenres.has(normalizeText(r.tag)));
      const group: RecommendationGroup =
        liking > 0
          ? "favorite"
          : item.sources.has("similar-artist") || item.sources.has("similar-track") || inPickedGenre
            ? "proxy"
            : "wildcard";
      const score = scoreTrack(
        {
          track: item.track,
          sources: item.sources,
          providerWeight: item.providerWeight,
          inLocalChart: item.sources.has("country-chart"),
          group,
          proxySupport: group === "proxy" ? (proxySupport.get(artist) ?? 0) : 0,
        },
        taste,
        profile,
        this.#random(),
        new Date(this.#now()).getUTCFullYear(),
        feedback,
      );
      scored.push({ songId: id, track: item.track, group, score, reasons: [...item.reasons.values()] });
      if (seenIds.has(id) || seenWorks.has(workOf(item.track))) repeats.add(id);
    }
    // One version of each song: the plain title if there is one, else the best-scored version.
    const versions = new Map<string, Recommendation>();
    for (const song of scored) {
      const work = workOf(song.track);
      const other = versions.get(work);
      const better =
        other === undefined ||
        (isVersion(other.track.title) && !isVersion(song.track.title)) ||
        (isVersion(other.track.title) === isVersion(song.track.title) && song.score > other.score);
      if (better) versions.set(work, song);
    }
    scored.splice(0, scored.length, ...versions.values());
    scored.sort((a, b) => b.score - a.score);
    if (options.artist !== undefined) {
      // The essentials first, then the deep cuts; a song with no popularity reading goes last.
      const ordered = [...scored].sort((a, b) => (b.track.popularity ?? -1) - (a.track.popularity ?? -1) || b.score - a.score);
      const songs = ordered.slice(0, count);
      // No group: disliking one of these is not a complaint about new artists.
      await this.#store.saveSongs(userId, songs.map(({ songId, track }) => ({ songId, track: withoutPreview(track) })));
      return { songs, failures };
    }
    if (options.occasion !== undefined) {
      // The occasion decides what is on the deck; taste only orders it.
      const perArtist = new Map<string, number>();
      const songs = scored
        .filter((song) => {
          const artist = keyOf(song.track.artist);
          perArtist.set(artist, (perArtist.get(artist) ?? 0) + 1);
          return perArtist.get(artist)! <= MAX_PER_ARTIST;
        })
        .sort((a, b) => Number(repeats.has(a.songId)) - Number(repeats.has(b.songId)) || b.score - a.score)
        .slice(0, count);
      // No group: disliking one of these is not a complaint about new artists.
      await this.#store.saveSongs(userId, songs.map(({ songId, track }) => ({ songId, track: withoutPreview(track) })));
      return { songs: apart(songs, (song) => keyOf(song.track.artist)), failures };
    }
    if (options.albums) {
      // Best song first, so it stands for its album and the next ones become its mates.
      const albums = new Map<string, Recommendation[]>();
      for (const song of scored) {
        const { album, title } = song.track;
        if (album === undefined || normalizeText(album) === normalizeText(title)) continue;
        const key = `${keyOf(song.track.artist)}\u0000${normalizeText(album)}`;
        albums.set(key, [...(albums.get(key) ?? []), song]);
      }
      scored.splice(
        0,
        scored.length,
        ...[...albums.values()].map(([best, ...rest]) => ({ ...best!, albumMates: rest.slice(0, MAX_ALBUM_MATES) })),
      );
      scored.sort((a, b) => b.score - a.score);
    }

    // Fill each group's share first, then whatever is left over, best first.
    const perArtist = new Map<string, number>();
    const chosen = new Set<string>();
    const take = (song: Recommendation): boolean => {
      const artist = keyOf(song.track.artist);
      const used = perArtist.get(artist) ?? 0;
      if (chosen.has(song.songId) || used >= (calibration ? 1 : MAX_PER_ARTIST)) return false;
      perArtist.set(artist, used + 1);
      chosen.add(song.songId);
      return true;
    };
    // Calibration wants to learn, so it spreads wide whatever the listener set.
    const share = quotas(count, calibration ? "adventurous" : profile.adventure);
    const picks: Record<RecommendationGroup, Recommendation[]> = { favorite: [], proxy: [], wildcard: [] };
    const fresh = scored.filter((song) => !repeats.has(song.songId));
    const stale = scored.filter((song) => repeats.has(song.songId));
    for (const group of GROUPS) {
      for (const song of fresh) {
        if (picks[group].length >= share[group]) break;
        if (song.group === group && take(song)) picks[group].push(song);
      }
    }
    let picked = picks.favorite.length + picks.proxy.length + picks.wildcard.length;
    for (const song of [...fresh, ...stale]) {
      if (picked >= count) break;
      if (take(song)) {
        picks[song.group].push(song);
        picked++;
      }
    }
    const ordered = options.arc ? arc(interleave(picks)) : interleave(picks);
    const songs = apart(ordered, (song) => keyOf(song.track.artist));

    // Calibration songs get no group: disliking one is not a complaint about new artists.
    await this.#store.saveSongs(
      userId,
      songs.flatMap((song) => [song, ...(song.albumMates ?? [])]).map(({ songId, track, group }) =>
        calibration ? { songId, track: withoutPreview(track) } : { songId, track: withoutPreview(track), group },
      ),
    );
    return { songs, failures };
  }

  /**
   * Marks a song the listener was shown as one they know already, so it is not suggested again,
   * or takes the mark back. It says nothing about whether they like it.
   */
  async setKnown(userId: UserId, id: string, on: boolean): Promise<void> {
    const song = await this.#store.getSong(userId, id);
    if (song === undefined) throw new UnknownSongError(id);
    const { title, artist } = song.track;
    const others = (await this.#knownSongs(userId)).filter((s) => songId(s) !== songId(song.track));
    const next = on ? [...others, { title, artist }].slice(-MAX_KNOWN_SONGS) : others;
    await this.#store.saveSession(userId, KNOWN_SESSION, next);
  }

  async #knownSongs(userId: UserId): Promise<readonly TrackRef[]> {
    const saved = await this.#store.getSession(userId, KNOWN_SESSION);
    return Array.isArray(saved) ? (saved as TrackRef[]) : [];
  }

  async userLists(userId: UserId): Promise<readonly UserList[]> {
    const saved = await this.#store.getSession(userId, LISTS_SESSION);
    return Array.isArray(saved) ? (saved as UserList[]) : [];
  }

  /** The list of that name, made if there is none; undefined for an empty name or one list too many. */
  async createList(userId: UserId, name: string): Promise<UserList | undefined> {
    await this.#profile(userId);
    const wanted = name.trim().replace(/\s+/g, " ").slice(0, MAX_LIST_NAME);
    if (wanted === "") return undefined;
    const lists = await this.userLists(userId);
    const same = lists.find((list) => normalizeText(list.name) === normalizeText(wanted));
    if (same) return same;
    if (lists.length >= MAX_LISTS) return undefined;
    const list: UserList = { id: `${this.#now().toString(36)}${lists.length}`, name: wanted, songs: [] };
    await this.#store.saveSession(userId, LISTS_SESSION, [...lists, list]);
    return list;
  }

  /** Puts a song the listener was shown on one of their lists; undefined when the list is gone. */
  async addToList(userId: UserId, listId: string, id: string): Promise<"added" | "exists" | "full" | undefined> {
    const lists = await this.userLists(userId);
    const list = lists.find((l) => l.id === listId);
    if (list === undefined) return undefined;
    if (list.songs.some((s) => s.songId === id)) return "exists";
    if (list.songs.length >= MAX_LIST_SONGS) return "full";
    const song = await this.#store.getSong(userId, id);
    if (song === undefined) throw new UnknownSongError(id);
    const { title, artist } = song.track;
    const next = { ...list, songs: [...list.songs, { songId: id, title, artist }] };
    await this.#store.saveSession(userId, LISTS_SESSION, lists.map((l) => (l === list ? next : l)));
    return "added";
  }

  async removeFromList(userId: UserId, listId: string, id: string): Promise<void> {
    const lists = await this.userLists(userId);
    const next = lists.map((l) => (l.id === listId ? { ...l, songs: l.songs.filter((s) => s.songId !== id) } : l));
    await this.#store.saveSession(userId, LISTS_SESSION, next);
  }

  async deleteList(userId: UserId, listId: string): Promise<void> {
    const lists = await this.userLists(userId);
    await this.#store.saveSession(userId, LISTS_SESSION, lists.filter((l) => l.id !== listId));
  }

  /** One listener's likings, without the guilty pleasures: those are theirs alone. */
  async #sharedTaste(userId: UserId): Promise<SharedTaste> {
    const profile = await this.#profile(userId);
    const all = await this.#store.listRatings(userId);
    const ratings = all.filter((r) => !r.guilty);
    const remembered = await this.#rememberedAliases(userId);
    const { keyOf } = await resolveArtistKeys(this.#registry, this.#tasteArtists(profile, ratings), {
      maxLookups: 0,
      timeoutMs: this.#aliasTimeoutMs,
      known: remembered,
    });
    const names = new Map<string, string>();
    for (const name of [...profile.favoriteArtists, ...profile.favoriteTracks.map((t) => t.artist), ...ratings.map((r) => r.track.artist)]) {
      if (!names.has(keyOf(name))) names.set(keyOf(name), name);
    }
    return { profile, all, taste: buildTaste(profile, ratings, keyOf, this.#now()), keyOf, names };
  }

  /** How alike two listeners are; undefined while either likes nothing yet. */
  async compatibility(userId: UserId, otherId: UserId): Promise<Compatibility | undefined> {
    const [mine, theirs] = await Promise.all([this.#sharedTaste(userId), this.#sharedTaste(otherId)]);
    const match = matchTastes(mine.taste, theirs.taste);
    return (
      match && {
        score: match.score,
        artists: match.artists.slice(0, SHARED_SHOWN).map((key) => mine.names.get(key) ?? key),
        tags: match.tags.slice(0, SHARED_SHOWN),
      }
    );
  }

  /**
   * A deck for `userId` drawn from both listeners' favorite artists: the shared ones first, then
   * turn and turn about. It skips what `userId` already knows and what either never wants.
   */
  async blend(userId: UserId, otherId: UserId, count: number): Promise<RecommendResult> {
    const [mine, theirs] = await Promise.all([this.#sharedTaste(userId), this.#sharedTaste(otherId)]);
    const keyOf = mine.keyOf;
    const top = (side: typeof mine) =>
      [...side.names]
        .filter(([key]) => (side.taste.artists.get(key) ?? 0) > 0)
        .sort(([a], [b]) => (side.taste.artists.get(b) ?? 0) - (side.taste.artists.get(a) ?? 0))
        .map(([, name]) => name);
    const own = top(mine);
    const other = top(theirs);
    const ownKeys = new Set(own.map(keyOf));
    const otherKeys = new Set(other.map(keyOf));
    const seeds = new Map<string, { name: string; from: "you" | "friend" | "both" }>();
    const seed = (name: string, from: "you" | "friend" | "both") => {
      if (!seeds.has(keyOf(name))) seeds.set(keyOf(name), { name, from });
    };
    for (const name of own.filter((n) => otherKeys.has(keyOf(n))).slice(0, BLEND_ARTISTS)) seed(name, "both");
    const onlyOwn = own.filter((n) => !otherKeys.has(keyOf(n))).slice(0, BLEND_ARTISTS);
    const onlyOther = other.filter((n) => !ownKeys.has(keyOf(n))).slice(0, BLEND_ARTISTS);
    for (let i = 0; i < BLEND_ARTISTS; i++) {
      if (onlyOwn[i] !== undefined) seed(onlyOwn[i]!, "you");
      if (onlyOther[i] !== undefined) seed(onlyOther[i]!, "friend");
    }

    return this.#fromArtists(mine, theirs, [...seeds].map(([key, { name, from }]) => ({ key, name, reason: { kind: "blend" as const, from } })), count);
  }

  /**
   * A present for `userId`: songs by their own favorite artists, or with `fromId`, by the
   * sender's. It is built for the receiver, so the sender never sees what is in it.
   */
  async gift(userId: UserId, count: number, fromId?: UserId): Promise<RecommendResult> {
    const mine = await this.#sharedTaste(userId);
    const source = fromId === undefined ? mine : await this.#sharedTaste(fromId);
    const reason = { kind: "gift", from: fromId === undefined ? "you" : "friend" } as const;
    const seeds = [...source.names]
      .filter(([key]) => (source.taste.artists.get(key) ?? 0) > 0)
      .sort(([a], [b]) => (source.taste.artists.get(b) ?? 0) - (source.taste.artists.get(a) ?? 0))
      .slice(0, GIFT_ARTISTS)
      .map(([, name]) => ({ key: mine.keyOf(name), name, reason }));
    return this.#fromArtists(mine, source, seeds, count);
  }

  /** Songs for `mine` from the seed artists, one each in turn, skipping what either side rules out. */
  async #fromArtists(
    mine: SharedTaste,
    theirs: typeof mine,
    seeds: readonly { key: string; name: string; reason: RecommendationReason }[],
    count: number,
  ): Promise<RecommendResult> {
    const userId = mine.profile.userId;
    const keyOf = mine.keyOf;
    const workOf = (track: TrackRef) => `${keyOf(track.artist)}\u0000${workTitle(track.title)}`;
    const known = new Set(
      [...mine.all.map((r) => r.track), ...mine.profile.favoriteTracks, ...(await this.#knownSongs(userId))].map(workOf),
    );
    const avoided = new Set([...mine.profile.avoidArtists, ...theirs.profile.avoidArtists].map(keyOf));
    const seen = this.#seenDays > 0 ? await this.#store.listSeenSongs(userId, this.#now() - this.#seenDays * DAY_MS) : [];
    const seenWorks = new Set(seen.map((s) => workOf(s.track)));
    const hideExplicit = mine.profile.hideExplicit || theirs.profile.hideExplicit;

    const failures: ProviderFailure[] = [];
    const perSeed = await Promise.all(
      seeds.filter(({ key }) => !avoided.has(key)).map(async ({ name, reason }) => {
        const result = await this.#registry.queryTracks("artistTopTracks", name, PER_SOURCE_LIMIT);
        failures.push(...result.failures);
        const songs = result.candidates
          .map((c) => c.track)
          .filter((track) => !known.has(workOf(track)) && !avoided.has(keyOf(track.artist)))
          .filter((track) => !(hideExplicit && track.explicit === true))
          .filter((track) => !(mine.profile.strictLanguage && mine.profile.languages.length > 0 && !languageAllowed(track, mine.profile.languages)))
          .sort((a, b) => Number(seenWorks.has(workOf(a))) - Number(seenWorks.has(workOf(b))));
        return songs.map((track) => ({ track, reason }));
      }),
    );
    const chosen = new Map<string, Recommendation>();
    const works = new Set<string>();
    for (let round = 0; round < BLEND_PER_ARTIST; round++) {
      for (const songs of perSeed) {
        if (chosen.size >= count) break;
        const next = songs.find((s) => !works.has(workOf(s.track)));
        if (!next) continue;
        works.add(workOf(next.track));
        const id = songId(next.track);
        chosen.set(id, { songId: id, track: next.track, group: "favorite", score: 0, reasons: [next.reason] });
      }
    }
    const songs = apart([...chosen.values()], (song) => keyOf(song.track.artist));
    // No group: these are not new-artist suggestions to complain about.
    await this.#store.saveSongs(userId, songs.map(({ songId, track }) => ({ songId, track: withoutPreview(track) })));
    return { songs, failures };
  }

  /**
   * A fresh preview link for a song the listener was shown. Links expire within
   * minutes, so none is kept: the one on a track only says a preview exists.
   */
  async previewFor(userId: UserId, id: string): Promise<{ url: string; title: string; artist: string } | undefined> {
    const song = await this.#store.getSong(userId, id);
    if (song === undefined) throw new UnknownSongError(id);
    const url = await this.#registry.queryPreview(song.track);
    return url === undefined ? undefined : { url, title: song.track.title, artist: song.track.artist };
  }

  async recordRating(userId: UserId, id: string, value: RatingValue): Promise<void> {
    if (!Number.isInteger(value) || value < 1 || value > 5) {
      throw new RangeError(`rating must be an integer between 1 and 5, got ${value}`);
    }
    const [, song] = await Promise.all([this.#profile(userId), this.#store.getSong(userId, id)]);
    if (song === undefined) throw new UnknownSongError(id);

    let track = withoutPreview(song.track);
    if (track.tags.length === 0) {
      // Tags are what let one rating influence other artists. Best effort.
      const tags = await this.#tagsFor(track);
      if (tags.length > 0) track = { ...track, tags };
    }
    await this.#store.saveRating(userId, {
      songId: id,
      track,
      value,
      ratedAt: this.#now(),
      ...(song.group !== undefined ? { group: song.group } : {}),
    });
  }

  /**
   * Whether the listener should be asked about songs new to them that they
   * rated 1 or 2 since they were last asked. When those songs share a trait that
   * the ones they like mostly don't, it is named, for a single yes or no.
   */
  async proxyFeedback(userId: UserId): Promise<ProxyFeedbackState> {
    const profile = await this.#profile(userId);
    const since = profile.proxyFeedback?.askedAt;
    const recent = await this.#store.listRatings(userId, { group: "proxy", ...(since !== undefined ? { after: since } : {}) });
    const lows = recent
      .filter((r) => r.value <= 2 && !r.onlySong && !r.guilty)
      .sort((a, b) => b.ratedAt - a.ratedAt)
      .slice(0, FEEDBACK_MAX_LOWS);
    if (lows.length < FEEDBACK_MIN_LOWS) return { due: false, lows: [] };

    const ratings = await this.#store.listRatings(userId);
    const liked: Track[] = [
      ...ratings.filter((r) => r.value >= 4).sort((a, b) => b.ratedAt - a.ratedAt).map((r) => r.track),
      ...profile.favoriteTracks.map((t) => ({ ...t, tags: [], externalIds: {} })),
      ...profile.favoriteArtists.map((artist) => ({ artist, title: "", tags: [], externalIds: {} })),
    ].slice(0, MAX_GOOD_EXAMPLES);
    const enriched = await this.#withArtistInfo([...lows.map((r) => r.track), ...liked]);
    const skip = new Set(activeAnswers(profile.proxyFeedback?.answers ?? [], ratings).answered);
    // A genre they picked themselves is not something to talk them out of.
    for (const genre of profile.genres ?? []) skip.add(`tag:${normalizeText(genre)}`);
    const trait = sharedTrait(enriched.slice(0, lows.length), enriched.slice(lows.length), skip);
    return {
      due: true,
      lows: lows.map(({ songId, value }, i) => {
        const track = enriched[i]!;
        const kinds = new Set(traitsOf(track).map((t) => t.kind));
        const problems: SongProblem[] = ["singer"];
        if (kinds.has("tag")) problems.push("style");
        if (kinds.has("script")) problems.push("language");
        problems.push("song");
        return { songId, track, value, problems };
      }),
      ...(trait !== undefined ? { trait } : {}),
    };
  }

  /** Records that the question was shown, so these ratings are not asked about again. */
  async askedProxyQuestion(userId: UserId, question: ProxyQuestion): Promise<void> {
    await this.#saveFeedback(userId, { pending: question, asked: true });
  }

  /** Yes or no to the shared trait. A no leaves the songs to be answered one by one. */
  async answerProxyTrait(userId: UserId, agreed: boolean): Promise<void> {
    const pending = (await this.#profile(userId)).proxyFeedback?.pending;
    if (pending?.trait === undefined) return;
    await this.#saveFeedback(userId, {
      answers: [{ trait: pending.trait, agreed, at: this.#now() }],
      pending: agreed ? undefined : { songIds: pending.songIds },
    });
  }

  /** What was wrong with one of the songs asked about. Ignored if it isn't waiting for an answer. */
  async answerProxySong(userId: UserId, id: string, problem: SongProblem): Promise<void> {
    const profile = await this.#profile(userId);
    const pending = profile.proxyFeedback?.pending;
    if (!pending?.songIds.includes(id)) return;
    const rating = (await this.#store.listRatings(userId)).find((r) => r.songId === id);
    if (rating === undefined) return;
    const answers: ProxyAnswer[] = [];
    if (problem === "singer") {
      await this.updateProfile(userId, { avoidArtists: [...new Set([...profile.avoidArtists, rating.track.artist])] });
    } else if (problem === "song") {
      await this.#store.saveRating(userId, { ...rating, onlySong: true });
    } else {
      const [track] = await this.#withArtistInfo([rating.track]);
      const picked = new Set((profile.genres ?? []).map(normalizeText));
      const traits = traitsOf(track!);
      const wrong =
        problem === "language"
          ? traits.filter((t) => t.kind === "script")
          : traits.filter((t) => t.kind === "tag" && !picked.has(t.value)).slice(0, MAX_STYLE_TAGS);
      answers.push(...wrong.map((trait) => ({ trait, agreed: true, at: this.#now() })));
    }
    const songIds = pending.songIds.filter((songId) => songId !== id);
    await this.#saveFeedback(userId, { answers, pending: songIds.length > 0 ? { songIds } : undefined });
  }

  /** Drops the waiting question. */
  async skipProxyQuestion(userId: UserId): Promise<void> {
    await this.#saveFeedback(userId, { pending: undefined });
  }

  /** The listener's answer in their own words. Phrases it recognizes change the ranking for a while. */
  async noteProxyFeedback(userId: UserId, note: string): Promise<void> {
    const words = note.trim().slice(0, MAX_NOTE_LENGTH);
    if (words === "") return;
    const at = this.#now();
    const answers = NOTE_PATTERNS.filter(([, p]) => p.test(words)).map(([complaint]) => ({ complaint, at }));
    await this.#saveFeedback(userId, { answers, note: words });
  }

  /** `pending` is replaced only when given; only `asked` starts a new window of ratings. */
  async #saveFeedback(
    userId: UserId,
    change: {
      readonly pending?: ProxyQuestion | undefined;
      readonly asked?: boolean;
      readonly answers?: readonly ProxyAnswer[];
      readonly note?: string;
    },
  ): Promise<void> {
    const old = (await this.#profile(userId)).proxyFeedback;
    const answers = [...(old?.answers ?? []), ...(change.answers ?? [])].slice(-MAX_ANSWERS);
    const note = change.note ?? old?.note;
    const pending = "pending" in change ? change.pending : old?.pending;
    await this.updateProfile(userId, {
      proxyFeedback: {
        askedAt: change.asked ? this.#now() : (old?.askedAt ?? 0),
        answers,
        ...(pending !== undefined ? { pending } : {}),
        ...(note !== undefined ? { note } : {}),
      },
    });
  }

  /** Up to five tags for a song, or none when the lookup is skipped, slow or finds nothing. */
  async #tagsFor(track: Track): Promise<string[]> {
    const key = songId(track);
    if (this.#untagged.has(key) || this.#tagLookups >= MAX_TAG_LOOKUPS) return [];
    this.#tagLookups++;
    const lookup = this.#registry.queryTags(track).then(
      ({ items }) => items.slice(0, 5),
      () => [] as string[],
    );
    void lookup.finally(() => this.#tagLookups--);
    const tags = await within(lookup, this.#tagTimeoutMs);
    if (tags !== undefined && tags.length === 0) {
      if (this.#untagged.size >= MAX_REMEMBERED_UNTAGGED) this.#untagged.clear();
      this.#untagged.add(key);
    }
    return tags ?? [];
  }

  /** Fills in missing country and tags from what is known about each artist. Slow sources are skipped. */
  async #withArtistInfo(tracks: readonly Track[]): Promise<Track[]> {
    const lookups = new Map<string, ReturnType<ProviderRegistry["queryArtistInfo"]>>();
    return Promise.all(
      tracks.map(async (track) => {
        const key = normalizeText(track.artist);
        let lookup = lookups.get(key);
        if (lookup === undefined) lookups.set(key, (lookup = this.#registry.queryArtistInfo(track.artist)));
        const info = (await within(lookup, this.#aliasTimeoutMs))?.info;
        if (info === undefined) return track;
        const country = track.country ?? info.country;
        const tags = track.tags.length > 0 ? track.tags : info.tags.slice(0, 5);
        return { ...track, tags, ...(country !== undefined ? { country } : {}) };
      }),
    );
  }

  /** Songs the listener likes: the ones they named, then those rated 4 or 5, newest first. */
  /** Songs matching typed words, for sharing; needs no profile and stores nothing. */
  async searchSongs(query: string, limit: number): Promise<readonly Track[]> {
    const { candidates } = await this.#registry.queryTracks("search", query, limit);
    return candidates.slice(0, limit).map((candidate) => candidate.track);
  }

  async likedSongs(userId: UserId): Promise<readonly LikedSong[]> {
    const profile = await this.#profile(userId);
    const songs = new Map<string, LikedSong>();
    for (const track of profile.favoriteTracks) songs.set(songId(track), { songId: songId(track), track });
    const rated = (await this.#store.listRatings(userId)).filter((r) => r.value >= 4);
    for (const r of [...rated].sort((a, b) => b.ratedAt - a.ratedAt)) {
      if (!songs.has(r.songId)) songs.set(r.songId, { songId: r.songId, track: r.track });
    }
    return [...songs.values()];
  }

  /** The liked songs sorted three ways, from ratings and the songs the listener named. */
  async collections(userId: UserId): Promise<Collections> {
    const profile = await this.#profile(userId);
    const ratings = await this.#store.listRatings(userId);
    const liked = ratings.filter((r) => r.value >= 4).sort((a, b) => b.ratedAt - a.ratedAt);
    const song = ({ songId: id, track }: StoredRating): LikedSong => ({ songId: id, track });
    const rated = new Set(ratings.map((r) => r.songId));
    return {
      newArtists: liked.filter((r) => r.group === "proxy").map(song),
      unrated: profile.favoriteTracks.map((track) => ({ songId: songId(track), track })).filter((s) => !rated.has(s.songId)),
      gems: liked.filter((r) => r.track.popularity !== undefined && r.track.popularity < GEM_POPULARITY).map(song),
    };
  }

  /**
   * Songs rated 4 or 5 to hear again, one per artist, picked at random. Songs rated more than
   * a week ago come first; the rest only fill in. No data source is asked: ratings keep the song.
   */
  async rediscover(userId: UserId, count: number): Promise<readonly Recommendation[]> {
    await this.#profile(userId);
    const liked = (await this.#store.listRatings(userId)).filter((r) => r.value >= 4);
    const cutoff = this.#now() - REDISCOVER_AFTER_MS;
    const shuffled = (list: readonly StoredRating[]) => {
      const copy = [...list];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(this.#random() * (i + 1));
        [copy[i], copy[j]] = [copy[j]!, copy[i]!];
      }
      return copy;
    };
    const artists = new Set<string>();
    const picked: Recommendation[] = [];
    for (const r of [...shuffled(liked.filter((x) => x.ratedAt <= cutoff)), ...shuffled(liked.filter((x) => x.ratedAt > cutoff))]) {
      if (picked.length >= count) break;
      const key = normalizeText(r.track.artist);
      if (artists.has(key)) continue;
      artists.add(key);
      // Saved tracks carry no link; a Deezer id means one can be fetched when asked for.
      const track = r.track.externalIds.deezer === undefined ? r.track : { ...r.track, previewUrl: PREVIEW_ON_TAP };
      picked.push({ songId: r.songId, track, group: "favorite", score: 0, reasons: [] });
    }
    // Rating one of them again needs the song to be known.
    await this.#store.saveSongs(userId, picked.map(({ songId, track }) => ({ songId, track: withoutPreview(track) })));
    return picked;
  }

  /**
   * How wide the listener's taste is, from the songs they rated 4 or 5: the spread of their
   * styles (70%) and of their artists (30%), 0 for one narrow groove to 100 for everything.
   * Undefined until there are enough liked songs with styles to say.
   */
  /**
   * What the listener liked in the last 30 days. Guilty pleasures are left out, since the
   * summary is meant to be shown around. Undefined until there are enough ratings.
   */
  async monthly(userId: UserId): Promise<MonthlySummary | undefined> {
    const profile = await this.#profile(userId);
    const since = this.#now() - MONTH_DAYS * DAY_MS;
    const all = (await this.#store.listRatings(userId)).filter((r) => !r.guilty);
    const recent = all.filter((r) => r.ratedAt > since);
    if (recent.length < MIN_MONTH_RATINGS) return undefined;
    const liked = recent.filter((r) => r.value >= 4).sort((a, b) => b.value - a.value || b.ratedAt - a.ratedAt);
    const count = (names: readonly (readonly string[])[]) => {
      const found = new Map<string, { name: string; songs: number }>();
      for (const own of names) {
        for (const [key, name] of new Map(own.map((n) => [normalizeText(n), n]))) {
          if (key === "") continue;
          const old = found.get(key);
          found.set(key, { name: old?.name ?? name, songs: (old?.songs ?? 0) + 1 });
        }
      }
      return [...found.values()].sort((a, b) => b.songs - a.songs);
    };
    const artists = count(liked.map((r) => [r.track.artist]));
    const known = new Set(
      [...profile.favoriteArtists, ...all.filter((r) => r.ratedAt <= since).map((r) => r.track.artist)].map(normalizeText),
    );
    return {
      rated: recent.length,
      liked: liked.length,
      newArtists: artists.filter((a) => !known.has(normalizeText(a.name))).length,
      artists: artists.slice(0, 5),
      styles: count(liked.map((r) => r.track.tags))
        .slice(0, 3)
        .map((s) => s.name),
      songs: liked.slice(0, 4).map((r) => r.track),
    };
  }

  /**
   * Albums, singles and EPs released since `since` (epoch milliseconds, whole days in UTC) by the
   * listener's favorite artists, then by the artists their ratings show they like (at most 20
   * artists, avoided ones never). Releases dated in the future are left out. Nothing is stored:
   * the caller remembers what it has already told the listener.
   */
  async newReleases(userId: UserId, since: number): Promise<NewReleases> {
    const profile = await this.#profile(userId);
    const avoided = new Set(profile.avoidArtists.map(normalizeText));
    const names = new Map<string, string>();
    for (const name of [...profile.favoriteArtists, ...(await this.inferredTaste(userId, MAX_RELEASE_ARTISTS)).artists.map((a) => a.name)]) {
      const key = normalizeText(name);
      if (key !== "" && !avoided.has(key) && !names.has(key)) names.set(key, name);
    }
    const artists = [...names.values()].slice(0, MAX_RELEASE_ARTISTS);
    const from = new Date(since).toISOString().slice(0, 10);
    const until = new Date(this.#now()).toISOString().slice(0, 10);
    const found = new Map<string, Release>();
    let failed = 0;
    for (let i = 0; i < artists.length; i += RELEASE_LOOKUPS_AT_ONCE) {
      const results = await Promise.all(
        artists.slice(i, i + RELEASE_LOOKUPS_AT_ONCE).map((artist) => this.#registry.queryArtistReleases(artist, RELEASES_PER_ARTIST)),
      );
      for (const result of results) {
        // A lookup that every source failed counts as failed; one source out of several doesn't.
        if (result.items.length === 0 && result.failures.length > 0) failed++;
        for (const release of result.items) {
          if (release.releasedOn < from || release.releasedOn > until) continue;
          if (profile.hideExplicit && release.explicit) continue;
          const key = releaseKey(release);
          if (!found.has(key)) found.set(key, release);
        }
      }
    }
    return { releases: [...found.values()].sort((a, b) => b.releasedOn.localeCompare(a.releasedOn)), failed };
  }

  /**
   * Other artists' recordings of a song the listener was shown: confirmed covers first, and within
   * each group the ones that cross between Persian and Latin script. Avoided artists are left out.
   */
  async versionsOf(userId: UserId, id: string): Promise<SongVersions> {
    const [profile, song] = await Promise.all([this.#profile(userId), this.#store.getSong(userId, id)]);
    if (song === undefined) throw new UnknownSongError(id);
    const avoided = new Set(profile.avoidArtists.map(normalizeText));
    const script = isPersianScript(song.track);
    const { items, failures } = await this.#registry.queryTrackVersions(song.track, MAX_VERSIONS);
    const versions = items
      .filter((v) => !avoided.has(normalizeText(v.track.artist)) && !(profile.hideExplicit && v.track.explicit))
      .map((v) => ({ ...v, crosses: isPersianScript(v.track) !== script }))
      .sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || Number(b.crosses) - Number(a.crosses))
      .slice(0, MAX_VERSIONS);
    return { original: song.track, versions, failed: items.length === 0 && failures.length > 0 };
  }

  /** The words of a song the listener was shown, fetched now and never kept. */
  async lyricsOf(userId: UserId, id: string): Promise<SongLyrics> {
    const song = await this.#store.getSong(userId, id);
    if (song === undefined) throw new UnknownSongError(id);
    const { lyrics, failed } = await this.#registry.queryLyrics(song.track);
    return { track: song.track, lyrics, failed };
  }

  async setReleaseAlerts(userId: UserId, on: boolean): Promise<void> {
    await this.#profile(userId);
    if (on) await this.#store.startReleaseAlerts(userId, this.#now());
    else await this.#store.stopReleaseAlerts(userId);
  }

  async releaseAlertsOn(userId: UserId): Promise<boolean> {
    return (await this.#store.getReleaseAlerts(userId)) !== undefined;
  }

  /** Listeners with alerts on who have not been looked at for a day, longest waiting first. */
  async dueReleaseAlerts(limit: number): Promise<readonly UserId[]> {
    return this.#store.listDueReleaseAlerts(this.#now() - RELEASE_CHECK_MS, limit);
  }

  /**
   * Releases this listener has not been told about, newest first; none when alerts are off. Pass
   * the ones that reached them to `markAnnounced`, or they come back with the next check.
   */
  async checkReleaseAlerts(userId: UserId): Promise<readonly Release[]> {
    const alerts = await this.#store.getReleaseAlerts(userId);
    if (!alerts) return [];
    const now = this.#now();
    // Noted first, so a lookup that keeps failing can't hold up everyone behind it.
    await this.#store.updateReleaseAlerts(userId, { checkedAt: now });
    const { releases } = await this.newReleases(userId, Math.max(alerts.since, now - RELEASE_LOOKBACK_MS));
    const announced = new Set(alerts.announced);
    return releases.filter((release) => !announced.has(releaseKey(release)));
  }

  async markAnnounced(userId: UserId, releases: readonly Release[]): Promise<void> {
    const alerts = await this.#store.getReleaseAlerts(userId);
    if (!alerts || releases.length === 0) return;
    const announced = [...new Set([...alerts.announced, ...releases.map(releaseKey)])].slice(-MAX_ANNOUNCED);
    await this.#store.updateReleaseAlerts(userId, { announced });
  }

  async tasteBreadth(userId: UserId): Promise<TasteBreadth | undefined> {
    await this.#profile(userId);
    const liked = (await this.#store.listRatings(userId)).filter((r) => r.value >= 4);
    const tagged = liked.filter((r) => r.track.tags.length > 0);
    if (tagged.length < MIN_BREADTH_SONGS) return undefined;
    const tags = new Map<string, { name: string; songs: number }>();
    for (const r of tagged) {
      const seen = new Set<string>();
      for (const name of r.track.tags) {
        const key = normalizeText(name);
        if (key === "" || seen.has(key)) continue;
        seen.add(key);
        const old = tags.get(key);
        tags.set(key, { name: old?.name ?? name, songs: (old?.songs ?? 0) + 1 });
      }
    }
    const mentions = [...tags.values()].reduce((sum, tag) => sum + tag.songs, 0);
    if (mentions === 0) return undefined;
    const entropy = -[...tags.values()].reduce((sum, { songs }) => sum + (songs / mentions) * Math.log(songs / mentions), 0);
    const styles = Math.exp(entropy);
    const artists = new Set(liked.map((r) => normalizeText(r.track.artist))).size;
    const score = Math.round(100 * (0.7 * (Math.min(styles, BREADTH_FULL_STYLES) / BREADTH_FULL_STYLES) + 0.3 * (artists / liked.length)));
    const top = [...tags.values()].sort((a, b) => b.songs - a.songs)[0]!;
    // Tags like "jazz fusion" count as already knowing jazz.
    const untried = CHALLENGE_STYLES.filter((style) => ![...tags.keys()].some((tag) => tag.includes(normalizeText(style))));
    const challenge = untried[Math.floor(this.#random() * untried.length)];
    return {
      score,
      styles: Math.round(styles),
      artists,
      top: { name: top.name, share: Math.round((100 * top.songs) / tagged.length) },
      ...(challenge !== undefined ? { challenge } : {}),
    };
  }

  /**
   * The stars the bot expects each song to get, from what the listener rated before: their
   * artist and style ratings. Songs it has nothing to go on for are left out, and so is
   * everything while there are fewer than a handful of ratings.
   */
  async guessRatings(userId: UserId, ids: readonly string[]): Promise<Map<string, RatingValue>> {
    const profile = await this.#profile(userId);
    const ratings = await this.#store.listRatings(userId);
    const guesses = new Map<string, RatingValue>();
    if (ratings.length < MIN_GUESS_HISTORY) return guesses;
    const taste = buildTaste(profile, ratings, undefined, this.#now());
    for (const id of ids) {
      const song = await this.#store.getSong(userId, id);
      if (song === undefined) continue;
      const known = song.track.tags.map((tag) => taste.tags.get(normalizeText(tag))).filter((v): v is number => v !== undefined);
      const artist = taste.artists.get(taste.artistKey(song.track.artist));
      const parts: [number, number][] = [];
      if (artist !== undefined) parts.push([0.6, Math.tanh(artist)]);
      if (known.length > 0) parts.push([0.4, known.reduce((sum, v) => sum + Math.tanh(v), 0) / known.length]);
      if (parts.length === 0) continue;
      const weight = parts.reduce((sum, [w]) => sum + w, 0);
      const mood = parts.reduce((sum, [w, v]) => sum + w * v, 0) / weight;
      guesses.set(id, Math.min(5, Math.max(1, Math.round(3 + 2 * mood))) as RatingValue);
    }
    return guesses;
  }

  /** Adds one guess and the rating that followed to the listener's running tally, and returns it. */
  async scoreGuess(userId: UserId, guess: RatingValue, value: RatingValue): Promise<GuessStats> {
    await this.#profile(userId);
    const old = (await this.#store.getSession(userId, GUESS_SESSION)) as Partial<GuessStats> | undefined;
    const miss = Math.abs(guess - value);
    const stats: GuessStats = {
      total: (old?.total ?? 0) + 1,
      exact: (old?.exact ?? 0) + (miss === 0 ? 1 : 0),
      close: (old?.close ?? 0) + (miss <= 1 ? 1 : 0),
    };
    await this.#store.saveSession(userId, GUESS_SESSION, stats);
    return stats;
  }

  /** Takes a song off the liked list. A 4 or 5 rating becomes neutral, so the song isn't suggested again. */
  async unlikeSong(userId: UserId, id: string): Promise<void> {
    const profile = await this.#profile(userId);
    const kept = profile.favoriteTracks.filter((t) => songId(t) !== id);
    if (kept.length !== profile.favoriteTracks.length) await this.updateProfile(userId, { favoriteTracks: kept });
    const rating = (await this.#store.listRatings(userId)).find((r) => r.songId === id && r.value >= 4);
    if (rating !== undefined) await this.#store.saveRating(userId, { ...rating, value: 3 });
  }

  /**
   * Marks a rated song as a guilty pleasure, or takes the mark off. The song stays liked and on
   * the lists, but no longer counts towards taste. Returns the new state, or undefined when the
   * song is not rated.
   */
  async setGuilty(userId: UserId, id: string, guilty: boolean): Promise<boolean | undefined> {
    const rating = (await this.#store.listRatings(userId)).find((r) => r.songId === id);
    if (rating === undefined) return undefined;
    const { guilty: _old, ...rest } = rating;
    await this.#store.saveRating(userId, guilty ? { ...rest, guilty: true } : rest);
    return guilty;
  }

  /**
   * Takes an artist off the avoid list. Their 1 and 2 star ratings stop counting against them,
   * since a low rating alone would keep them hidden. Returns the updated profile.
   */
  async unavoidArtist(userId: UserId, name: string): Promise<UserProfile> {
    const profile = await this.#profile(userId);
    const key = normalizeText(name);
    const kept = profile.avoidArtists.filter((artist) => normalizeText(artist) !== key);
    const updated = kept.length === profile.avoidArtists.length ? profile : await this.updateProfile(userId, { avoidArtists: kept });
    await this.#setAside(userId, name, true);
    return updated;
  }

  /** What the ratings say the listener likes and dislikes, strongest first. One-off ratings don't count. */
  async inferredTaste(userId: UserId, limit = 8): Promise<InferredTaste> {
    const profile = await this.#profile(userId);
    const artists = new Map<string, InferredItem>();
    const tags = new Map<string, InferredItem>();
    const add = (map: Map<string, InferredItem>, name: string, amount: number) => {
      const key = normalizeText(name);
      if (key === "") return;
      const old = map.get(key);
      map.set(key, { name: old?.name ?? name, weight: (old?.weight ?? 0) + amount });
    };
    for (const { track, value, onlySong, guilty } of await this.#store.listRatings(userId)) {
      if (onlySong || guilty) continue;
      add(artists, track.artist, (value - 3) / 2);
      for (const tag of track.tags) add(tags, tag, (value - 3) / 2);
    }
    const known = (names: readonly string[]) => new Set(names.map(normalizeText));
    const left = (map: Map<string, InferredItem>, skip: ReadonlySet<string>) =>
      [...map].filter(([key, item]) => !skip.has(key) && item.weight !== 0).map(([, item]) => item);
    const people = left(artists, known([...profile.favoriteArtists, ...profile.avoidArtists]));
    return {
      artists: people.filter((i) => i.weight > 0).sort((a, b) => b.weight - a.weight).slice(0, limit),
      pushedDown: people.filter((i) => i.weight < 0).sort((a, b) => a.weight - b.weight).slice(0, limit),
      tags: left(tags, known([...(profile.genres ?? []), ...(profile.mutedTags ?? [])]))
        .filter((i) => i.weight > 0)
        .sort((a, b) => b.weight - a.weight)
        .slice(0, limit),
    };
  }

  /** Makes an inferred artist a favorite. */
  async pinArtist(userId: UserId, name: string): Promise<UserProfile> {
    const profile = await this.#profile(userId);
    if (profile.favoriteArtists.some((a) => normalizeText(a) === normalizeText(name))) return profile;
    return this.updateProfile(userId, { favoriteArtists: [...profile.favoriteArtists, name] });
  }

  /** Never suggests this artist again. */
  async avoidArtist(userId: UserId, name: string): Promise<UserProfile> {
    const profile = await this.#profile(userId);
    if (profile.avoidArtists.some((a) => normalizeText(a) === normalizeText(name))) return profile;
    return this.updateProfile(userId, { avoidArtists: [...profile.avoidArtists, name] });
  }

  /** Stops every rating of this artist from counting, so they are judged afresh. */
  async resetArtist(userId: UserId, name: string): Promise<void> {
    await this.#profile(userId);
    await this.#setAside(userId, name, false);
  }

  /** Makes an inferred style a picked genre. */
  async pinTag(userId: UserId, tag: string): Promise<UserProfile> {
    const profile = await this.#profile(userId);
    const key = normalizeText(tag);
    return this.updateProfile(userId, {
      genres: [...(profile.genres ?? []).filter((g) => normalizeText(g) !== key), tag],
      mutedTags: (profile.mutedTags ?? []).filter((t) => t !== key),
    });
  }

  /** Hides every song with this tag. */
  async muteTag(userId: UserId, tag: string): Promise<UserProfile> {
    const profile = await this.#profile(userId);
    const key = normalizeText(tag);
    return this.updateProfile(userId, {
      mutedTags: [...(profile.mutedTags ?? []), key],
      genres: (profile.genres ?? []).filter((g) => normalizeText(g) !== key),
    });
  }

  async unmuteTag(userId: UserId, tag: string): Promise<UserProfile> {
    const profile = await this.#profile(userId);
    const key = normalizeText(tag);
    return this.updateProfile(userId, { mutedTags: (profile.mutedTags ?? []).filter((t) => t !== key) });
  }

  async deleteUser(userId: UserId): Promise<void> {
    await this.#store.deleteUser(userId);
  }

  /** Makes this artist's ratings (only the low ones with `lowOnly`) stop counting towards taste. */
  async #setAside(userId: UserId, name: string, lowOnly: boolean): Promise<void> {
    const key = normalizeText(name);
    for (const rating of await this.#store.listRatings(userId)) {
      if (!rating.onlySong && (!lowOnly || rating.value <= 2) && normalizeText(rating.track.artist) === key) {
        await this.#store.saveRating(userId, { ...rating, onlySong: true });
      }
    }
  }

  /** Artists whose other spellings are worth looking up, most important first. */
  #tasteArtists(profile: UserProfile, ratings: readonly StoredRating[]): string[] {
    const strongest = [...ratings].sort((a, b) => Math.abs(b.value - 3) - Math.abs(a.value - 3) || b.ratedAt - a.ratedAt);
    return [
      ...profile.avoidArtists,
      ...profile.favoriteArtists,
      ...profile.favoriteTracks.map((t) => t.artist),
      ...strongest.map((r) => r.track.artist),
    ];
  }

  /** Spelling groups learned in earlier batches, so the same artists aren't looked up every time. */
  async #rememberedAliases(userId: UserId): Promise<string[][]> {
    try {
      const saved = await this.#store.getSession(userId, ALIAS_SESSION);
      if (!Array.isArray(saved)) return [];
      return saved
        .filter((group): group is unknown[] => Array.isArray(group))
        .map((group) => group.filter((name): name is string => typeof name === "string"));
    } catch {
      return [];
    }
  }

  /** Keeps the groups learned this time with the earlier ones (newest kept when full). Never throws. */
  async #rememberAliases(userId: UserId, before: readonly string[][], learned: readonly (readonly string[])[]): Promise<void> {
    if (learned.length === 0) return;
    try {
      const have = new Set(before.map((group) => group.map(normalizeText).sort().join("\u0000")));
      const fresh = learned
        .map((group) => [...new Set(group.slice(0, MAX_ALIAS_GROUP))])
        .filter((group) => !have.has(group.map(normalizeText).sort().join("\u0000")));
      if (fresh.length === 0) return;
      await this.#store.saveSession(userId, ALIAS_SESSION, [...before, ...fresh].slice(-MAX_ALIAS_GROUPS));
    } catch {
      // Remembering is an improvement, never a requirement.
    }
  }

  async #profile(userId: UserId): Promise<UserProfile> {
    const profile = await this.#store.getProfile(userId);
    if (profile === undefined) throw new UnknownUserError(userId);
    return profile;
  }

  /** Gathers candidate tracks from every source that applies to this listener. */
  async #collect(
    profile: UserProfile,
    ratings: readonly StoredRating[],
    taste: Taste,
    mood: string | undefined,
    calibration = false,
    like?: TrackRef,
    chart?: string,
    artist?: string,
    occasion?: Occasion,
  ): Promise<{ pool: Map<string, Pooled>; proxySupport: Map<string, number>; failures: ProviderFailure[] }> {
    const registry = this.#registry;
    const pool = new Map<string, Pooled>();
    const failures: ProviderFailure[] = [];

    const add = (kind: SourceKind, reason: RecommendationReason, result: TrackQueryResult) => {
      failures.push(...result.failures);
      for (const { track, weight } of result.candidates) {
        const key = trackKey(track);
        let item = pool.get(key);
        if (item === undefined) {
          item = { track, providerWeight: weight, proxySupport: 0, sources: new Set(), reasons: new Map() };
          pool.set(key, item);
        } else {
          item.providerWeight = Math.max(item.providerWeight, weight);
          const tags = [...new Set([...item.track.tags, ...track.tags])];
          const year = item.track.year ?? track.year;
          const artworkUrl = item.track.artworkUrl ?? track.artworkUrl;
          const album = item.track.album ?? track.album;
          const previewUrl = item.track.previewUrl ?? track.previewUrl;
          const durationSeconds = item.track.durationSeconds ?? track.durationSeconds;
          // One provider calling a song explicit is enough; popularity keeps the best-known reading.
          const explicit =
            item.track.explicit === true || track.explicit === true
              ? true
              : (item.track.explicit ?? track.explicit);
          const popularity =
            item.track.popularity === undefined
              ? track.popularity
              : track.popularity === undefined
                ? item.track.popularity
                : Math.max(item.track.popularity, track.popularity);
          item.track = {
            ...item.track,
            ...(year !== undefined ? { year } : {}),
            ...(artworkUrl !== undefined ? { artworkUrl } : {}),
            ...(album !== undefined ? { album } : {}),
            ...(previewUrl !== undefined ? { previewUrl } : {}),
            ...(durationSeconds !== undefined ? { durationSeconds } : {}),
            ...(explicit !== undefined ? { explicit } : {}),
            ...(popularity !== undefined ? { popularity } : {}),
            tags,
            externalIds: { ...track.externalIds, ...item.track.externalIds },
          };
        }
        item.sources.add(kind);
        item.reasons.set(JSON.stringify(reason), reason);
      }
    };

    if (artist !== undefined) {
      add("favorite-artist", { kind: "artist-catalog", artist }, await registry.queryTracks("artistTopTracks", artist, DEEP_DIVE_DEPTH));
      return { pool, proxySupport: new Map<string, number>(), failures };
    }

    if (occasion !== undefined) {
      await Promise.all(
        OCCASIONS[occasion].map(async (query) => {
          const result = await registry.queryTracks("tracksByTag", query, PER_SOURCE_LIMIT);
          // The search words are not a style: rating one of these must not teach "yalda" as a taste.
          const candidates = result.candidates.map((c) => ({ ...c, track: { ...c.track, tags: [] } }));
          add("tag", { kind: "occasion", occasion }, { ...result, candidates });
        }),
      );
      return { pool, proxySupport: new Map<string, number>(), failures };
    }

    if (chart !== undefined) {
      const country = chart.toUpperCase();
      add("country-chart", { kind: "country-chart", country }, await registry.queryTracks("chartsByCountry", country, CHART_DEPTH));
      return { pool, proxySupport: new Map<string, number>(), failures };
    }

    if (like !== undefined) {
      const seed = { title: like.title, artist: like.artist };
      const artists = await registry.querySimilarArtists(like.artist, MAX_SIMILAR_ARTISTS);
      failures.push(...artists.failures);
      const found = async (kind: SourceKind, reason: RecommendationReason, query: Promise<TrackQueryResult>) =>
        add(kind, reason, await query);
      await Promise.all([
        found("similar-track", { kind: "similar-track", seed }, registry.queryTracks("similarTracks", seed, PER_SOURCE_LIMIT)),
        ...artists.items.map(({ name }) =>
          found(
            "similar-artist",
            { kind: "similar-artist", seed: like.artist, artist: name },
            registry.queryTracks("artistTopTracks", name, PER_SOURCE_LIMIT),
          ),
        ),
      ]);
      return { pool, proxySupport: new Map<string, number>(), failures };
    }

    // Explicit favorites first, then the best and most recent ratings.
    const liked = ratings
      .filter((r) => r.value >= 4)
      .sort((a, b) => b.value - a.value || b.ratedAt - a.ratedAt);
    const seedTracks = [...profile.favoriteTracks, ...liked.map((r) => r.track)].slice(0, MAX_SEED_TRACKS);

    const artistNames = new Map<string, string>();
    for (const name of [
      ...profile.favoriteArtists,
      ...profile.favoriteTracks.map((t) => t.artist),
      ...liked.map((r) => r.track.artist),
    ]) {
      const key = taste.artistKey(name);
      if ((taste.artists.get(key) ?? 0) > 0 && !artistNames.has(key)) artistNames.set(key, name);
    }
    const seedArtists = [...artistNames]
      .sort(([a], [b]) => (taste.artists.get(b) ?? 0) - (taste.artists.get(a) ?? 0))
      .slice(0, MAX_SEED_ARTISTS)
      .map(([, name]) => name);

    const tasks: Promise<void>[] = [];
    const fetch = (kind: SourceKind, reason: RecommendationReason, query: Promise<TrackQueryResult>) =>
      tasks.push(query.then((result) => add(kind, reason, result)));
    const top = (artist: string) => registry.queryTracks("artistTopTracks", artist, PER_SOURCE_LIMIT);
    const byTag = (tag: string) => registry.queryTracks("tracksByTag", tag, PER_SOURCE_LIMIT);

    for (const seed of seedTracks) {
      fetch("similar-track", { kind: "similar-track", seed }, registry.queryTracks("similarTracks", seed, PER_SOURCE_LIMIT));
    }
    for (const artist of seedArtists) {
      fetch("favorite-artist", { kind: "favorite-artist", artist }, top(artist));
    }

    const similar = await Promise.all(
      seedArtists.map(async (seed) => {
        const result = await registry.querySimilarArtists(seed, MAX_SIMILAR_ARTISTS);
        failures.push(...result.failures);
        return result.items.map((a) => ({ seed, artist: a.name }));
      }),
    );
    // A similar artist is a better proxy the more of the listener's artists point to it, and the
    // more they like those artists. Rank 0 in a seed's list counts most.
    const proxySupport = new Map<string, number>();
    const proxies = new Map<string, string>();
    const known = new Set(seedArtists.map(taste.artistKey));
    for (const list of similar) {
      list.forEach(({ seed, artist }, rank) => {
        const key = taste.artistKey(artist);
        if (known.has(key)) return;
        const pull = Math.tanh(taste.artists.get(taste.artistKey(seed)) ?? 0) / (1 + rank * 0.25);
        proxySupport.set(key, (proxySupport.get(key) ?? 0) + pull);
        if (!proxies.has(key)) proxies.set(key, artist);
      });
    }
    const bestSeed = new Map(similar.flatMap((list) => list.map((next) => [taste.artistKey(next.artist), next] as const)).reverse());
    const ranked = [...proxies]
      .sort(([a], [b]) => (proxySupport.get(b) ?? 0) - (proxySupport.get(a) ?? 0))
      .slice(0, MAX_PROXY_ARTISTS);
    for (const [key, artist] of ranked) {
      const seed = bestSeed.get(key)?.seed ?? seedArtists[0] ?? artist;
      fetch("similar-artist", { kind: "similar-artist", seed, artist }, top(artist));
    }

    let tags = [...taste.tags]
      .filter(([, weight]) => weight > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([tag]) => tag);
    if (tags.length === 0) {
      // Nothing rated yet: borrow the tags of the favorite artists.
      // A slow source is not worth waiting for; its answer is cached for next time.
      const infos = await Promise.all(
        seedArtists.map((artist) => within(registry.queryArtistInfo(artist), this.#aliasTimeoutMs)),
      ).then((all) => all.filter((i) => i !== undefined));
      failures.push(...infos.flatMap((i) => i.failures));
      tags = [...new Set(infos.flatMap((i) => i.info?.tags.slice(0, 2) ?? []))];
    }
    const picked = (profile.genres ?? []).slice(0, MAX_GENRES);
    const mutedTags = new Set(profile.mutedTags ?? []);
    const learned = tags.filter((tag) => !picked.includes(tag) && !mutedTags.has(normalizeText(tag))).slice(0, MAX_TAGS);
    for (const tag of [...picked, ...learned]) fetch("tag", { kind: "tag", tag }, byTag(tag));

    const moodName = mood === undefined ? "" : normalizeText(mood);
    if (moodName !== "") {
      for (const tag of MOOD_TAGS[moodName] ?? [moodName]) fetch("mood", { kind: "mood", mood: moodName }, byTag(tag));
    }

    for (const country of regionsOf(profile).slice(0, MAX_REGIONS)) {
      fetch("country-chart", { kind: "country-chart", country }, registry.queryTracks("chartsByCountry", country, PER_SOURCE_LIMIT));
    }

    await Promise.all(tasks);

    // A taste check with too little to go on (nothing set, or a region without a chart): spread across styles.
    if (calibration && pool.size < MIN_CALIBRATION_POOL) {
      const spread = profile.languages.includes("fa") ? PERSIAN_CALIBRATION_TAGS : CALIBRATION_TAGS;
      for (const tag of spread) fetch("tag", { kind: "tag", tag }, byTag(tag));
      await Promise.all(tasks);
    }
    return { pool, proxySupport, failures };
  }
}
