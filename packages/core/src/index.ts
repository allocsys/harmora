export type { Artist, ArtistInfo, RatingValue, Track, TrackRef, UserId } from "./types.ts";
export type {
  ArtistInfoResult,
  Candidate,
  ListQueryResult,
  Provider,
  ProviderCapability,
  ProviderFailure,
  RegisterOptions,
  TrackCapability,
  TrackQueryResult,
} from "./provider.ts";
export { plainArtistKey, resolveArtistKeys } from "./aliases.ts";
export type { AliasOptions, AliasResolution, ArtistKey } from "./aliases.ts";
export { normalizeText, trackKey } from "./normalize.ts";
export { ProviderRegistry } from "./provider.ts";
export { RecommendationEngine, UnknownSongError, UnknownUserError, songId } from "./engine.ts";
export type {
  EngineOptions,
  Recommendation,
  RecommendationReason,
  RecommendOptions,
  RecommendResult,
} from "./engine.ts";
export type { ProfileInput, StoredRating, StoredSong, UserProfile, UserStore } from "./user.ts";
export { withCache } from "./cache.ts";
export type { CacheOptions } from "./cache.ts";
