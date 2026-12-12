/**
 * Runs one real recommendation against the live data sources.
 *
 *   pnpm smoke "Googoosh" "Ebi"
 *
 * No API keys needed. COUNTRY defaults to IR.
 */
import { ProviderRegistry, RecommendationEngine, withCache } from "../packages/core/src/index.ts";
import { createDeezerProvider, createMusicBrainzProvider } from "../packages/providers/src/index.ts";
import { InMemoryUserStore } from "../packages/storage/src/index.ts";

const artists = process.argv.slice(2);
const favoriteArtists = artists.length > 0 ? artists : ["Googoosh"];

const registry = new ProviderRegistry();
registry.register(withCache(createDeezerProvider()), { weight: 2 });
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
