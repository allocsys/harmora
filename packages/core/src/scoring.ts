import { traitId, traitsOf } from "./feedback.ts";
import type { ActiveAnswers } from "./feedback.ts";
import { plainArtistKey } from "./aliases.ts";
import type { ArtistKey } from "./aliases.ts";
import { normalizeText } from "./normalize.ts";
import type { RecommendationGroup, Track } from "./types.ts";
import type { ProfileInput, ProxyComplaint, StoredRating, UserProfile } from "./user.ts";

/** How strongly each listener signal and candidate source counts. */
export const WEIGHTS = {
  source: {
    "similar-track": 1,
    mood: 0.8,
    "similar-artist": 0.8,
    "favorite-artist": 0.7,
    tag: 0.6,
    "country-chart": 0.4,
  },
  extraProvider: 0.1,
  /** How many of the listener's artists point to this similar artist. */
  proxySupport: 0.5,
  artist: 1,
  tag: 0.6,
  country: 0.3,
  language: 0.3,
  era: 0.2,
  /** For a song released in a decade the listener picked. */
  decade: 0.3,
  /** Scaled by popularity (hits) or obscurity, when the listener picked a side. */
  popularity: 0.4,
  exploration: 0.1,
  /** Taken off a proxy that has a trait the listener said they want less of. */
  disliked: 1,
} as const;

/** Music heard between these ages tends to stay the most familiar. */
const FORMATIVE_AGES = { from: 12, to: 25 } as const;

/**
 * A rating's pull on taste halves this often, down to the floor, so taste
 * follows what the listener likes now without forgetting old favorites.
 * Neither number has been tuned on real ratings yet.
 */
export const RECENCY = { halfLifeDays: 180, floor: 0.25 } as const;

function recency(ratedAt: number, now: number): number {
  const days = Math.max(now - ratedAt, 0) / 86_400_000;
  return RECENCY.floor + (1 - RECENCY.floor) * 0.5 ** (days / RECENCY.halfLifeDays);
}

export type SourceKind = keyof typeof WEIGHTS.source;

/** The shape of `WEIGHTS`, with plain numbers so a tuned copy can be passed to `scoreTrack`. */
export interface Weights {
  readonly source: Readonly<Record<SourceKind, number>>;
  readonly extraProvider: number;
  readonly proxySupport: number;
  readonly artist: number;
  readonly tag: number;
  readonly country: number;
  readonly language: number;
  readonly era: number;
  readonly decade: number;
  readonly popularity: number;
  readonly exploration: number;
  readonly disliked: number;
}

export interface Taste {
  /** Keyed by `artistKey(name)`, so every spelling of an artist counts together. Positive means liked. */
  readonly artists: ReadonlyMap<string, number>;
  /** Maps an artist name to its key in `artists`. */
  readonly artistKey: ArtistKey;
  /** Keyed by normalized tag. */
  readonly tags: ReadonlyMap<string, number>;
}

/**
 * Derives taste from favorites and ratings. It is recomputed from the stored
 * ratings every time, so changing a rating never counts twice.
 * A rating maps to -1 (1 star) through 0 (3 stars) to +1 (5 stars), and counts
 * less as it ages (`RECENCY`). Favorites and genres the listener named don't age.
 */
export function buildTaste(
  profile: UserProfile,
  ratings: readonly StoredRating[],
  artistKey: ArtistKey = plainArtistKey,
  now: number = Date.now(),
): Taste {
  const artists = new Map<string, number>();
  const tags = new Map<string, number>();
  const add = (map: Map<string, number>, name: string, amount: number, keyOf: ArtistKey = normalizeText) => {
    const key = keyOf(name);
    if (key !== "") map.set(key, (map.get(key) ?? 0) + amount);
  };

  for (const artist of profile.favoriteArtists) add(artists, artist, 1, artistKey);
  for (const track of profile.favoriteTracks) add(artists, track.artist, 1, artistKey);
  for (const genre of profile.genres ?? []) add(tags, genre, 1);
  for (const { track, value, ratedAt, onlySong, guilty } of ratings) {
    if (onlySong || guilty) continue;
    const signal = ((value - 3) / 2) * recency(ratedAt, now);
    add(artists, track.artist, signal, artistKey);
    for (const tag of track.tags) add(tags, tag, signal);
  }
  return { artists, artistKey, tags };
}

/** Every country the listener wants local music from. */
export function regionsOf(profile: ProfileInput): string[] {
  return [...new Set([...(profile.country !== undefined ? [profile.country] : []), ...(profile.regions ?? [])])];
}

const PERSO_ARABIC = /[؀-ۿ]/;

export interface ScoreInput {
  readonly track: Track;
  readonly sources: ReadonlySet<SourceKind>;
  /** Highest summed provider weight seen for this track. */
  readonly providerWeight: number;
  readonly inLocalChart: boolean;
  readonly group: RecommendationGroup;
  /** Summed pull of the listener's liked artists towards this artist (proxies only). */
  readonly proxySupport: number;
}

export function scoreTrack(
  input: ScoreInput,
  taste: Taste,
  profile: UserProfile,
  random: number,
  currentYear: number,
  feedback?: ActiveAnswers,
  weights: Weights = WEIGHTS,
): number {
  const { track } = input;
  const w = weights;
  // What the listener said was wrong with new suggestions makes those signals count more for them.
  const answers = input.group === "proxy" ? feedback : undefined;
  const complaint = (name: ProxyComplaint) => answers?.complaints.get(name) ?? 0;
  const boost = (name: ProxyComplaint) => 1 + 2 * complaint(name);
  let score = 0;
  for (const source of input.sources) score += w.source[source];
  score += w.extraProvider * Math.min(Math.max(input.providerWeight - 1, 0), 2);
  score += w.proxySupport * (1 + complaint("too-different")) * Math.tanh(input.proxySupport);

  // tanh keeps one heavily rated artist or tag from drowning everything else.
  score += w.artist * Math.tanh(taste.artists.get(taste.artistKey(track.artist)) ?? 0);
  if (track.tags.length > 0) {
    const total = track.tags.reduce((sum, tag) => sum + Math.tanh(taste.tags.get(normalizeText(tag)) ?? 0), 0);
    score += w.tag * (total / track.tags.length);
  }

  if (input.inLocalChart || (track.country !== undefined && regionsOf(profile).includes(track.country))) {
    score += w.country;
  }
  // Persian is often untagged, so the script of the text is a useful hint.
  const persianText = profile.languages.includes("fa") && PERSO_ARABIC.test(`${track.artist} ${track.title}`);
  if (persianText || (track.language !== undefined && profile.languages.includes(track.language))) {
    score += w.language * boost("wrong-language");
  } else if (track.language !== undefined) {
    score -= w.language * complaint("wrong-language");
  }
  if (profile.age !== undefined && track.year !== undefined) {
    const ageAtRelease = profile.age - (currentYear - track.year);
    if (ageAtRelease >= FORMATIVE_AGES.from && ageAtRelease <= FORMATIVE_AGES.to) score += w.era * boost("wrong-era");
  }
  if (track.year !== undefined && profile.decades?.includes(Math.floor(track.year / 10) * 10)) score += w.decade;
  // Unknown popularity counts as the middle, so it is neither the best nor the worst fit for either side
  // (scoring it 0 would rank songs with no reading below even the least popular known ones for hits).
  if (profile.popularity !== undefined && profile.popularity !== "any") {
    const known = track.popularity === undefined ? 0.5 : Math.min(Math.max(track.popularity, 0), 1);
    score += w.popularity * (profile.popularity === "hits" ? known : 1 - known);
  }
  if (answers !== undefined) {
    const disliked = Math.max(0, ...traitsOf(track).map((t) => answers.dislikes.get(traitId(t)) ?? 0));
    score -= w.disliked * disliked;
  }
  return score + w.exploration * random;
}
