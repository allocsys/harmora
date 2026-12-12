import type { Provider, ProviderCapability } from "./provider.ts";

const DEFAULT_TTL_MS = 60 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 1000;

export interface CacheOptions {
  /** How long an answer stays fresh. Default one hour. */
  readonly ttlMs?: number;
  /** Least recently used answers are dropped beyond this. Default 1000. */
  readonly maxEntries?: number;
  /** Clock, injectable for tests. */
  readonly now?: () => number;
}

interface Entry {
  readonly value: Promise<unknown>;
  expiresAt: number;
}

const CAPABILITIES: Record<ProviderCapability, true> = {
  similarTracks: true,
  similarArtists: true,
  artistTopTracks: true,
  artistInfo: true,
  tagsForTrack: true,
  tracksByTag: true,
  chartsByCountry: true,
  search: true,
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

  function cached(key: string, load: () => Promise<unknown>): Promise<unknown> {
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
        entry.expiresAt = now() + ttlMs;
      },
      () => {
        if (entries.get(key) === entry) entries.delete(key);
      },
    );
    return entry.value;
  }

  const wrapped: Record<string, unknown> = { id: provider.id };
  for (const name of Object.keys(CAPABILITIES) as ProviderCapability[]) {
    const method = provider[name] as ((...args: unknown[]) => Promise<unknown>) | undefined;
    if (method === undefined) continue;
    wrapped[name] = (...args: unknown[]) =>
      cached(JSON.stringify([name, ...args]), async () => method.apply(provider, args));
  }
  return wrapped as unknown as Provider;
}
