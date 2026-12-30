import { isOtherVersion, normalizeText, workTitle } from "@harmora/core";
import type { Artist, Provider, Release, ReleaseKind, Track, TrackRef } from "@harmora/core";
import { QuotaBusyError, createDeezerQuota } from "./quota.ts";
import type { Quota } from "./quota.ts";

const DEFAULT_BASE_URL = "https://api.deezer.com";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_LIMIT = 100;
const QUOTA_CODE = 4;
/** Deezer allows 50 requests per 5 seconds. */
const QUOTA_WAIT_MS = 5_000;
const MAX_CACHED_IDS = 1000;

export interface DeezerOptions {
  /** Injectable for tests or proxies. Defaults to the global fetch. */
  readonly fetch?: typeof fetch;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  /** Injectable so tests don't wait out the quota window. */
  readonly sleep?: (ms: number) => Promise<void>;
  /**
   * The request allowance. Share one with anything else that calls api.deezer.com
   * (see `quotaFetch`) so they count against the same limit. Default: its own.
   */
  readonly quota?: Quota;
}

/** Thrown for Deezer API errors, which usually arrive with HTTP 200. */
export class DeezerError extends Error {
  readonly code: number | undefined;

  constructor(message: string, code?: number) {
    super(message);
    this.name = "DeezerError";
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

function items(body: unknown): Json[] {
  return isRecord(body) && Array.isArray(body.data) ? body.data.filter(isRecord) : [];
}

function ids(id: unknown): Readonly<Record<string, string>> {
  return typeof id === "number" ? { deezer: String(id) } : {};
}

/** Where Deezer's chart titles differ from the standard English country name. */
const CHART_NAMES: Record<string, string> = {
  US: "USA",
  GB: "UK",
  TR: "Turkey",
  CZ: "Czech Republic",
  CI: "Ivory Coast",
};

/** Deezer's rank runs from 0 to about a million for the biggest hits. */
const MAX_RANK = 1_000_000;

function toTracks(body: unknown, tags: readonly string[] = []): Track[] {
  return items(body).flatMap((raw) => {
    const title = str(raw.title);
    const artist = isRecord(raw.artist) ? str(raw.artist.name) : undefined;
    if (title === undefined || artist === undefined) return [];
    const artworkUrl = isRecord(raw.album) ? str(raw.album.cover_big) : undefined;
    const album = isRecord(raw.album) ? str(raw.album.title) : undefined;
    const previewUrl = str(raw.preview);
    // Deezer reports the full length in whole seconds; 0 or junk means it doesn't know.
    const durationSeconds =
      typeof raw.duration === "number" && Number.isFinite(raw.duration) && raw.duration > 0
        ? Math.round(raw.duration)
        : undefined;
    const popularity =
      typeof raw.rank === "number" && raw.rank > 0 ? Math.min(raw.rank / MAX_RANK, 1) : undefined;
    return [
      {
        title,
        artist,
        tags,
        ...(artworkUrl ? { artworkUrl } : {}),
        ...(album ? { album } : {}),
        ...(previewUrl ? { previewUrl } : {}),
        ...(durationSeconds !== undefined && durationSeconds > 0 ? { durationSeconds } : {}),
        ...(typeof raw.explicit_lyrics === "boolean" ? { explicit: raw.explicit_lyrics } : {}),
        ...(popularity !== undefined ? { popularity } : {}),
        externalIds: ids(raw.id),
      },
    ];
  });
}

const RELEASE_KINDS: Record<string, ReleaseKind> = { album: "album", single: "single", ep: "ep" };

/** Deezer lists compilations too, and dates such as 0000-00-00 for releases it can't date; both are left out. */
function toReleases(body: unknown, artist: string): Release[] {
  return items(body).flatMap((raw) => {
    const title = str(raw.title);
    const releasedOn = str(raw.release_date);
    if (title === undefined || releasedOn === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(releasedOn)) return [];
    if (Number.isNaN(Date.parse(releasedOn))) return [];
    const type = str(raw.record_type);
    if (type === "compile") return [];
    const kind = type === undefined ? undefined : RELEASE_KINDS[type];
    const artworkUrl = str(raw.cover_big);
    return [
      {
        artist,
        title,
        releasedOn,
        ...(kind ? { kind } : {}),
        ...(artworkUrl ? { artworkUrl } : {}),
        ...(typeof raw.explicit_lyrics === "boolean" ? { explicit: raw.explicit_lyrics } : {}),
        externalIds: ids(raw.id),
      },
    ];
  });
}

function checkLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`limit must be a positive integer, got ${limit}`);
  }
  return Math.min(limit, MAX_LIMIT);
}

/**
 * Deezer's public catalogue: free, no key or account. Deezer has no per-track
 * similarity or per-track tags (album genres stand in), so similar tracks come from the artist's radio, and tags
 * and country charts come from playlists.
 */
export function createDeezerProvider(options: DeezerOptions = {}): Provider {
  const doFetch = options.fetch ?? globalThis.fetch;
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
  const artistIds = new Map<string, number>();

  const quota = options.quota ?? createDeezerQuota({ sleep });
  /** Waits until another request fits in the quota window; fails at once if too many already wait. */
  async function takeSlot(): Promise<void> {
    try {
      await quota.take();
    } catch (error) {
      if (error instanceof QuotaBusyError) throw new DeezerError("Deezer is busy: too many requests waiting", QUOTA_CODE);
      throw error;
    }
  }

  async function call(path: string, params: Record<string, string | number> = {}, retry = true): Promise<unknown> {
    const url = new URL(`${baseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    await takeSlot();
    const response = await doFetch(url, { headers: { "accept-language": "en" }, signal: AbortSignal.timeout(timeoutMs) });
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new DeezerError(`Deezer ${path} returned a non-JSON response (HTTP ${response.status})`);
    }
    if (isRecord(body) && isRecord(body.error)) {
      const code = typeof body.error.code === "number" ? body.error.code : undefined;
      if (code === QUOTA_CODE && retry) {
        await sleep(QUOTA_WAIT_MS);
        return call(path, params, false);
      }
      throw new DeezerError(str(body.error.message) ?? `Deezer ${path} failed`, code);
    }
    if (!response.ok) throw new DeezerError(`Deezer ${path} failed with HTTP ${response.status}`);
    return body;
  }

  /** The id of the artist with exactly this name, else Deezer's best match. */
  const searching = new Map<string, Promise<number | undefined>>();

  /** As `findArtistId`, sharing one search between callers asking at the same time. */
  function artistId(name: string): Promise<number | undefined> {
    const key = normalizeText(name);
    let pending = searching.get(key);
    if (pending === undefined) {
      pending = findArtistId(name).finally(() => searching.delete(key));
      searching.set(key, pending);
    }
    return pending;
  }

  async function findArtistId(name: string): Promise<number | undefined> {
    const key = normalizeText(name);
    if (key === "") return undefined;
    const cached = artistIds.get(key);
    if (cached !== undefined) return cached;
    const found = items(await call("/search/artist", { q: name, limit: 10 }));
    const match = found.find((a) => normalizeText(str(a.name) ?? "") === key) ?? found[0];
    const id = typeof match?.id === "number" ? match.id : undefined;
    if (id !== undefined) {
      if (artistIds.size >= MAX_CACHED_IDS) artistIds.clear();
      artistIds.set(key, id);
    }
    return id;
  }

  async function playlistTracks(playlist: Json | undefined, limit: number, tags: readonly string[] = []) {
    if (typeof playlist?.id !== "number") return [];
    return toTracks(await call(`/playlist/${playlist.id}/tracks`, { limit }), tags);
  }

  return {
    id: "deezer",

    /** Deezer only tags albums, so these are the genres of the track's album. */
    async tagsForTrack(track: TrackRef) {
      const clean = (value: string) => value.replaceAll('"', " ");
      const q = `artist:"${clean(track.artist)}" track:"${clean(track.title)}"`;
      const [found] = items(await call("/search", { q, limit: 1 }));
      const albumId = isRecord(found?.album) ? found.album.id : undefined;
      if (typeof albumId !== "number") return [];
      const album = await call(`/album/${albumId}`);
      const genres = isRecord(album) ? items(album.genres) : [];
      return genres.flatMap((g) => str(g.name)?.toLowerCase() ?? []);
    },

    async similarTracks(seed: TrackRef, limit: number) {
      const max = checkLimit(limit);
      const id = await artistId(seed.artist);
      if (id === undefined) return [];
      const title = normalizeText(seed.title);
      const radio = toTracks(await call(`/artist/${id}/radio`, { limit: max }));
      return radio.filter((t) => normalizeText(t.title) !== title).slice(0, max);
    },

    async similarArtists(artist: string, limit: number): Promise<readonly Artist[]> {
      const max = checkLimit(limit);
      const id = await artistId(artist);
      if (id === undefined) return [];
      return items(await call(`/artist/${id}/related`, { limit: max })).flatMap((raw) => {
        const name = str(raw.name);
        return name === undefined ? [] : [{ name, tags: [], externalIds: ids(raw.id) }];
      });
    },

    async artistTopTracks(artist: string, limit: number) {
      const max = checkLimit(limit);
      const id = await artistId(artist);
      if (id === undefined) return [];
      // The list also has songs led by other artists that this one only features on.
      const top = items(await call(`/artist/${id}/top`, { limit: max }));
      return toTracks({ data: top.filter((t) => !isRecord(t.artist) || t.artist.id === undefined || t.artist.id === id) });
    },

    async artistReleases(artist: string, limit: number) {
      const max = checkLimit(limit);
      const id = await artistId(artist);
      if (id === undefined) return [];
      const found = toReleases(await call(`/artist/${id}/albums`, { limit: MAX_LIMIT }), artist);
      return found.sort((a, b) => b.releasedOn.localeCompare(a.releasedOn)).slice(0, max);
    },

    async tracksByTag(tag: string, limit: number) {
      const max = checkLimit(limit);
      const [playlist] = items(await call("/search/playlist", { q: tag, limit: 1 }));
      return playlistTracks(playlist, max, [tag]);
    },

    /** Only Deezer's own "Top <Country>" playlists count; not every country has one. */
    async chartsByCountry(country: string, limit: number) {
      const max = checkLimit(limit);
      if (!/^[A-Za-z]{2}$/.test(country)) {
        throw new RangeError(`Expected an ISO 3166-1 alpha-2 country code, got "${country}"`);
      }
      const code = country.toUpperCase();
      const title = `top ${CHART_NAMES[code] ?? regionNames.of(code)}`;
      const found = items(await call("/search/playlist", { q: title, limit: 10 }));
      const official = found.find(
        (p) =>
          normalizeText(str(p.title) ?? "") === normalizeText(title) &&
          isRecord(p.user) &&
          str(p.user.name)?.startsWith("Deezer"),
      );
      return playlistTracks(official, max);
    },

    async searchArtists(query: string, limit: number): Promise<readonly Artist[]> {
      const found = items(await call("/search/artist", { q: query, limit: checkLimit(limit) }));
      return found.flatMap((raw) => {
        const name = str(raw.name);
        return name === undefined ? [] : [{ name, tags: [], externalIds: ids(raw.id) }];
      });
    },

    /** Deezer has no cover relations, so these are only songs with the same title. */
    async trackVersions(track: TrackRef, limit: number) {
      const max = checkLimit(limit);
      const title = workTitle(track.title).replaceAll('"', " ");
      const found = toTracks(await call("/search", { q: `track:"${title}"`, limit: MAX_LIMIT }));
      const byArtist = new Map<string, Track>();
      for (const t of found) {
        const key = normalizeText(t.artist);
        if (isOtherVersion(track, t) && !byArtist.has(key)) byArtist.set(key, t);
      }
      return [...byArtist.values()].slice(0, max).map((t) => ({ track: t, confirmed: false }));
    },

    async previewUrl(track: Track) {
      const id = track.externalIds.deezer;
      if (id === undefined || !/^\d+$/.test(id)) return undefined;
      const body = await call(`/track/${id}`);
      return isRecord(body) ? str(body.preview) : undefined;
    },

    async search(query: string, limit: number) {
      return toTracks(await call("/search", { q: query, limit: checkLimit(limit) }));
    },
  };
}
