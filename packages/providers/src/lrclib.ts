import { normalizeText } from "@harmora/core";
import type { Lyrics, Provider, TrackRef } from "@harmora/core";

const DEFAULT_BASE_URL = "https://lrclib.net/api/";
const DEFAULT_TIMEOUT_MS = 8000;
/** Longer than any song needs; a bigger answer is not lyrics. */
const MAX_CHARS = 20_000;

export interface LrclibOptions {
  /** Identifies the application, e.g. "Harmora/0.1 (https://github.com/allocsys/harmora)". */
  readonly userAgent: string;
  /** Injectable for tests or proxies. Defaults to the global fetch. */
  readonly fetch?: typeof fetch;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
}

/** Thrown for failed or unreadable LRCLIB responses. */
export class LrclibError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "LrclibError";
    this.status = status;
  }
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toLyrics(raw: unknown): Lyrics | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.instrumental === true) return { text: "", instrumental: true };
  const text = typeof raw.plainLyrics === "string" ? raw.plainLyrics.replace(/\r\n?/g, "\n").trim() : "";
  if (text === "" || text.length > MAX_CHARS) return undefined;
  return { text, instrumental: false };
}

/**
 * LRCLIB lyrics provider. Needs no API key. LRCLIB is community-run and its texts are not
 * licensed by the rights holders, so lyrics are fetched when asked for and never stored.
 */
export function createLrclibProvider(options: LrclibOptions): Provider {
  const userAgent = options.userAgent.trim();
  if (userAgent === "") throw new Error("LRCLIB userAgent must not be empty");
  const doFetch = options.fetch ?? globalThis.fetch;
  const base = options.baseUrl ?? DEFAULT_BASE_URL;
  const baseUrl = base.endsWith("/") ? base : `${base}/`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  /** The parsed body, or undefined for "not found". */
  async function get(path: string, params: Record<string, string>): Promise<unknown> {
    const url = new URL(path, baseUrl);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await doFetch(url, {
      headers: { "user-agent": userAgent, accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 404) {
      await response.body?.cancel().catch(() => {});
      return undefined;
    }
    if (!response.ok) throw new LrclibError(`LRCLIB ${path} request failed with HTTP ${response.status}`, response.status);
    try {
      return await response.json();
    } catch {
      throw new LrclibError(`LRCLIB ${path} request returned a non-JSON response`, response.status);
    }
  }

  return {
    id: "lrclib",

    async lyrics(track: TrackRef) {
      const title = track.title.trim();
      const artist = track.artist.trim();
      if (title === "" || artist === "") return undefined;
      const exact = toLyrics(await get("get", { track_name: title, artist_name: artist }));
      if (exact !== undefined) return exact;
      // Spelled a little differently there: take a hit only if the artist is the same one.
      const found = await get("search", { track_name: title, artist_name: artist });
      if (!Array.isArray(found)) return undefined;
      const wanted = normalizeText(artist);
      for (const raw of found) {
        if (!isRecord(raw) || typeof raw.artistName !== "string" || normalizeText(raw.artistName) !== wanted) continue;
        const lyrics = toLyrics(raw);
        if (lyrics !== undefined) return lyrics;
      }
      return undefined;
    },
  };
}
