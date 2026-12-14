import type { RatingValue, RecommendationGroup, Track, TrackRef, UserId } from "./types.ts";

/** A reason a listener can give in their own words. */
export type ProxyComplaint = "too-different" | "wrong-language" | "wrong-era" | "already-known";

/** Something that songs can have in common, which a listener may turn out not to like. */
export interface ProxyTrait {
  readonly kind: "script" | "country" | "tag";
  /** "persian" or "latin", an ISO 3166-1 alpha-2 code, or a normalized tag. */
  readonly value: string;
}

/** One answer. It counts for less with every later rating. */
export type ProxyAnswer = { readonly at: number } & (
  | { readonly trait: ProxyTrait; readonly agreed: boolean }
  | { readonly complaint: ProxyComplaint }
);

/** What is being asked: the low-rated songs still unanswered, and what they share, if anything. */
export interface ProxyQuestion {
  readonly songIds: readonly string[];
  readonly trait?: ProxyTrait;
}

/** What was wrong with one song: its singer, its style, its language, or nothing beyond the song. */
export type SongProblem = "singer" | "style" | "language" | "song";

/** Kept by the engine: when the listener was last asked about proxy suggestions, and what they answered. */
export interface ProxyFeedback {
  readonly askedAt: number;
  /** The question waiting for an answer. */
  readonly pending?: ProxyQuestion;
  /** Missing on profiles saved before answers faded; their old complaints are ignored. */
  readonly answers?: readonly ProxyAnswer[];
  /** The listener's latest answer in their own words. */
  readonly note?: string;
}

/** How far suggestions may stray from what the listener already likes. */
export type Adventure = "familiar" | "balanced" | "adventurous";

/** Whether suggestions lean to well-known songs, obscure ones, or neither. */
export type Popularity = "hits" | "any" | "obscure";

/** What a listener tells us up front. Everything is optional: collect only what helps. */
export interface ProfileInput {
  readonly age?: number | undefined;
  readonly sex?: string;
  /** ISO 3166-1 alpha-2, used for local charts. */
  readonly country?: string;
  /** More countries whose local charts the listener wants, besides `country`. */
  readonly regions?: readonly string[];
  /** Genres the listener picked, as tags (e.g. "rock"). */
  readonly genres?: readonly string[];
  /** ISO 639-1 codes of languages the listener likes. */
  readonly languages?: readonly string[];
  readonly favoriteArtists?: readonly string[];
  readonly favoriteTracks?: readonly TrackRef[];
  readonly avoidArtists?: readonly string[];
  /** Styles the listener never wants: songs with these tags are hidden. */
  readonly mutedTags?: readonly string[];
  /** Default `balanced`. */
  readonly adventure?: Adventure;
  /** Hide songs known to be in a language outside `languages`. */
  readonly strictLanguage?: boolean;
  /** Decades the listener likes most, as their first year (1990 is the nineties). */
  readonly decades?: readonly number[];
  /** Hide songs known to have explicit lyrics. */
  readonly hideExplicit?: boolean;
  /** Don't show the bot's star guess before a song is rated. */
  readonly hideGuesses?: boolean;
  /** Default `any`. */
  readonly popularity?: Popularity;
  /** Set through the engine's feedback methods, not by hand. */
  readonly proxyFeedback?: ProxyFeedback;
}

export interface UserProfile extends ProfileInput {
  readonly userId: UserId;
  readonly languages: readonly string[];
  readonly favoriteArtists: readonly string[];
  readonly favoriteTracks: readonly TrackRef[];
  readonly avoidArtists: readonly string[];
}

/** A song shown to a user, kept so that a later rating knows what it was about. */
export interface StoredSong {
  readonly songId: string;
  readonly track: Track;
  /** Why it was picked. Missing on songs saved before groups existed. */
  readonly group?: RecommendationGroup;
}

export interface StoredRating extends StoredSong {
  readonly value: RatingValue;
  readonly ratedAt: number;
  /** The listener said the problem was only this song, so it says nothing about the artist or tags. */
  readonly onlySong?: boolean;
  /** A guilty pleasure: liked and kept on the lists, but it does not train taste. */
  readonly guilty?: boolean;
}

export interface RatingFilter {
  readonly group?: RecommendationGroup;
  /** Only ratings made after this time. */
  readonly after?: number;
}

/** Kept only for listeners who asked to hear about new releases. */
export interface ReleaseAlerts {
  /** When they asked, in ms. Nothing released before that day is announced. */
  readonly since: number;
  /** When releases were last looked up for them, in ms; 0 before the first look. */
  readonly checkedAt: number;
  /** Keys of releases already announced, oldest first. */
  readonly announced: readonly string[];
}

/**
 * Persistence port. Implementations live outside core (see @harmora/storage).
 * All user data must be removable through `deleteUser`.
 */
export interface UserStore {
  createUser(profile: UserProfile): Promise<void>;
  getProfile(userId: UserId): Promise<UserProfile | undefined>;
  /** Replaces the profile of an existing user. */
  updateProfile(profile: UserProfile): Promise<void>;
  saveSongs(userId: UserId, songs: readonly StoredSong[]): Promise<void>;
  getSong(userId: UserId, songId: string): Promise<StoredSong | undefined>;
  /** Songs shown to the listener at or after `since` (ms), rated or not. Songs kept longer are a storage choice. */
  listSeenSongs(userId: UserId, since: number): Promise<readonly StoredSong[]>;
  /** Replaces any earlier rating of the same song. */
  saveRating(userId: UserId, rating: StoredRating): Promise<void>;
  listRatings(userId: UserId, filter?: RatingFilter): Promise<readonly StoredRating[]>;
  /** Removes the profile, songs, ratings and linked accounts. */
  deleteUser(userId: UserId): Promise<void>;
  /** Small per-user session state (e.g. a running game), JSON-serializable. */
  saveSession(userId: UserId, key: string, value: unknown): Promise<void>;
  getSession(userId: UserId, key: string): Promise<unknown>;
  deleteSession(userId: UserId, key: string): Promise<void>;
  /** Turns release alerts on. Does nothing if they already are. */
  startReleaseAlerts(userId: UserId, since: number): Promise<void>;
  stopReleaseAlerts(userId: UserId): Promise<void>;
  getReleaseAlerts(userId: UserId): Promise<ReleaseAlerts | undefined>;
  /** Changes nothing when alerts are off, so a late write can't turn them back on. */
  updateReleaseAlerts(userId: UserId, changes: { readonly checkedAt?: number; readonly announced?: readonly string[] }): Promise<void>;
  /** Listeners with alerts on, last checked before `checkedBefore`, longest unchecked first. */
  listDueReleaseAlerts(checkedBefore: number, limit: number): Promise<readonly UserId[]>;
  /** Links a platform account (e.g. "telegram", "12345") to a user. */
  linkAccount(userId: UserId, platform: string, accountId: string): Promise<void>;
  findUserByAccount(platform: string, accountId: string): Promise<UserId | undefined>;
  /** The id of the user's account on a platform (e.g. their Telegram chat), if linked. */
  findAccount(userId: UserId, platform: string): Promise<string | undefined>;
}
