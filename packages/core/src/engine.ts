import { createHash, randomUUID } from "node:crypto";
import { resolveArtistKeys } from "./aliases.ts";
import { normalizeText, trackKey } from "./normalize.ts";
import type { ProviderFailure, ProviderRegistry, TrackQueryResult } from "./provider.ts";
import { buildTaste, scoreTrack } from "./scoring.ts";
import type { SourceKind, Taste } from "./scoring.ts";
import type { RatingValue, Track, TrackRef, UserId } from "./types.ts";
import type { ProfileInput, StoredRating, UserProfile, UserStore } from "./user.ts";

const PER_SOURCE_LIMIT = 30;
const MAX_SEED_TRACKS = 5;
const MAX_SEED_ARTISTS = 3;
const MAX_SIMILAR_ARTISTS = 6;
const MAX_TAGS = 3;
const MAX_PER_ARTIST = 2;
const MAX_COUNT = 50;
const DEFAULT_MAX_ALIAS_LOOKUPS = 12;
const DEFAULT_ALIAS_TIMEOUT_MS = 3000;

const MOOD_TAGS: Readonly<Record<string, readonly string[]>> = {
  happy: ["happy", "upbeat"],
  sad: ["sad", "melancholy"],
  calm: ["chill", "ambient"],
  energetic: ["energetic", "dance"],
  romantic: ["romantic", "love"],
  focus: ["instrumental", "study"],
};

/** Why a song was picked, as data. Adapters turn this into words. */
export type RecommendationReason =
  | { readonly kind: "similar-track"; readonly seed: TrackRef }
  | { readonly kind: "similar-artist"; readonly seed: string; readonly artist: string }
  | { readonly kind: "favorite-artist"; readonly artist: string }
  | { readonly kind: "tag"; readonly tag: string }
  | { readonly kind: "mood"; readonly mood: string }
  | { readonly kind: "country-chart"; readonly country: string };

export interface Recommendation {
  /** Short, stable id to pass back to `recordRating`. */
  readonly songId: string;
  readonly track: Track;
  readonly score: number;
  readonly reasons: readonly RecommendationReason[];
}

export interface RecommendOptions {
  /** A known mood (happy, sad, calm, energetic, romantic, focus) or any tag. */
  readonly mood?: string;
  readonly count: number;
}

export interface RecommendResult {
  readonly songs: readonly Recommendation[];
  /** Data sources that failed; the songs come from the ones that worked. */
  readonly failures: readonly ProviderFailure[];
}

export interface EngineOptions {
  readonly registry: ProviderRegistry;
  readonly store: UserStore;
  /** Injectable for deterministic tests. */
  readonly random?: () => number;
  readonly now?: () => number;
  /** Artists looked up per recommendation to merge their spellings (0 turns it off). Default 12. */
  readonly maxAliasLookups?: number;
  /** How long a recommendation waits for those lookups. Default 3000. */
  readonly aliasTimeoutMs?: number;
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

/** Same artist and title give the same id, whatever the spelling variant. */
export function songId(track: TrackRef): string {
  return createHash("sha256").update(trackKey(track)).digest("base64url").slice(0, 16);
}

interface Pooled {
  track: Track;
  providerWeight: number;
  readonly sources: Set<SourceKind>;
  readonly reasons: Map<string, RecommendationReason>;
}

function cleanList(values: readonly string[] | undefined): string[] {
  return (values ?? []).map((v) => v.trim()).filter((v) => v !== "");
}

/** Trims and validates user input into the stored shape. */
function buildProfile(userId: UserId, input: ProfileInput): UserProfile {
  const country = input.country?.trim().toUpperCase();
  if (country !== undefined && !/^[A-Z]{2}$/.test(country)) {
    throw new RangeError(`Expected an ISO 3166-1 alpha-2 country code, got "${input.country}"`);
  }
  return {
    userId,
    ...(input.age !== undefined ? { age: input.age } : {}),
    ...(input.sex !== undefined ? { sex: input.sex } : {}),
    ...(country !== undefined ? { country } : {}),
    languages: cleanList(input.languages).map((l) => l.toLowerCase()),
    favoriteArtists: cleanList(input.favoriteArtists),
    favoriteTracks: (input.favoriteTracks ?? []).filter((t) => t.title.trim() !== "" && t.artist.trim() !== ""),
    avoidArtists: cleanList(input.avoidArtists),
  };
}

export class RecommendationEngine {
  readonly #registry: ProviderRegistry;
  readonly #store: UserStore;
  readonly #random: () => number;
  readonly #now: () => number;
  readonly #maxAliasLookups: number;
  readonly #aliasTimeoutMs: number;

  constructor(options: EngineOptions) {
    this.#registry = options.registry;
    this.#store = options.store;
    this.#random = options.random ?? Math.random;
    this.#now = options.now ?? Date.now;
    this.#maxAliasLookups = options.maxAliasLookups ?? DEFAULT_MAX_ALIAS_LOOKUPS;
    this.#aliasTimeoutMs = options.aliasTimeoutMs ?? DEFAULT_ALIAS_TIMEOUT_MS;
  }

  async createProfile(input: ProfileInput): Promise<UserProfile> {
    const profile = buildProfile(randomUUID(), input);
    await this.#store.createUser(profile);
    return profile;
  }

  /** Replaces the fields given in `changes` and keeps the rest. */
  async updateProfile(userId: UserId, changes: ProfileInput): Promise<UserProfile> {
    const current = await this.#profile(userId);
    const profile = buildProfile(userId, { ...current, ...changes });
    await this.#store.updateProfile(profile);
    return profile;
  }

  async recommend(userId: UserId, options: RecommendOptions): Promise<RecommendResult> {
    const { count } = options;
    if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
      throw new RangeError(`count must be an integer between 1 and ${MAX_COUNT}, got ${count}`);
    }
    const profile = await this.#profile(userId);
    const ratings = await this.#store.listRatings(userId);
    const { keyOf, failures: aliasFailures } = await resolveArtistKeys(
      this.#registry,
      this.#tasteArtists(profile, ratings),
      { maxLookups: this.#maxAliasLookups, timeoutMs: this.#aliasTimeoutMs },
    );
    const taste = buildTaste(profile, ratings, keyOf);
    const { pool, failures: collectFailures } = await this.#collect(profile, ratings, taste, options.mood);
    const failures = [...aliasFailures, ...collectFailures];

    const avoided = new Set(profile.avoidArtists.map(keyOf));
    const known = new Set([...ratings.map((r) => r.songId), ...profile.favoriteTracks.map(songId)]);

    const scored: Recommendation[] = [];
    for (const item of pool.values()) {
      const id = songId(item.track);
      if (known.has(id) || avoided.has(keyOf(item.track.artist))) continue;
      const score = scoreTrack(
        {
          track: item.track,
          sources: item.sources,
          providerWeight: item.providerWeight,
          inLocalChart: item.sources.has("country-chart"),
        },
        taste,
        profile,
        this.#random(),
        new Date(this.#now()).getUTCFullYear(),
      );
      scored.push({ songId: id, track: item.track, score, reasons: [...item.reasons.values()] });
    }
    scored.sort((a, b) => b.score - a.score);

    const perArtist = new Map<string, number>();
    const songs: Recommendation[] = [];
    for (const song of scored) {
      const artist = keyOf(song.track.artist);
      const used = perArtist.get(artist) ?? 0;
      if (used >= MAX_PER_ARTIST) continue;
      perArtist.set(artist, used + 1);
      songs.push(song);
      if (songs.length === count) break;
    }

    await this.#store.saveSongs(userId, songs.map(({ songId, track }) => ({ songId, track })));
    return { songs, failures };
  }

  async recordRating(userId: UserId, id: string, value: RatingValue): Promise<void> {
    if (!Number.isInteger(value) || value < 1 || value > 5) {
      throw new RangeError(`rating must be an integer between 1 and 5, got ${value}`);
    }
    await this.#profile(userId);
    const song = await this.#store.getSong(userId, id);
    if (song === undefined) throw new UnknownSongError(id);

    let { track } = song;
    if (track.tags.length === 0) {
      // Tags are what let one rating influence other artists. Best effort.
      const { items } = await this.#registry.queryTags(track);
      track = { ...track, tags: items.slice(0, 5) };
    }
    await this.#store.saveRating(userId, { songId: id, track, value, ratedAt: this.#now() });
  }

  async deleteUser(userId: UserId): Promise<void> {
    await this.#store.deleteUser(userId);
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
  ): Promise<{ pool: Map<string, Pooled>; failures: ProviderFailure[] }> {
    const registry = this.#registry;
    const pool = new Map<string, Pooled>();
    const failures: ProviderFailure[] = [];

    const add = (kind: SourceKind, reason: RecommendationReason, result: TrackQueryResult) => {
      failures.push(...result.failures);
      for (const { track, weight } of result.candidates) {
        const key = trackKey(track);
        let item = pool.get(key);
        if (item === undefined) {
          item = { track, providerWeight: weight, sources: new Set(), reasons: new Map() };
          pool.set(key, item);
        } else {
          item.providerWeight = Math.max(item.providerWeight, weight);
          const tags = [...new Set([...item.track.tags, ...track.tags])];
          const year = item.track.year ?? track.year;
          const artworkUrl = item.track.artworkUrl ?? track.artworkUrl;
          item.track = { ...item.track, ...(year !== undefined ? { year } : {}), ...(artworkUrl !== undefined ? { artworkUrl } : {}), tags, externalIds: { ...track.externalIds, ...item.track.externalIds } };
        }
        item.sources.add(kind);
        item.reasons.set(JSON.stringify(reason), reason);
      }
    };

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
    const chosen = new Set(seedArtists.map(taste.artistKey));
    // Round-robin so that every seed artist contributes.
    for (let rank = 0; rank < MAX_SIMILAR_ARTISTS; rank++) {
      for (const list of similar) {
        const next = list[rank];
        if (next === undefined || chosen.size >= seedArtists.length + MAX_SIMILAR_ARTISTS) continue;
        if (chosen.has(taste.artistKey(next.artist))) continue;
        chosen.add(taste.artistKey(next.artist));
        fetch("similar-artist", { kind: "similar-artist", ...next }, top(next.artist));
      }
    }

    let tags = [...taste.tags]
      .filter(([, weight]) => weight > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([tag]) => tag);
    if (tags.length === 0) {
      // Nothing rated yet: borrow the tags of the favorite artists.
      const infos = await Promise.all(seedArtists.map((artist) => registry.queryArtistInfo(artist)));
      failures.push(...infos.flatMap((i) => i.failures));
      tags = [...new Set(infos.flatMap((i) => i.info?.tags.slice(0, 2) ?? []))];
    }
    for (const tag of tags.slice(0, MAX_TAGS)) fetch("tag", { kind: "tag", tag }, byTag(tag));

    const moodName = mood === undefined ? "" : normalizeText(mood);
    if (moodName !== "") {
      for (const tag of MOOD_TAGS[moodName] ?? [moodName]) fetch("mood", { kind: "mood", mood: moodName }, byTag(tag));
    }

    const { country } = profile;
    if (country !== undefined) {
      fetch("country-chart", { kind: "country-chart", country }, registry.queryTracks("chartsByCountry", country, PER_SOURCE_LIMIT));
    }

    await Promise.all(tasks);
    return { pool, failures };
  }
}
