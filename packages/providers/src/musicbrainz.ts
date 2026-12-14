import { isOtherVersion, normalizeText, workTitle } from "@harmora/core";
import type { Artist, ArtistInfo, Provider, Track, TrackRef } from "@harmora/core";

const DEFAULT_BASE_URL = "https://musicbrainz.org/ws/2/";
const DEFAULT_TIMEOUT_MS = 10_000;
/** MusicBrainz allows about one request per second per client; stay just under. */
const DEFAULT_MIN_INTERVAL_MS = 1100;
/** MusicBrainz answers 503 (and sometimes 429) when it is rate limiting or busy. */
const RETRYABLE_STATUSES = new Set([429, 503]);
const DEFAULT_MAX_RETRIES = 2;
/** Requests allowed to wait at one a second: the longest line is about this many seconds. */
const DEFAULT_MAX_QUEUED = 20;
/**
 * A request still waiting after this long is dropped when its turn comes. Callers
 * give up within a couple of seconds, so work started past this only costs the
 * shared one-a-second budget; the answer would be for someone who has moved on.
 */
const DEFAULT_MAX_WAIT_MS = 8000;
const DEFAULT_RETRY_DELAY_MS = 2000;
const MAX_RETRY_DELAY_MS = 10_000;
const MAX_LIMIT = 100;
const ARTIST_MATCHES = 10;
/** Artists asked about in one request when several are waiting. */
const ARTIST_BATCH = 8;
/** Placeholder "countries" MusicBrainz uses for worldwide, Europe and unknown. */
const NON_COUNTRIES = new Set(["XW", "XE", "XU"]);

export interface MusicBrainzOptions {
  /**
   * Identifies the application, as MusicBrainz requires, e.g.
   * "Harmora/0.1 (https://github.com/allocsys/harmora)".
   */
  readonly userAgent: string;
  /** Injectable for tests or proxies. Defaults to the global fetch. */
  readonly fetch?: typeof fetch;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  /**
   * Minimum time between request starts. Lower it only for a mirror that
   * permits it. The limit is per provider instance, so share one instance.
   */
  readonly minIntervalMs?: number;
  /** Extra attempts after a 429 or 503 response (0 disables retrying). Default 2. */
  readonly maxRetries?: number;
  /** Wait before the first retry, doubled each time; a Retry-After header wins. Default 2000. */
  readonly retryDelayMs?: number;
  /** Clock and timer, injectable for tests. */
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Requests allowed to wait for their turn; past it a call fails at once instead of queueing. */
  readonly maxQueued?: number;
  /** A request that has waited longer than this for its turn is dropped without being sent. Default 8000. */
  readonly maxWaitMs?: number;
}

/** Thrown for failed or unreadable MusicBrainz responses. */
export class MusicBrainzError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "MusicBrainzError";
    this.status = status;
  }
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function records(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** Tag names, most voted first. Tags voted down to zero or below are dropped. */
function tagNames(raw: unknown): string[] {
  return records(raw)
    .map((tag) => ({ name: str(tag.name), count: typeof tag.count === "number" ? tag.count : 1 }))
    .filter((tag): tag is { name: string; count: number } => tag.name !== undefined && tag.count > 0)
    .sort((a, b) => b.count - a.count)
    .map((tag) => tag.name);
}

/** The full credited name, e.g. "A feat. B". */
function creditedArtist(raw: unknown): string | undefined {
  const credit = records(raw)
    .map((part) => {
      const name = typeof part.name === "string" ? part.name : isRecord(part.artist) ? part.artist.name : "";
      const join = typeof part.joinphrase === "string" ? part.joinphrase : "";
      return `${String(name ?? "")}${join}`;
    })
    .join("");
  return str(credit);
}

function toTrack(raw: Json, extraTags: readonly string[] = []): Track | undefined {
  const title = str(raw.title);
  const artist = creditedArtist(raw["artist-credit"]);
  if (title === undefined || artist === undefined) return undefined;
  const id = str(raw.id);
  // "1975", "1975-03" or "1975-03-21"
  const year = Number(str(raw["first-release-date"])?.match(/^\d{4}/)?.[0]);
  return {
    title,
    artist,
    tags: [...new Set([...extraTags, ...tagNames(raw.tags)])],
    ...(year > 0 ? { year } : {}),
    externalIds: id === undefined ? {} : { musicbrainz: id },
  };
}

function toTracks(data: unknown, extraTags?: readonly string[]): Track[] {
  return records(isRecord(data) ? data.recordings : undefined)
    .map((raw) => toTrack(raw, extraTags))
    .filter((track): track is Track => track !== undefined);
}

function aliasNames(raw: Json): string[] {
  return records(raw.aliases)
    .map((alias) => str(alias.name))
    .filter((name): name is string => name !== undefined);
}

/**
 * Picks the highest-scoring result whose name, sort name or an alias equals the
 * query after normalization. Fuzzy hits are ignored: attaching another artist's
 * country and aliases is worse than knowing nothing.
 */
function bestArtist(data: unknown, query: string): Json | undefined {
  const wanted = normalizeText(query);
  const score = (raw: Json): number => Number(raw.score) || 0;
  return records(isRecord(data) ? data.artists : undefined)
    .filter((raw) =>
      [str(raw.name), str(raw["sort-name"]), ...aliasNames(raw)].some(
        (name) => name !== undefined && normalizeText(name) === wanted,
      ),
    )
    .sort((a, b) => score(b) - score(a))[0];
}

function toArtistInfo(raw: Json): ArtistInfo | undefined {
  const name = str(raw.name);
  if (name === undefined) return undefined;

  const seen = new Set([normalizeText(name)]);
  const aliases = aliasNames(raw).filter((alias) => {
    const key = normalizeText(alias);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const country = str(raw.country)?.toUpperCase();
  const id = str(raw.id);
  return {
    name,
    aliases,
    tags: tagNames(raw.tags),
    ...(country !== undefined && !NON_COUNTRIES.has(country) ? { country } : {}),
    externalIds: id === undefined ? {} : { musicbrainz: id },
  };
}

/** A quoted Lucene phrase; inside quotes only backslash and quote are special. */
function phrase(value: string): string {
  return `"${value.replace(/[\\"]/g, "\\$&")}"`;
}

/** Escapes Lucene syntax and lowercases operators so user text is only text. */
function escapeQuery(value: string): string {
  return value
    .replace(/[+\-!(){}[\]^"~*?:\\/&|]/g, "\\$&")
    .replace(/\b(AND|OR|NOT)\b/g, (operator) => operator.toLowerCase());
}

function checkLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new RangeError(`limit must be an integer between 1 and ${MAX_LIMIT}, got ${limit}`);
  }
  return limit;
}

/**
 * MusicBrainz data provider: artist origin and aliases (including other
 * scripts), tag picks and recording search. Needs no API key. Requests are
 * spaced out to respect the rate limit, so calls may wait their turn.
 */
export function createMusicBrainzProvider(options: MusicBrainzOptions): Provider {
  const userAgent = options.userAgent.trim();
  if (userAgent === "") throw new Error("MusicBrainz userAgent must not be empty");
  const doFetch = options.fetch ?? globalThis.fetch;
  const base = options.baseUrl ?? DEFAULT_BASE_URL;
  const baseUrl = base.endsWith("/") ? base : `${base}/`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES));
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const maxQueued = options.maxQueued ?? DEFAULT_MAX_QUEUED;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  /** Retry-After (in seconds) if sent, otherwise exponential backoff; always capped. */
  function retryDelay(response: Response, attempt: number): number {
    const seconds = Number(response.headers.get("retry-after"));
    const wanted = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : retryDelayMs * 2 ** attempt;
    return Math.min(wanted, MAX_RETRY_DELAY_MS);
  }

  let turn: Promise<void> = Promise.resolve();
  let nextStart = 0;
  let queued = 0;

  /**
   * Resolves when the caller may start its request; callers queue in order. The
   * result gives the turn back, for a caller that ends up sending nothing.
   */
  function waitForTurn(): Promise<() => void> {
    // A caller that stopped waiting leaves its request in the line, so the line is
    // kept short: past it, fail at once and let the caller go without.
    if (queued >= maxQueued) return Promise.reject(new MusicBrainzError("MusicBrainz is busy: too many requests waiting", 429));
    queued++;
    const mine = turn.then(async () => {
      queued--;
      const previous = nextStart;
      const delay = nextStart - now();
      if (delay > 0) await sleep(delay);
      nextStart = now() + minIntervalMs;
      return () => {
        nextStart = previous;
      };
    });
    // A failed timer must not block everyone queued behind it.
    turn = mine.then(
      () => {},
      () => {},
    );
    return mine;
  }

  /**
   * `request` is read once it is this call's turn, so it can gather what queued up
   * meanwhile; it returns undefined when there is nothing left to ask, and then no
   * request is sent and the turn is given back.
   */
  async function fetchEntity(
    entity: string,
    request: () => Record<string, string | number> | undefined,
  ): Promise<unknown> {
    const url = new URL(entity, baseUrl);
    const asked = now();

    let response: Response;
    for (let attempt = 0; ; attempt++) {
      const giveBack = await waitForTurn();
      if (attempt === 0) {
        if (now() - asked > maxWaitMs) {
          giveBack();
          throw new MusicBrainzError("MusicBrainz request dropped: it waited too long for its turn", 408);
        }
        const wanted = request();
        if (wanted === undefined) {
          giveBack();
          return undefined;
        }
        for (const [key, value] of Object.entries(wanted)) url.searchParams.set(key, String(value));
        url.searchParams.set("fmt", "json");
      }
      response = await doFetch(url, {
        headers: { "user-agent": userAgent, accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!RETRYABLE_STATUSES.has(response.status) || attempt >= maxRetries) break;
      // Drain the body so the connection can be reused, then back off.
      await response.body?.cancel().catch(() => {});
      await sleep(retryDelay(response, attempt));
    }
    if (!response.ok) {
      throw new MusicBrainzError(`MusicBrainz ${entity} request failed with HTTP ${response.status}`, response.status);
    }
    try {
      return await response.json();
    } catch {
      throw new MusicBrainzError(`MusicBrainz ${entity} request returned a non-JSON response`, response.status);
    }
  }

  interface Waiting {
    readonly name: string;
    readonly at: number;
    readonly resolve: (info: ArtistInfo | undefined | Promise<ArtistInfo | undefined>) => void;
    readonly reject: (error: unknown) => void;
  }
  const waiting: Waiting[] = [];

  const clause = (name: string) => `artist:${phrase(name)} OR alias:${phrase(name)}`;

  function matchFor(data: unknown, name: string): ArtistInfo | undefined {
    const match = bestArtist(data, name);
    return match === undefined ? undefined : toArtistInfo(match);
  }

  async function lookUpAlone(name: string): Promise<ArtistInfo | undefined> {
    return matchFor(await fetchEntity("artist", () => ({ query: clause(name), limit: ARTIST_MATCHES })), name);
  }

  /** One request for everyone waiting (up to a batch) when the turn comes. */
  async function flush(): Promise<void> {
    let batch: Waiting[] = [];
    let taken = false;
    const take = () => {
      taken = true;
      batch = waiting.splice(0, ARTIST_BATCH);
    };
    try {
      const data = await fetchEntity("artist", () => {
        take();
        // Asked about too long ago: the caller has moved on, so don't spend the turn on it.
        const stale = batch.filter((w) => now() - w.at > maxWaitMs);
        for (const w of stale) w.reject(new MusicBrainzError("MusicBrainz request dropped: it waited too long for its turn", 408));
        batch = batch.filter((w) => !stale.includes(w));
        if (batch.length === 0) return undefined;
        return {
          query: batch.map((w) => clause(w.name)).join(" OR "),
          limit: batch.length === 1 ? ARTIST_MATCHES : MAX_LIMIT,
        };
      });
      if (data !== undefined) {
        // If results were cut off, a missing name may just have been crowded out.
        const cut = isRecord(data) && Number(data.count) > records(data.artists).length;
        for (const { name, resolve } of batch) {
          const info = matchFor(data, name);
          resolve(info === undefined && cut && batch.length > 1 ? lookUpAlone(name) : info);
        }
      }
    } catch (error) {
      if (!taken) take();
      for (const { reject } of batch) reject(error);
    }
    if (waiting.length > 0) return flush();
    flushing = false;
  }

  let flushing = false;
  function lookUp(name: string): Promise<ArtistInfo | undefined> {
    return new Promise((resolve, reject) => {
      waiting.push({ name, at: now(), resolve, reject });
      if (flushing) return;
      flushing = true;
      void flush();
    });
  }

  return {
    id: "musicbrainz",

    async artistInfo(artist: string) {
      const name = artist.trim();
      return name === "" ? undefined : lookUp(name);
    },

    async tracksByTag(tag: string, limit: number) {
      checkLimit(limit);
      const name = tag.trim();
      if (name === "") return [];
      return toTracks(await fetchEntity("recording", () => ({ query: `tag:${phrase(name)}`, limit })), [name]);
    },

    async searchArtists(query: string, limit: number): Promise<readonly Artist[]> {
      checkLimit(limit);
      const text = query.trim();
      if (text === "") return [];
      const data = await fetchEntity("artist", () => ({ query: escapeQuery(text), limit }));
      return records(isRecord(data) ? data.artists : undefined)
        .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
        .flatMap((raw) => {
          const info = toArtistInfo(raw);
          return info === undefined
            ? []
            : [
                {
                  name: info.name,
                  aliases: info.aliases,
                  tags: info.tags,
                  ...(info.country !== undefined ? { country: info.country } : {}),
                  externalIds: info.externalIds,
                },
              ];
        });
    },

    /** Recordings linked to the same work: the song, then its work, then everyone who recorded it. */
    async trackVersions(track: TrackRef, limit: number) {
      checkLimit(limit);
      const title = workTitle(track.title);
      const artist = track.artist.trim();
      if (title === "" || artist === "") return [];
      const matches = toTracks(
        await fetchEntity("recording", () => ({
          query: `recording:${phrase(title)} AND artist:${phrase(artist)}`,
          limit: ARTIST_MATCHES,
        })),
      );
      const own = matches.find(
        (t) => workTitle(t.title) === title && normalizeText(t.artist) === normalizeText(artist),
      )?.externalIds.musicbrainz;
      if (own === undefined) return [];
      const recording = await fetchEntity(`recording/${encodeURIComponent(own)}`, () => ({ inc: "work-rels" }));
      const work = records(isRecord(recording) ? recording.relations : undefined)
        .map((r) => (isRecord(r.work) ? str(r.work.id) : undefined))
        .find((id) => id !== undefined);
      if (work === undefined) return [];
      const all = toTracks(await fetchEntity("recording", () => ({ work, inc: "artist-credits", limit: MAX_LIMIT })));
      const byArtist = new Map<string, Track>();
      for (const t of all) {
        const key = normalizeText(t.artist);
        // A linked cover may be titled in another language, so only the artist has to differ.
        if (isOtherVersion({ title: t.title, artist }, t) && !byArtist.has(key)) byArtist.set(key, t);
      }
      return [...byArtist.values()].slice(0, limit).map((t) => ({ track: t, confirmed: true }));
    },

    async search(query: string, limit: number) {
      checkLimit(limit);
      const text = query.trim();
      if (text === "") return [];
      return toTracks(await fetchEntity("recording", () => ({ query: escapeQuery(text), limit })));
    },
  };
}
