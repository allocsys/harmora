/**
 * Runs one real recommendation against the live data sources.
 *
 *   LASTFM_API_KEY=... pnpm smoke "Googoosh" "Ebi"
 *
 * Without a key only MusicBrainz is used. COUNTRY defaults to IR.
 */
import { ProviderRegistry, RecommendationEngine, withCache } from "../packages/core/src/index.ts";
import { createLastFmProvider, createMusicBrainzProvider } from "../packages/providers/src/index.ts";
import { InMemoryUserStore } from "../packages/storage/src/index.ts";

const artists = process.argv.slice(2);
const favoriteArtists = artists.length > 0 ? artists : ["Googoosh"];

const registry = new ProviderRegistry();
const apiKey = process.env.LASTFM_API_KEY?.trim();
if (apiKey) registry.register(withCache(createLastFmProvider({ apiKey })), { weight: 2 });
else console.log("LASTFM_API_KEY is not set: using MusicBrainz only.");
const userAgent = process.env.MUSICBRAINZ_USER_AGENT ?? "Harmora/0.1 (https://github.com/allocsys/harmora)";
registry.register(withCache(createMusicBrainzProvider({ userAgent })));

const engine = new RecommendationEngine({ registry, store: new InMemoryUserStore() });
const { userId } = await engine.createProfile({
  country: process.env.COUNTRY ?? "IR",
  languages: ["fa"],
  favoriteArtists,
});
const { songs, failures } = await engine.recommend(userId, { count: 10 });

for (const { track, score, reasons } of songs) {
  console.log(`${score.toFixed(2)}  ${track.artist} - ${track.title}  [${reasons.map((r) => r.kind).join(", ")}]`);
}
console.log(`${songs.length} songs, ${failures.length} failed requests`);
for (const { providerId, error } of failures) {
  console.log(`  ${providerId}: ${error instanceof Error ? error.message : String(error)}`);
}
if (songs.length === 0) process.exitCode = 1;
