/**
 * Turning what a listener pastes or forwards into a seed song, and importing
 * top artists from ListenBrainz. Everything here is keyless and read-only.
 */

export interface SeedTrack {
  readonly artist: string;
  readonly title: string;
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

async function getJson(doFetch: typeof fetch, url: string): Promise<unknown> {
  const response = await doFetch(url, { signal: AbortSignal.timeout(5_000) });
  if (!response.ok) return undefined;
  return response.json().catch(() => undefined);
}

/** "Artist - Title", also with en/em dashes; undefined when there is no dash. */
export function splitArtistTitle(text: string): SeedTrack | undefined {
  const match = /^(.+?)\s+[-–—]\s+(.+)$/.exec(text.trim());
  if (!match) return undefined;
  const artist = match[1]!.trim();
  // Drop the usual video suffixes: "(Official Video)", "[Lyrics]", "| ..."
  const title = match[2]!
    .replace(/\s*[([][^)\]]*(official|video|audio|lyrics?|visualizer|mv|hd|4k)[^)\]]*[)\]]/gi, "")
    .split("|")[0]!
    .trim();
  return artist !== "" && title !== "" ? { artist, title } : undefined;
}

const LINK = /https?:\/\/[^\s<>"']+/i;

/**
 * A song link pasted into the chat: YouTube and Spotify answer oEmbed with a
 * title, Deezer answers its track API. Anything else is not a seed.
 */
export async function seedFromLink(text: string, doFetch: typeof fetch): Promise<SeedTrack | undefined> {
  const raw = LINK.exec(text)?.[0];
  if (raw === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  const host = url.hostname.replace(/^(www\.|m\.)/, "");
  try {
    if (host === "deezer.com" || host.endsWith(".deezer.com")) {
      const id = /\/track\/(\d+)/.exec(url.pathname)?.[1];
      if (id === undefined) return undefined;
      const body = await getJson(doFetch, `https://api.deezer.com/track/${id}`);
      if (!isRecord(body)) return undefined;
      const title = str(body.title);
      const artist = isRecord(body.artist) ? str(body.artist.name) : undefined;
      return title !== undefined && artist !== undefined ? { artist, title } : undefined;
    }
    const oembed =
      host === "youtube.com" || host === "youtu.be" || host === "music.youtube.com"
        ? `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(raw)}`
        : host === "open.spotify.com"
          ? `https://open.spotify.com/oembed?url=${encodeURIComponent(raw)}`
          : undefined;
    if (oembed === undefined) return undefined;
    const body = await getJson(doFetch, oembed);
    const title = isRecord(body) ? str(body.title) : undefined;
    if (title === undefined) return undefined;
    const split = splitArtistTitle(title);
    if (split) return split;
    // Spotify titles are the song alone; the author is the artist.
    const author = isRecord(body) ? str(body.author_name) : undefined;
    return author !== undefined ? { artist: author, title } : undefined;
  } catch {
    return undefined;
  }
}

/** A forwarded audio message: Telegram carries performer and title when tagged. */
export function seedFromAudio(
  audio: { readonly title?: string; readonly performer?: string } | undefined,
  caption: string | undefined,
): SeedTrack | undefined {
  const title = str(audio?.title);
  const performer = str(audio?.performer);
  if (title !== undefined && performer !== undefined) return { artist: performer, title };
  if (caption !== undefined) return splitArtistTitle(caption);
  return title !== undefined ? splitArtistTitle(title) : undefined;
}

/** Top artists from a public ListenBrainz profile, most listened first. */
export async function listenBrainzArtists(
  username: string,
  doFetch: typeof fetch,
  count = 25,
): Promise<readonly string[]> {
  const user = username.trim();
  if (!/^[\w.-]+$/.test(user)) return [];
  try {
    const body = await getJson(
      doFetch,
      `https://api.listenbrainz.org/1/stats/user/${encodeURIComponent(user)}/artists?range=all_time&count=${count}`,
    );
    const artists = isRecord(body) && isRecord(body.payload) ? body.payload.artists : undefined;
    if (!Array.isArray(artists)) return [];
    return artists.flatMap((raw) => {
      const name = isRecord(raw) ? str(raw.artist_name) : undefined;
      return name === undefined ? [] : [name];
    });
  } catch {
    return [];
  }
}
