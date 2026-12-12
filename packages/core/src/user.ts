import type { RatingValue, Track, TrackRef, UserId } from "./types.ts";

/** What a listener tells us up front. Everything is optional: collect only what helps. */
export interface ProfileInput {
  readonly age?: number;
  readonly sex?: string;
  /** ISO 3166-1 alpha-2, used for local charts. */
  readonly country?: string;
  /** ISO 639-1 codes of languages the listener likes. */
  readonly languages?: readonly string[];
  readonly favoriteArtists?: readonly string[];
  readonly favoriteTracks?: readonly TrackRef[];
  readonly avoidArtists?: readonly string[];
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
}

export interface StoredRating extends StoredSong {
  readonly value: RatingValue;
  readonly ratedAt: number;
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
  /** Replaces any earlier rating of the same song. */
  saveRating(userId: UserId, rating: StoredRating): Promise<void>;
  listRatings(userId: UserId): Promise<readonly StoredRating[]>;
  /** Removes the profile, songs, ratings and linked accounts. */
  deleteUser(userId: UserId): Promise<void>;
  /** Links a platform account (e.g. "telegram", "12345") to a user. */
  linkAccount(userId: UserId, platform: string, accountId: string): Promise<void>;
  findUserByAccount(platform: string, accountId: string): Promise<UserId | undefined>;
}
