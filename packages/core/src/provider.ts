import { normalizeText, trackKey } from "./normalize.ts";
import type { Artist, ArtistInfo, Lyrics, Release, Track, TrackRef, TrackVersion } from "./types.ts";

/**
 * A music data source plugin. Every capability is optional: a provider
 * implements only what its source supports. All methods return normalized
 * shapes, never raw API data. The engine never imports a concrete provider.
 */
export interface Provider {
  readonly id: string;
  similarTracks?(seed: TrackRef, limit: number): Promise<readonly Track[]>;
  similarArtists?(artist: string, limit: number): Promise<readonly Artist[]>;
  /** The artist's most popular tracks. */
  artistTopTracks?(artist: string, limit: number): Promise<readonly Track[]>;
  /** Origin, aliases and tags for the best match of `artist`, or undefined if unknown. */
  artistInfo?(artist: string): Promise<ArtistInfo | undefined>;
  /** The artist's albums, singles and EPs, newest first. Only releases led by the artist count. */
  artistReleases?(artist: string, limit: number): Promise<readonly Release[]>;
  /** Recordings of the same song by other artists, best match first. */
  trackVersions?(track: TrackRef, limit: number): Promise<readonly TrackVersion[]>;
  tagsForTrack?(track: TrackRef): Promise<readonly string[]>;
  tracksByTag?(tag: string, limit: number): Promise<readonly Track[]>;
  /** `country` is an ISO 3166-1 alpha-2 code. */
  chartsByCountry?(country: string, limit: number): Promise<readonly Track[]>;
  search?(query: string, limit: number): Promise<readonly Track[]>;
  /** Artists whose name is like `query`, best match first. */
  searchArtists?(query: string, limit: number): Promise<readonly Artist[]>;
  /** A fresh link to the track's short audio preview. Such links expire within minutes, so ask when it is needed. */
  previewUrl?(track: Track): Promise<string | undefined>;
  /** The song's words, or undefined if the source doesn't have them. Never cached or stored. */
  lyrics?(track: TrackRef): Promise<Lyrics | undefined>;
}

/** Capabilities that return tracks and can therefore be merged and deduped. */
export type TrackCapability =
  | "similarTracks"
  | "artistTopTracks"
  | "tracksByTag"
  | "chartsByCountry"
  | "search";

export type ProviderCapability = Exclude<keyof Provider, "id">;

type TrackMethod<K extends TrackCapability> = NonNullable<Provider[K]>;

export interface RegisterOptions {
  /** Relative trust in this provider. Positive and finite. Default 1. */
  readonly weight?: number;
}

/** A track returned by one or more providers, merged into a single candidate. */
export interface Candidate {
  readonly track: Track;
  /** Ids of every provider that returned this track. */
  readonly sources: readonly string[];
  /** Sum of the weights of the providers that returned it. */
  readonly weight: number;
}

export interface ProviderFailure {
  readonly providerId: string;
  readonly error: unknown;
}

export interface ArtistInfoResult {
  /** Merged view across providers; undefined when no provider knew the artist. */
  readonly info: ArtistInfo | undefined;
  /** Ids of providers that returned info, in priority order. */
  readonly sources: readonly string[];
  readonly failures: readonly ProviderFailure[];
}

export interface ListQueryResult<T> {
  readonly items: readonly T[];
  readonly failures: readonly ProviderFailure[];
}

export interface TrackQueryResult {
  readonly candidates: readonly Candidate[];
  /** Providers that threw or rejected. They are skipped, never fatal. */
  readonly failures: readonly ProviderFailure[];
}

interface MergedCandidate {
  track: Track;
  sources: string[];
  weight: number;
}

interface Entry {
  readonly provider: Provider;
  readonly weight: number;
}

/** The list, or an empty one if it takes longer than `ms`. A late failure is ignored. */
async function orEmptyAfter<T>(work: Promise<readonly T[]>, ms: number): Promise<readonly T[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<readonly T[]>((resolve) => {
    timer = setTimeout(() => resolve([]), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

export class ProviderRegistry {
  readonly #entries = new Map<string, Entry>();

  register(provider: Provider, options: RegisterOptions = {}): void {
    const weight = options.weight ?? 1;
    if (!Number.isFinite(weight) || weight <= 0) {
      throw new RangeError(`Provider weight must be a positive finite number, got ${weight}`);
    }
    if (provider.id.trim() === "") {
      throw new Error("Provider id must not be empty");
    }
    if (this.#entries.has(provider.id)) {
      throw new Error(`Provider already registered: ${provider.id}`);
    }
    this.#entries.set(provider.id, { provider, weight });
  }

  /** Returns true if the provider was registered. */
  unregister(id: string): boolean {
    return this.#entries.delete(id);
  }

  has(id: string): boolean {
    return this.#entries.has(id);
  }

  list(): readonly string[] {
    return [...this.#entries.keys()];
  }

  /** Ids of providers that implement the given capability. */
  supporting(capability: ProviderCapability): readonly string[] {
    return [...this.#entries.values()]
      .filter((e) => typeof e.provider[capability] === "function")
      .map((e) => e.provider.id);
  }

  /**
   * Calls every provider that supports `capability` in parallel, merges the
   * results, dedupes by artist+title, and records per-provider failures
   * instead of throwing. Candidates are ordered by weight (highest first),
   * then by first appearance, so output is deterministic.
   */
  async queryTracks<K extends TrackCapability>(
    capability: K,
    ...args: Parameters<TrackMethod<K>>
  ): Promise<TrackQueryResult> {
    const entries = [...this.#entries.values()].filter(
      (e) => typeof e.provider[capability] === "function",
    );

    const settled = await Promise.all(
      entries.map(async (entry) => {
        try {
          const method = entry.provider[capability] as (
            ...a: unknown[]
          ) => Promise<readonly Track[]>;
          const tracks = await method.apply(entry.provider, args);
          return { entry, tracks } as const;
        } catch (error) {
          return { entry, error } as const;
        }
      }),
    );

    const merged: MergedCandidate[] = [];
    const byName = new Map<string, MergedCandidate>();
    const byExternalId = new Map<string, MergedCandidate>();
    const failures: ProviderFailure[] = [];

    for (const result of settled) {
      if ("error" in result) {
        failures.push({ providerId: result.entry.provider.id, error: result.error });
        continue;
      }
      const { entry, tracks } = result;
      const seenByThisProvider = new Set<MergedCandidate>();
      for (const track of tracks) {
        // A shared external ID (e.g. a MusicBrainz ID) wins over name matching,
        // so the same recording under different spellings or scripts merges.
        const name = trackKey(track);
        const target = findByExternalId(byExternalId, track) ?? byName.get(name);
        if (target === undefined) {
          const created: MergedCandidate = {
            track,
            sources: [entry.provider.id],
            weight: entry.weight,
          };
          merged.push(created);
          index(created, name, byName, byExternalId);
          seenByThisProvider.add(created);
          continue;
        }
        if (seenByThisProvider.has(target)) continue;
        seenByThisProvider.add(target);
        target.track = mergeTracks(target.track, track);
        target.sources.push(entry.provider.id);
        target.weight += entry.weight;
        index(target, name, byName, byExternalId);
      }
    }

    const candidates = merged
      .map((c, index) => ({ c, index }))
      .sort((a, b) => b.c.weight - a.c.weight || a.index - b.index)
      .map(({ c }) => c);

    return { candidates, failures };
  }

  /** Similar artists from all providers, deduped by name, best providers first. */
  async querySimilarArtists(artist: string, limit: number): Promise<ListQueryResult<Artist>> {
    return this.#queryList(
      (p) => p.similarArtists?.(artist, limit),
      (a) => normalizeText(a.name),
    );
  }

  /** Artists matching a typed name, deduped by name, best providers first. */
  /** A provider slower than `timeoutMs` is left out, so it doesn't cost the others their answers. */
  async querySearchArtists(query: string, limit: number, timeoutMs?: number): Promise<ListQueryResult<Artist>> {
    return this.#queryList(
      (p) => {
        const found = p.searchArtists?.(query, limit);
        return found === undefined || timeoutMs === undefined ? found : orEmptyAfter(found, timeoutMs);
      },
      (a) => normalizeText(a.name),
      // A later provider may know the aliases (e.g. the Persian spelling) the first lacks.
      (a, b) => ({
        ...a,
        aliases: [...new Set([...(a.aliases ?? []), ...(b.aliases ?? [])])],
        tags: [...new Set([...a.tags, ...b.tags])],
        externalIds: { ...b.externalIds, ...a.externalIds },
      }),
    );
  }

  /** A fresh preview link from the best provider that has one; a provider that fails is skipped. */
  async queryPreview(track: Track): Promise<string | undefined> {
    const entries = [...this.#entries.values()]
      .filter((e) => typeof e.provider.previewUrl === "function")
      .sort((a, b) => b.weight - a.weight);
    for (const { provider } of entries) {
      try {
        const url = await provider.previewUrl?.(track);
        if (url !== undefined) return url;
      } catch {
        // Try the next provider.
      }
    }
    return undefined;
  }

  /** The song's lyrics from the best provider that has them; a provider that fails is skipped. */
  async queryLyrics(track: TrackRef): Promise<{ readonly lyrics: Lyrics | undefined; readonly failed: boolean }> {
    const entries = [...this.#entries.values()]
      .filter((e) => typeof e.provider.lyrics === "function")
      .sort((a, b) => b.weight - a.weight);
    let failed = false;
    for (const { provider } of entries) {
      try {
        const lyrics = await provider.lyrics?.(track);
        if (lyrics !== undefined) return { lyrics, failed: false };
      } catch {
        failed = true;
      }
    }
    return { lyrics: undefined, failed };
  }

  /** An artist's releases from all providers, deduped by title, newest first. */
  async queryArtistReleases(artist: string, limit: number): Promise<ListQueryResult<Release>> {
    const result = await this.#queryList(
      (p) => p.artistReleases?.(artist, limit),
      (r) => normalizeText(r.title),
      (a, b) => ({
        ...a,
        ...(a.kind === undefined && b.kind !== undefined ? { kind: b.kind } : {}),
        ...(a.artworkUrl === undefined && b.artworkUrl !== undefined ? { artworkUrl: b.artworkUrl } : {}),
        externalIds: { ...b.externalIds, ...a.externalIds },
      }),
    );
    return { ...result, items: [...result.items].sort((a, b) => b.releasedOn.localeCompare(a.releasedOn)) };
  }

  /** Other artists' versions from all providers, one per artist and title; confirmed if any source says so. */
  async queryTrackVersions(track: TrackRef, limit: number): Promise<ListQueryResult<TrackVersion>> {
    return this.#queryList(
      (p) => p.trackVersions?.(track, limit),
      (v) => trackKey(v.track),
      (a, b) => ({ track: mergeTracks(a.track, b.track), confirmed: a.confirmed || b.confirmed }),
    );
  }

  /** Tags for a track from all providers, deduped, best providers first. */
  async queryTags(track: TrackRef): Promise<ListQueryResult<string>> {
    return this.#queryList((p) => p.tagsForTrack?.(track), normalizeText);
  }

  async #queryList<T>(
    call: (provider: Provider) => Promise<readonly T[]> | undefined,
    key: (item: T) => string,
    merge?: (first: T, later: T) => T,
  ): Promise<ListQueryResult<T>> {
    const entries = [...this.#entries.values()].sort((a, b) => b.weight - a.weight);
    const settled = await Promise.all(
      entries.map(async ({ provider }) => {
        try {
          return { provider, items: (await call(provider)) ?? [] } as const;
        } catch (error) {
          return { provider, error } as const;
        }
      }),
    );

    const items = new Map<string, T>();
    const failures: ProviderFailure[] = [];
    for (const result of settled) {
      if ("error" in result) {
        failures.push({ providerId: result.provider.id, error: result.error });
        continue;
      }
      for (const item of result.items) {
        const id = key(item);
        if (id === "") continue;
        const existing = items.get(id);
        if (existing === undefined) items.set(id, item);
        else if (merge) items.set(id, merge(existing, item));
      }
    }
    return { items: [...items.values()], failures };
  }

  /**
   * Asks every provider that implements `artistInfo` and merges the answers.
   * Providers are consulted in priority order (weight desc, then registration
   * order): the first defined country/language wins, aliases and tags are
   * unioned (aliases deduped after normalization), and external IDs from
   * higher-priority providers win on conflict. Failures are reported, not thrown.
   */
  async queryArtistInfo(artist: string): Promise<ArtistInfoResult> {
    const entries = [...this.#entries.values()]
      .map((e, order) => ({ e, order }))
      .filter(({ e }) => typeof e.provider.artistInfo === "function")
      .sort((a, b) => b.e.weight - a.e.weight || a.order - b.order)
      .map(({ e }) => e);

    const settled = await Promise.all(
      entries.map(async (entry) => {
        try {
          const info = await entry.provider.artistInfo?.(artist);
          return { entry, info } as const;
        } catch (error) {
          return { entry, error } as const;
        }
      }),
    );

    const failures: ProviderFailure[] = [];
    const sources: string[] = [];
    let merged: ArtistInfo | undefined;
    for (const result of settled) {
      if ("error" in result) {
        failures.push({ providerId: result.entry.provider.id, error: result.error });
        continue;
      }
      if (result.info === undefined) continue;
      sources.push(result.entry.provider.id);
      merged = merged === undefined ? result.info : mergeArtistInfo(merged, result.info);
    }
    return { info: merged, sources, failures };
  }
}

/** Unions tags and external ids; the first provider's scalar fields win unless missing. */
function mergeTracks(a: Track, b: Track): Track {
  const tags = [...new Set([...a.tags, ...b.tags])];
  const country = a.country ?? b.country;
  const language = a.language ?? b.language;
  const year = a.year ?? b.year;
  const artworkUrl = a.artworkUrl ?? b.artworkUrl;
  const album = a.album ?? b.album;
  const previewUrl = a.previewUrl ?? b.previewUrl;
  return {
    title: a.title,
    artist: a.artist,
    tags,
    ...(country !== undefined ? { country } : {}),
    ...(language !== undefined ? { language } : {}),
    ...(year !== undefined ? { year } : {}),
    ...(artworkUrl !== undefined ? { artworkUrl } : {}),
    ...(album !== undefined ? { album } : {}),
    ...(previewUrl !== undefined ? { previewUrl } : {}),
    externalIds: { ...b.externalIds, ...a.externalIds },
  };
}

function externalKeys(track: Track): string[] {
  return Object.entries(track.externalIds)
    .filter(([, id]) => id.trim() !== "")
    .map(([system, id]) => `${system}:${id}`);
}

function findByExternalId(
  byExternalId: ReadonlyMap<string, MergedCandidate>,
  track: Track,
): MergedCandidate | undefined {
  for (const key of externalKeys(track)) {
    const found = byExternalId.get(key);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Registers every name and external-ID alias of a candidate so later tracks can find it. */
function index(
  candidate: MergedCandidate,
  name: string,
  byName: Map<string, MergedCandidate>,
  byExternalId: Map<string, MergedCandidate>,
): void {
  if (!byName.has(name)) byName.set(name, candidate);
  for (const key of externalKeys(candidate.track)) {
    if (!byExternalId.has(key)) byExternalId.set(key, candidate);
  }
}

/** `a` has priority: its scalars win, and `b` only fills gaps and adds aliases/tags/ids. */
function mergeArtistInfo(a: ArtistInfo, b: ArtistInfo): ArtistInfo {
  const country = a.country ?? b.country;
  const language = a.language ?? b.language;
  const seen = new Set<string>([normalizeText(a.name)]);
  const aliases: string[] = [];
  for (const alias of [...a.aliases, ...b.aliases, b.name]) {
    const key = normalizeText(alias);
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    aliases.push(alias);
  }
  return {
    name: a.name,
    aliases,
    tags: [...new Set([...a.tags, ...b.tags])],
    ...(country !== undefined ? { country } : {}),
    ...(language !== undefined ? { language } : {}),
    externalIds: { ...b.externalIds, ...a.externalIds },
  };
}
