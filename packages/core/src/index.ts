export type { Artist, ArtistInfo, RatingValue, Track, TrackRef, UserId } from "./types.ts";
export type {
  ArtistInfoResult,
  Candidate,
  Provider,
  ProviderCapability,
  ProviderFailure,
  RegisterOptions,
  TrackCapability,
  TrackQueryResult,
} from "./provider.ts";
export { normalizeText, trackKey } from "./normalize.ts";
export { ProviderRegistry } from "./provider.ts";
