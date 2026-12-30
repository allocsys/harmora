/**
 * Platform-agnostic domain types. Nothing here knows about Telegram, HTTP,
 * a database, or any particular music data source.
 */

/** Internal user identifier. Linked platform accounts live elsewhere. */
export type UserId = string;

/** A rating on the 1-5 scale. */
export type RatingValue = 1 | 2 | 3 | 4 | 5;

/** Identifies a track well enough to look it up in any provider. */
export interface TrackRef {
  readonly title: string;
  readonly artist: string;
}

/**
 * Normalized track shape. Providers must map their raw API data into this
 * and never leak provider-specific payloads into the engine.
 */
export interface Track extends TrackRef {
  readonly tags: readonly string[];
  /** ISO 3166-1 alpha-2 country of the artist, when known. */
  readonly country?: string;
  /** ISO 639-1 language code, when known or inferred. */
  readonly language?: string;
  /** Year of first release, when known. */
  readonly year?: number;
  /** Title of the release the song is on, when known. */
  readonly album?: string;
  /** Cover image of the release, when known. */
  readonly artworkUrl?: string;
  /** Short audio preview (e.g. Deezer's 30 seconds), when the provider has one. */
  readonly previewUrl?: string;
  /** Full length of the song in seconds, when the provider says. Absent on older stored tracks. */
  readonly durationSeconds?: number;
  /** Whether the lyrics are explicit, when the provider says. */
  readonly explicit?: boolean;
  /** How well known the song is, 0 (obscure) to 1 (a hit), when the provider says. */
  readonly popularity?: number;
  /** Identifiers in external systems, keyed by system, e.g. { musicbrainz: "..." }. */
  readonly externalIds: Readonly<Record<string, string>>;
}

/** Normalized artist shape for similar-artist lookups. */
export interface Artist {
  readonly name: string;
  /** Other names for the same artist, including other scripts (e.g. Persian). */
  readonly aliases?: readonly string[];
  readonly tags: readonly string[];
  readonly country?: string;
  readonly externalIds: Readonly<Record<string, string>>;
}

/** What a provider knows about an artist beyond a name: origin, other spellings, tags. */
export interface ArtistInfo {
  readonly name: string;
  /** Other names for the same artist, including other scripts (e.g. Persian). */
  readonly aliases: readonly string[];
  readonly tags: readonly string[];
  /** ISO 3166-1 alpha-2 country of the artist, when known. */
  readonly country?: string;
  /** ISO 639-1 language code, when known or inferred. */
  readonly language?: string;
  readonly externalIds: Readonly<Record<string, string>>;
}

/**
 * How a suggestion relates to the listener's taste: `favorite` is by an artist
 * they like, `proxy` is by a similar artist they may not know yet, and
 * `wildcard` comes from a tag, mood or chart.
 */
export type RecommendationGroup = "favorite" | "proxy" | "wildcard";

/** What kind of release it is, when the provider says. */
export type ReleaseKind = "album" | "single" | "ep";

/** An album, single or EP by an artist, as providers report it. */
export interface Release {
  readonly artist: string;
  readonly title: string;
  readonly kind?: ReleaseKind;
  /** Day of release, as YYYY-MM-DD. */
  readonly releasedOn: string;
  readonly artworkUrl?: string;
  readonly explicit?: boolean;
  /** Identifiers in external systems, keyed by system, e.g. { deezer: "..." }. */
  readonly externalIds: Readonly<Record<string, string>>;
}

/** The words of a song, as a provider has them. Never stored: fetched when asked for. */
export interface Lyrics {
  /** Plain text, one line per sung line, blank lines between sections. Empty for an instrumental. */
  readonly text: string;
  readonly instrumental: boolean;
}

/** Another artist's recording of a song with the same title. */
export interface TrackVersion {
  readonly track: Track;
  /** A source says it is the same composition; otherwise only the title matches. */
  readonly confirmed: boolean;
}
