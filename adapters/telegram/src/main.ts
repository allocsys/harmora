/**
 * Entry point. Configured only through environment variables:
 *   TELEGRAM_BOT_TOKEN       required, from @BotFather
 *   WEBHOOK_URL              public https address; without it the bot polls
 *   DATABASE_URL             Postgres; without it data is lost on restart
 *   PORT, WEBHOOK_SECRET, MUSICBRAINZ_USER_AGENT, TELEGRAM_API_URL   optional
 *   LIBRETRANSLATE_URL, LIBRETRANSLATE_KEY   optional; translation is off without the URL
 */
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { ProviderRegistry, RecommendationEngine, withCache, withStoredArtistInfo } from "@harmora/core";
import type { ArtistInfoStore, Provider, UserStore } from "@harmora/core";
import { createDeezerProvider, createDeezerQuota, createLrclibProvider, createMusicBrainzProvider, quotaFetch } from "@harmora/providers";
import { InMemoryUserStore, PostgresArtistInfoStore, PostgresUserStore } from "@harmora/storage";
import pg from "pg";
import { createTelegramApi } from "./api.ts";
import type { Update } from "./api.ts";
import { createReleaseAlerts } from "./alerts.ts";
import { createBot } from "./bot.ts";
import { WEBHOOK_PATH, createHttpServer } from "./server.ts";
import { createLibreTranslate } from "./translate.ts";

const env = (name: string): string | undefined => process.env[name]?.trim() || undefined;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const token = env("TELEGRAM_BOT_TOKEN");
if (!token) throw new Error("TELEGRAM_BOT_TOKEN is required");
// Render sets RENDER_EXTERNAL_URL itself; other hosts set WEBHOOK_URL.
const publicUrl = (env("WEBHOOK_URL") ?? env("RENDER_EXTERNAL_URL"))?.replace(/\/+$/, "");
const UPDATES = ["message", "callback_query", "inline_query"];
const port = Number(env("PORT") ?? 3000);

let store: UserStore;
let artistInfo: ArtistInfoStore | undefined;
const databaseUrl = env("DATABASE_URL");
if (databaseUrl) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 5 });
  // An idle connection dropped by the server must not crash the process.
  pool.on("error", (error) => console.error(`database: ${error.message}`));
  const postgres = new PostgresUserStore(pool);
  await postgres.migrate();
  store = postgres;
  artistInfo = new PostgresArtistInfoStore(pool);
} else {
  console.warn("DATABASE_URL is not set: user data is kept in memory and lost on restart.");
  store = new InMemoryUserStore();
}

const registry = new ProviderRegistry();
// One allowance for everything that calls Deezer, so links pasted into the chat count against it too.
const deezerQuota = createDeezerQuota();
registry.register(withCache(createDeezerProvider({ quota: deezerQuota })), { weight: 2 });
const userAgent = env("MUSICBRAINZ_USER_AGENT") ?? "Harmora/0.1 (https://github.com/allocsys/harmora)";
// No tag search: it queues behind MusicBrainz's one request a second and holds up suggestions.
const { tracksByTag: _unused, ...musicBrainz }: Provider = createMusicBrainzProvider({ userAgent });
const stored = artistInfo ? withStoredArtistInfo(musicBrainz, artistInfo) : musicBrainz;
registry.register(withCache(stored, { ttlByCapability: { artistInfo: 24 * 60 * 60 * 1000 } }));
// Lyrics are fetched when asked for and never kept.
registry.register(createLrclibProvider({ userAgent }));
const translatorUrl = env("LIBRETRANSLATE_URL");
const translate = translatorUrl
  ? createLibreTranslate({ url: translatorUrl, apiKey: env("LIBRETRANSLATE_KEY") })
  : undefined;

const api = createTelegramApi(token, env("TELEGRAM_API_URL"));
const engine = new RecommendationEngine({ registry, store });
const dispatch = createBot({
  api,
  engine,
  store,
  fetch: quotaFetch(globalThis.fetch, deezerQuota, "deezer.com"),
  ...(translate ? { translate } : {}),
  // Off unless asked for: every card looked at costs the data source a preview lookup.
  autoPreview: ["1", "true", "yes", "on"].includes(env("AUTO_PREVIEW")?.toLowerCase() ?? ""),
});

const secret = publicUrl
  ? (env("WEBHOOK_SECRET") ?? createHash("sha256").update(`webhook:${token}`).digest("hex"))
  : undefined;
const server = createHttpServer({ secret, onUpdate: (update) => void dispatch(update) });
server.listen(port, () => console.log(`listening on ${port} (${publicUrl ? "webhook" : "polling"} mode)`));

const stop = new AbortController();
// Listeners who asked for new-release alerts are looked at in small rounds, about once a day each.
const stopAlerts = createReleaseAlerts({ api, engine, store, log: (line) => console.error(line) }).start();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stop.abort();
    stopAlerts();
    server.close();
    // Give replies in flight a moment before exiting.
    setTimeout(() => process.exit(0), 3000).unref();
  });
}

/** Retries until Telegram accepts, so a brief outage doesn't kill the service. */
async function retry(method: string, params: Record<string, unknown>): Promise<boolean> {
  for (let wait = 1000; !stop.signal.aborted; wait = Math.min(wait * 2, 60_000)) {
    try {
      await api(method, params);
      return true;
    } catch (error) {
      console.error(message(error));
      await sleep(wait, undefined, { signal: stop.signal }).catch(() => {});
    }
  }
  return false;
}

void api("setMyCommands", {
  commands: [
    { command: "menu", description: "Everything I can do" },
  ],
}).catch((error) => console.error(message(error)));

if (publicUrl) {
  const set = await retry("setWebhook", {
    url: `${publicUrl}${WEBHOOK_PATH}`,
    secret_token: secret,
    allowed_updates: UPDATES,
  });
  if (set) console.log("webhook set");
} else {
  await retry("deleteWebhook", {});
  let offset = 0;
  while (!stop.signal.aborted) {
    try {
      const updates = (await api("getUpdates", { offset, timeout: 30, allowed_updates: UPDATES }, 40_000)) as Update[];
      for (const update of updates) {
        offset = update.update_id + 1;
        void dispatch(update);
      }
    } catch (error) {
      console.error(message(error));
      await sleep(3000, undefined, { signal: stop.signal }).catch(() => {});
    }
  }
  process.exit(0);
}
