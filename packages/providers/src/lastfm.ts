import type { Artist, Provider, Track, TrackRef } from "@harmora/core";

const DEFAULT_BASE_URL = "https://ws.audioscrobbler.com/2.0/";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_LIMIT = 1000;

export interface LastFmOptions {
  readonly apiKey: string;
  /** Injectable for tests or proxies. Defaults to the global fetch. */
  readonly fetch?: typeof fetch;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  /**
   * Overrides for the Last.fm country name used by chartsByCountry, keyed by
   * ISO 3166-1 alpha-2 code, e.g. { IR: "Iran" }. Last.fm expects an ISO 3166-1
   * country *name*, not a code; names default to English CLDR region names.
   */
  readonly countryNames?: Readonly<Record<string, string>>;
}

/** Thrown for Last.fm API errors, including ones returned with HTTP 200. */
export class LastFmError extends Error {
  readonly code: number | undefined;

  constructor(message: string, code?: number) {
    super(message);
    this.name = "LastFmError";
    this.code = code;
  }
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** Last.fm's JSON collapses one-element lists into a bare object. */
function toArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null || value === "") return [];
  return [value];
}

function pick(root: unknown, ...path: string[]): unknown {
  let node = root;
  for (const key of path) {
    if (!isRecord(node)) return undefined;
    node = node[key];
  }
  return node;
}

function mbidIds(mbid: unknown): Readonly<Record<string, string>> {
  const id = str(mbid);
  return id === undefined ? {} : { musicbrainz: id };
}

function toTrack(raw: unknown, tags: readonly string[] = []): Track | undefined {
  if (!isRecord(raw)) return undefined;
  const title = str(raw.name);
  // Most methods nest the artist as an object; track.search returns a plain string.
  const artist = isRecord(raw.artist) ? str(raw.artist.name) : str(raw.artist);
  if (title === undefined || artist === undefined) return undefined;
  return { title, artist, tags, externalIds: mbidIds(raw.mbid) };
}

function toArtist(raw: unknown): Artist | undefined {
  if (!isRecord(raw)) return undefined;
  const name = str(raw.name);
  if (name === undefined) return undefined;
  return { name, tags: [], externalIds: mbidIds(raw.mbid) };
}

function compact<T>(items: readonly (T | undefined)[]): T[] {
  return items.filter((item): item is T => item !== undefined);
}

function checkLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new RangeError(`limit must be an integer between 1 and ${MAX_LIMIT}, got ${limit}`);
  }
  return limit;
}

/**
 * Last.fm data provider. Normalizes responses into core's Track/Artist shapes;
 * raw API data never leaves this file. Configuration (including the API key) is
 * passed in by the caller, so this reads no environment and fits any host.
 */
export function createLastFmProvider(options: LastFmOptions): Provider {
  const apiKey = options.apiKey.trim();
  if (apiKey === "") throw new Error("Last.fm apiKey must not be empty");
  const doFetch = options.fetch ?? globalThis.fetch;
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

  async function call(method: string, params: Record<string, string | number>): Promise<unknown> {
    const url = new URL(baseUrl);
    url.searchParams.set("method", method);
    url.searchParams.set("api_key", apiKey);
    url.searchParams.set("format", "json");
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, String(value));
    }

    const response = await doFetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new LastFmError(`Last.fm ${method} returned a non-JSON response (HTTP ${response.status})`);
    }
    if (isRecord(body) && typeof body.error === "number") {
      throw new LastFmError(str(body.message) ?? `Last.fm error ${body.error}`, body.error);
    }
    if (!response.ok) {
      throw new LastFmError(`Last.fm ${method} failed with HTTP ${response.status}`);
    }
    return body;
  }

  function countryName(code: string): string {
    if (!/^[A-Za-z]{2}$/.test(code)) {
      throw new RangeError(`Expected an ISO 3166-1 alpha-2 country code, got "${code}"`);
    }
    const upper = code.toUpperCase();
    const override = options.countryNames?.[upper];
    if (override !== undefined) return override;
    const name = regionNames.of(upper);
    if (name === undefined || name === upper || name === "Unknown Region") {
      throw new RangeError(`Unknown country code "${code}"`);
    }
    return name;
  }

  return {
    id: "lastfm",

    async similarTracks(seed: TrackRef, limit: number) {
      const data = await call("track.getsimilar", {
        artist: seed.artist,
        track: seed.title,
        limit: checkLimit(limit),
        autocorrect: 1,
      });
      return compact(toArray(pick(data, "similartracks", "track")).map((t) => toTrack(t)));
    },

    async similarArtists(artist: string, limit: number) {
      const data = await call("artist.getsimilar", {
        artist,
        limit: checkLimit(limit),
        autocorrect: 1,
      });
      return compact(toArray(pick(data, "similarartists", "artist")).map(toArtist));
    },

    async artistTopTracks(artist: string, limit: number) {
      const data = await call("artist.gettoptracks", {
        artist,
        limit: checkLimit(limit),
        autocorrect: 1,
      });
      return compact(toArray(pick(data, "toptracks", "track")).map((t) => toTrack(t)));
    },

    async tagsForTrack(track: TrackRef) {
      const data = await call("track.gettoptags", {
        artist: track.artist,
        track: track.title,
        autocorrect: 1,
      });
      return compact(toArray(pick(data, "toptags", "tag")).map((t) => (isRecord(t) ? str(t.name) : undefined)));
    },

    async tracksByTag(tag: string, limit: number) {
      const data = await call("tag.gettoptracks", { tag, limit: checkLimit(limit) });
      return compact(toArray(pick(data, "tracks", "track")).map((t) => toTrack(t, [tag])));
    },

    async chartsByCountry(country: string, limit: number) {
      const name = countryName(country);
      const data = await call("geo.gettoptracks", { country: name, limit: checkLimit(limit) });
      const list = pick(data, "tracks", "track") ?? pick(data, "toptracks", "track");
      return compact(toArray(list).map((t) => toTrack(t)));
    },

    async search(query: string, limit: number) {
      const data = await call("track.search", { track: query, limit: checkLimit(limit) });
      return compact(toArray(pick(data, "results", "trackmatches", "track")).map((t) => toTrack(t)));
    },
  };
}
