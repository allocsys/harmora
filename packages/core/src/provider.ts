import type { Artist, Track, TrackRef } from "./types.ts";

/**
 * A music data source plugin. Every capability is optional: a provider
 * implements only what its source supports. All methods return normalized
 * shapes, never raw API data. The engine never imports a concrete provider.
 */
export interface Provider {
  readonly id: string;
  similarTracks?(seed: TrackRef, limit: number): Promise<readonly Track[]>;
  similarArtists?(artist: string, limit: number): Promise<readonly Artist[]>;
  tagsForTrack?(track: TrackRef): Promise<readonly string[]>;
  tracksByTag?(tag: string, limit: number): Promise<readonly Track[]>;
  /** `country` is an ISO 3166-1 alpha-2 code. */
  chartsByCountry?(country: string, limit: number): Promise<readonly Track[]>;
  search?(query: string, limit: number): Promise<readonly Track[]>;
}

/** Capabilities that return tracks and can therefore be merged and deduped. */
export type TrackCapability = "similarTracks" | "tracksByTag" | "chartsByCountry" | "search";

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

export interface TrackQueryResult {
  readonly candidates: readonly Candidate[];
  /** Providers that threw or rejected. They are skipped, never fatal. */
  readonly failures: readonly ProviderFailure[];
}

interface Entry {
  readonly provider: Provider;
  readonly weight: number;
}

/**
 * Normalized key used to dedupe tracks across providers. Case, whitespace and
 * Unicode composition are normalized; diacritics and scripts are preserved so
 * distinct non-Latin titles are never merged by accident.
 */
export function trackKey(ref: TrackRef): string {
  return `${normalize(ref.artist)}\u0000${normalize(ref.title)}`;
}

function normalize(value: string): string {
  return value.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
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

    const merged = new Map<string, { track: Track; sources: string[]; weight: number }>();
    const failures: ProviderFailure[] = [];

    for (const result of settled) {
      if ("error" in result) {
        failures.push({ providerId: result.entry.provider.id, error: result.error });
        continue;
      }
      const { entry, tracks } = result;
      const seenByThisProvider = new Set<string>();
      for (const track of tracks) {
        const key = trackKey(track);
        if (seenByThisProvider.has(key)) continue;
        seenByThisProvider.add(key);
        const existing = merged.get(key);
        if (existing === undefined) {
          merged.set(key, {
            track,
            sources: [entry.provider.id],
            weight: entry.weight,
          });
        } else {
          existing.track = mergeTracks(existing.track, track);
          existing.sources.push(entry.provider.id);
          existing.weight += entry.weight;
        }
      }
    }

    const candidates = [...merged.values()]
      .map((c, index) => ({ c, index }))
      .sort((a, b) => b.c.weight - a.c.weight || a.index - b.index)
      .map(({ c }) => c);

    return { candidates, failures };
  }
}

/** Unions tags and external ids; the first provider's scalar fields win unless missing. */
function mergeTracks(a: Track, b: Track): Track {
  const tags = [...new Set([...a.tags, ...b.tags])];
  const country = a.country ?? b.country;
  const language = a.language ?? b.language;
  return {
    title: a.title,
    artist: a.artist,
    tags,
    ...(country !== undefined ? { country } : {}),
    ...(language !== undefined ? { language } : {}),
    externalIds: { ...b.externalIds, ...a.externalIds },
  };
}
