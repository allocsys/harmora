import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderRegistry } from "@harmora/core";
import type { Provider } from "@harmora/core";
import { LastFmError, createLastFmProvider } from "./index.ts";

interface Call {
  readonly url: URL;
}

function mockFetch(body: unknown, status = 200): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl = async (input: string | URL | Request): Promise<Response> => {
    calls.push({ url: new URL(input instanceof Request ? input.url : input) });
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return new Response(text, { status, headers: { "content-type": "application/json" } });
  };
  return { fetch: impl as typeof fetch, calls };
}

function make(body: unknown, extra: { status?: number; countryNames?: Record<string, string> } = {}) {
  const { fetch, calls } = mockFetch(body, extra.status);
  const provider = createLastFmProvider({
    apiKey: "KEY",
    fetch,
    ...(extra.countryNames !== undefined ? { countryNames: extra.countryNames } : {}),
  });
  return { provider, calls };
}

// The Provider type marks every capability optional; assert presence for tests.
function need<T>(fn: T | undefined): T {
  assert.ok(fn, "capability missing");
  return fn;
}

test("similarTracks maps tracks, MBIDs and sends the right request", async () => {
  const { provider, calls } = make({
    similartracks: {
      track: [
        { name: "Song A", mbid: "m-1", artist: { name: "Artist A", mbid: "a-1" } },
        { name: "Song B", mbid: "", artist: { name: "Artist B" } },
      ],
    },
  });

  const result = await need(provider.similarTracks).call(provider, { title: "Seed", artist: "Band" }, 5);

  assert.deepEqual(result, [
    { title: "Song A", artist: "Artist A", tags: [], externalIds: { musicbrainz: "m-1" } },
    { title: "Song B", artist: "Artist B", tags: [], externalIds: {} },
  ]);
  const url = calls[0]?.url;
  assert.equal(url?.searchParams.get("method"), "track.getsimilar");
  assert.equal(url?.searchParams.get("api_key"), "KEY");
  assert.equal(url?.searchParams.get("format"), "json");
  assert.equal(url?.searchParams.get("artist"), "Band");
  assert.equal(url?.searchParams.get("track"), "Seed");
  assert.equal(url?.searchParams.get("limit"), "5");
});

test("artistTopTracks maps tracks and sends the right request", async () => {
  const { provider, calls } = make({ toptracks: { track: [{ name: "Hit", artist: { name: "Band" } }] } });
  assert.deepEqual(await need(provider.artistTopTracks).call(provider, "Band", 4), [
    { title: "Hit", artist: "Band", tags: [], externalIds: {} },
  ]);
  assert.equal(calls[0]?.url.searchParams.get("method"), "artist.gettoptracks");
  assert.equal(calls[0]?.url.searchParams.get("artist"), "Band");
  assert.equal(calls[0]?.url.searchParams.get("limit"), "4");
});

test("handles Last.fm's single-object quirk and skips malformed entries", async () => {
  const single = make({ similartracks: { track: { name: "Only", artist: { name: "One" } } } });
  const one = await need(single.provider.similarTracks).call(single.provider, { title: "x", artist: "y" }, 3);
  assert.equal(one.length, 1);

  const messy = make({
    similartracks: { track: [{ name: "", artist: { name: "A" } }, { name: "NoArtist" }, "junk", null] },
  });
  const none = await need(messy.provider.similarTracks).call(messy.provider, { title: "x", artist: "y" }, 3);
  assert.deepEqual(none, []);

  const empty = make({ similartracks: {} });
  assert.deepEqual(await need(empty.provider.similarTracks).call(empty.provider, { title: "x", artist: "y" }, 3), []);
});

test("similarArtists, tagsForTrack, tracksByTag and search normalize their payloads", async () => {
  const artists = make({ similarartists: { artist: [{ name: "Googoosh", mbid: "g-1" }] } });
  assert.deepEqual(await need(artists.provider.similarArtists).call(artists.provider, "Hayedeh", 5), [
    { name: "Googoosh", tags: [], externalIds: { musicbrainz: "g-1" } },
  ]);

  const tags = make({ toptags: { tag: [{ name: "persian", count: 100 }, { name: "pop", count: 50 }] } });
  assert.deepEqual(await need(tags.provider.tagsForTrack).call(tags.provider, { title: "t", artist: "a" }), [
    "persian",
    "pop",
  ]);

  const byTag = make({ tracks: { track: [{ name: "T", artist: { name: "A" } }] } });
  const tagged = await need(byTag.provider.tracksByTag).call(byTag.provider, "persian", 10);
  assert.deepEqual(tagged[0]?.tags, ["persian"]);
  assert.equal(byTag.calls[0]?.url.searchParams.get("tag"), "persian");

  // track.search returns the artist as a plain string
  const search = make({ results: { trackmatches: { track: [{ name: "Hit", artist: "Singer", mbid: "" }] } } });
  assert.deepEqual(await need(search.provider.search).call(search.provider, "hit", 5), [
    { title: "Hit", artist: "Singer", tags: [], externalIds: {} },
  ]);
});

test("chartsByCountry converts an ISO code to a country name and supports overrides", async () => {
  const body = { tracks: { track: [{ name: "Chart Song", artist: { name: "Star" } }] } };

  const regular = make(body);
  const tracks = await need(regular.provider.chartsByCountry).call(regular.provider, "es", 10);
  assert.equal(tracks.length, 1);
  assert.equal(regular.calls[0]?.url.searchParams.get("method"), "geo.gettoptracks");
  assert.equal(regular.calls[0]?.url.searchParams.get("country"), "Spain");

  const iran = make(body);
  await need(iran.provider.chartsByCountry).call(iran.provider, "IR", 10);
  assert.equal(iran.calls[0]?.url.searchParams.get("country"), "Iran");

  const overridden = make(body, { countryNames: { IR: "Iran, Islamic Republic of" } });
  await need(overridden.provider.chartsByCountry).call(overridden.provider, "IR", 10);
  assert.equal(overridden.calls[0]?.url.searchParams.get("country"), "Iran, Islamic Republic of");

  const legacyShape = make({ toptracks: { track: [{ name: "Old", artist: { name: "Shape" } }] } });
  assert.equal((await need(legacyShape.provider.chartsByCountry).call(legacyShape.provider, "ES", 5)).length, 1);
});

test("rejects bad country codes and limits before making a request", async () => {
  const { provider, calls } = make({});
  const charts = need(provider.chartsByCountry);
  await assert.rejects(() => charts.call(provider, "Iran", 10), RangeError);
  await assert.rejects(() => charts.call(provider, "ZZ", 10), RangeError);
  await assert.rejects(() => need(provider.search).call(provider, "q", 0), RangeError);
  await assert.rejects(() => need(provider.search).call(provider, "q", 1001), RangeError);
  await assert.rejects(() => need(provider.search).call(provider, "q", 1.5), RangeError);
  assert.equal(calls.length, 0);
});

test("API errors surface as LastFmError, even with HTTP 200", async () => {
  const limited = make({ error: 29, message: "Rate limit exceeded" });
  await assert.rejects(
    () => need(limited.provider.search).call(limited.provider, "q", 5),
    (error: unknown) => error instanceof LastFmError && error.code === 29 && /Rate limit/.test(error.message),
  );

  const down = make("<html>bad gateway</html>", { status: 502 });
  await assert.rejects(() => need(down.provider.search).call(down.provider, "q", 5), LastFmError);

  const httpFail = make({ message: "oops" }, { status: 500 });
  await assert.rejects(() => need(httpFail.provider.search).call(httpFail.provider, "q", 5), /HTTP 500/);
});

test("requires an API key", () => {
  assert.throws(() => createLastFmProvider({ apiKey: "  " }), /apiKey/);
});

test("plugs into ProviderRegistry: failures are skipped, results merge", async () => {
  const ok = make({ tracks: { track: [{ name: "Shared", artist: { name: "Band" }, mbid: "m-9" }] } });
  const limited = createLastFmProvider({ apiKey: "KEY", fetch: mockFetch({ error: 29, message: "Rate limit exceeded" }).fetch });

  const registry = new ProviderRegistry();
  registry.register(ok.provider);
  const other: Provider = {
    id: "other",
    chartsByCountry: async () => [{ title: "shared", artist: "BAND", tags: ["rock"], externalIds: { musicbrainz: "m-9" } }],
  };
  registry.register(other);
  assert.throws(() => registry.register(limited), /already registered/); // same id "lastfm"

  const { candidates, failures } = await registry.queryTracks("chartsByCountry", "IR", 10);
  assert.equal(failures.length, 0);
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0]?.sources, ["lastfm", "other"]);

  const failing = new ProviderRegistry();
  failing.register(limited);
  failing.register(other);
  const result = await failing.queryTracks("chartsByCountry", "IR", 10);
  assert.equal(result.failures[0]?.providerId, "lastfm");
  assert.equal(result.candidates.length, 1);
});
