import { normalizeText } from "./normalize.ts";
import type { Provider, ProviderCapability } from "./provider.ts";
import type { ArtistInfo } from "./types.ts";

const DEFAULT_TTL_MS = 60 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 1000;

export interface CacheOptions {
  /** How long an answer stays fresh. Default one hour. */
  readonly ttlMs?: number;
  /** Longer or shorter freshness for particular capabilities. */
  readonly ttlByCapability?: Partial<Record<ProviderCapability, number>>;
  /** Least recently used answers are dropped beyond this. Default 1000. */
  readonly maxEntries?: number;
  /** Clock, injectable for tests. */
  readonly now?: () => number;
}

interface Entry {
  readonly value: Promise<unknown>;
  expiresAt: number;
}

/** Preview links expire within minutes and lyrics are never kept, so those capabilities are passed through, never cached. */
const CAPABILITIES: Record<Exclude<ProviderCapability, "previewUrl" | "lyrics">, true> = {
  similarTracks: true,
  similarArtists: true,
  artistTopTracks: true,
  artistInfo: true,
  artistReleases: true,
  trackVersions: true,
  tagsForTrack: true,
  tracksByTag: true,
  chartsByCountry: true,
  search: true,
  searchArtists: true,
};

/**
 * Wraps a provider with an in-memory cache, to save quota and time. Identical
 * calls that overlap share one request. Failures are never cached. Only the
 * capabilities the provider implements are exposed.
 */
export function withCache(provider: Provider, options: CacheOptions = {}): Provider {
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const now = options.now ?? Date.now;
  if (!(ttlMs > 0)) throw new RangeError(`ttlMs must be positive, got ${ttlMs}`);
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError(`maxEntries must be a positive integer, got ${maxEntries}`);
  }
  // Insertion order doubles as recency order.
  const entries = new Map<string, Entry>();

  function cached(key: string, ttl: number, load: () => Promise<unknown>): Promise<unknown> {
    const hit = entries.get(key);
    entries.delete(key);
    if (hit !== undefined && hit.expiresAt > now()) {
      entries.set(key, hit);
      return hit.value;
    }
    const entry: Entry = { value: load(), expiresAt: Number.POSITIVE_INFINITY };
    entries.set(key, entry);
    if (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    entry.value.then(
      () => {
        entry.expiresAt = now() + ttl;
      },
      () => {
        if (entries.get(key) === entry) entries.delete(key);
      },
    );
    return entry.value;
  }

  const wrapped: Record<string, unknown> = { id: provider.id };
  for (const name of Object.keys(CAPABILITIES) as (keyof typeof CAPABILITIES)[]) {
    const method = provider[name] as ((...args: unknown[]) => Promise<unknown>) | undefined;
    if (method === undefined) continue;
    wrapped[name] = (...args: unknown[]) =>
      cached(JSON.stringify([name, ...args]), options.ttlByCapability?.[name] ?? ttlMs, async () => method.apply(provider, args));
  }
  if (provider.previewUrl) wrapped.previewUrl = provider.previewUrl.bind(provider);
  if (provider.lyrics) wrapped.lyrics = provider.lyrics.bind(provider);
  return wrapped as unknown as Provider;
}

/** Remembers artist info across restarts. `info` is null for an artist nobody knows. */
export interface ArtistInfoStore {
  get(key: string): Promise<{ readonly info: ArtistInfo | null; readonly fetchedAt: number } | undefined>;
  set(key: string, info: ArtistInfo | null, fetchedAt: number): Promise<void>;
}

const DEFAULT_PERSIST_MS = 30 * 24 * 60 * 60 * 1000;

/** Answers `artistInfo` from the store when it can. A broken store never breaks a lookup. */
export function withStoredArtistInfo(
  provider: Provider,
  store: ArtistInfoStore,
  options: { readonly ttlMs?: number; readonly now?: () => number } = {},
): Provider {
  const lookup = provider.artistInfo?.bind(provider);
  if (lookup === undefined) return provider;
  const ttlMs = options.ttlMs ?? DEFAULT_PERSIST_MS;
  const now = options.now ?? Date.now;
  return {
    ...provider,
    async artistInfo(artist: string) {
      const key = `${provider.id}:${normalizeText(artist)}`;
      const saved = await store.get(key).catch(() => undefined);
      if (saved !== undefined && now() - saved.fetchedAt < ttlMs) return saved.info ?? undefined;
      const info = await lookup(artist);
      await store.set(key, info ?? null, now()).catch(() => {});
      return info;
    },
  };
}
