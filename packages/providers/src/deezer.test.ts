import assert from "node:assert/strict";
import { test } from "node:test";
import { DeezerError, createDeezerProvider } from "./index.ts";

/** Answers by path; records every request. */
function make(routes: Record<string, unknown>) {
  const calls: URL[] = [];
  const waits: number[] = [];
  const fake = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push(url);
    const route = routes[url.pathname];
    const body = typeof route === "function" ? route() : (route ?? { data: [] });
    return new Response(JSON.stringify(body));
  };
  const provider = createDeezerProvider({ fetch: fake as typeof fetch, sleep: async (ms) => void waits.push(ms) });
  return { provider, calls, waits };
}

function need<T>(fn: T | undefined): T {
  assert.ok(fn, "capability missing");
  return fn;
}

const song = (id: number, title: string, artist: string) => ({ id, title, artist: { name: artist } });
const artists = { data: [{ id: 1, name: "Ebi Tribute" }, { id: 2, name: "Ebi" }] };

test("artist lookups prefer the exact name and reuse the id", async () => {
  const { provider, calls } = make({
    "/search/artist": artists,
    "/artist/2/top": { data: [song(10, "A", "Ebi")] },
    "/artist/2/related": { data: [{ id: 3, name: "Dariush" }] },
  });
  assert.deepEqual(await provider.artistTopTracks?.("ebi", 5), [
    { title: "A", artist: "Ebi", tags: [], externalIds: { deezer: "10" } },
  ]);
  assert.deepEqual(await provider.similarArtists?.("Ebi", 5), [
    { name: "Dariush", tags: [], externalIds: { deezer: "3" } },
  ]);
  assert.equal(calls.filter((u) => u.pathname === "/search/artist").length, 1);
});

test("similarTracks uses the artist radio without the seed song", async () => {
  const { provider } = make({
    "/search/artist": artists,
    "/artist/2/radio": { data: [song(1, "Seed", "Ebi"), song(2, "Other", "Dariush")] },
  });
  const found = await provider.similarTracks?.({ title: "seed", artist: "Ebi" }, 5);
  assert.deepEqual(found?.map((t) => t.title), ["Other"]);
});

test("explicit lyrics and rank are kept, rank as popularity", async () => {
  const { provider } = make({
    "/search": {
      data: [
        { ...song(1, "Raw", "Star"), explicit_lyrics: true, rank: 950_000, preview: "https://prev.example/raw.mp3" },
        { ...song(2, "Clean", "Nobody"), explicit_lyrics: false, rank: 12_000 },
        song(3, "Bare", "Unknown"),
      ],
    },
  });
  const found = await provider.search?.("x", 5);
  assert.deepEqual(
    found?.map((t) => [t.explicit, t.popularity, t.previewUrl]),
    [
      [true, 0.95, "https://prev.example/raw.mp3"],
      [false, 0.012, undefined],
      [undefined, undefined, undefined],
    ],
  );
});

test("duration is kept in seconds, and unknown or junk durations are left out", async () => {
  const { provider } = make({
    "/search": {
      data: [
        { ...song(1, "Long", "Star"), duration: 214 },
        { ...song(2, "Zero", "Nobody"), duration: 0 },
        { ...song(3, "Negative", "Nobody"), duration: -5 },
        { ...song(4, "Text", "Nobody"), duration: "180" },
        song(5, "Bare", "Unknown"),
      ],
    },
  });
  const found = await provider.search?.("x", 5);
  assert.deepEqual(
    found?.map((t) => t.durationSeconds),
    [214, undefined, undefined, undefined, undefined],
  );
  // No duration key at all on the others, so older stored tracks stay the same shape.
  assert.deepEqual(
    found?.map((t) => "durationSeconds" in t),
    [true, false, false, false, false],
  );
});

test("unknown artists give nothing", async () => {
  const { provider } = make({});
  assert.deepEqual(await provider.artistTopTracks?.("nobody", 5), []);
});

test("country charts use only Deezer's own playlist", async () => {
  const { provider } = make({
    "/search/playlist": {
      data: [
        { id: 1, title: "Top France", user: { name: "someone" } },
        { id: 2, title: "Top France", user: { name: "Deezer Charts" } },
      ],
    },
    "/playlist/2/tracks": { data: [song(5, "Hit", "Star")] },
  });
  assert.equal((await provider.chartsByCountry?.("FR", 5))?.[0]?.title, "Hit");
  assert.deepEqual(await provider.chartsByCountry?.("IR", 5), []);
});

test("country charts are looked up under Deezer's own names", async () => {
  for (const [code, title] of [["US", "Top USA"], ["GB", "Top UK"], ["TR", "Top Turkey"]] as const) {
    const { provider } = make({
      "/search/playlist": { data: [{ id: 2, title, user: { name: "Deezer Charts" } }] },
      "/playlist/2/tracks": { data: [song(5, "Hit", "Star")] },
    });
    assert.equal((await provider.chartsByCountry?.(code, 5))?.length, 1, code);
  }
});

test("tracksByTag reads the best playlist and tags its songs", async () => {
  const { provider } = make({
    "/search/playlist": { data: [{ id: 7 }] },
    "/playlist/7/tracks": { data: [song(5, "Hit", "Star")] },
  });
  assert.deepEqual((await provider.tracksByTag?.("chill", 5))?.[0]?.tags, ["chill"]);
});

test("waits once on the quota error, then reports it", async () => {
  const { provider, waits } = make({ "/search": { error: { code: 4, message: "Quota limit exceeded" } } });
  await assert.rejects(async () => provider.search?.("x", 5), DeezerError);
  assert.deepEqual(waits, [5000]);
});

test("track tags come from the album's genres, and overlapping artist searches are shared", async () => {
  const paths: string[] = [];
  const deezer = createDeezerProvider({
    fetch: (async (url: URL) => {
      paths.push(url.pathname);
      if (url.pathname === "/search") return Response.json({ data: [{ album: { id: 9 } }] });
      if (url.pathname === "/album/9") return Response.json({ genres: { data: [{ name: "Pop" }] } });
      if (url.pathname === "/search/artist") return Response.json({ data: [{ id: 1, name: "Ebi" }] });
      return Response.json({ data: [] });
    }) as typeof fetch,
  });
  assert.deepEqual(await deezer.tagsForTrack!({ artist: "Ebi", title: "x" }), ["pop"]);
  await Promise.all([deezer.artistTopTracks!("Ebi", 5), deezer.similarArtists!("Ebi", 5)]);
  assert.equal(paths.filter((p) => p === "/search/artist").length, 1);
});

test("previewUrl asks Deezer for the track again, so the link is fresh", async () => {
  let n = 0;
  const { provider, calls } = make({ "/track/42": () => ({ id: 42, preview: `https://prev.example/${++n}.mp3` }) });
  const track = { title: "A", artist: "B", tags: [], externalIds: { deezer: "42" } };
  assert.equal(await provider.previewUrl?.(track), "https://prev.example/1.mp3");
  assert.equal(await provider.previewUrl?.(track), "https://prev.example/2.mp3");
  assert.equal(calls.length, 2);
  // Without a numeric Deezer id there is nothing to ask about.
  assert.equal(await provider.previewUrl?.({ ...track, externalIds: {} }), undefined);
  assert.equal(await provider.previewUrl?.({ ...track, externalIds: { deezer: "../x" } }), undefined);
  assert.equal(calls.length, 2);
});

test("when too many calls already wait for a quota slot, the next fails at once", async () => {
  const fake = async () => new Response(JSON.stringify({ data: [] }));
  // A wait that never ends: the quota window is full and callers pile up.
  const provider = createDeezerProvider({ fetch: fake as typeof fetch, sleep: () => new Promise(() => {}) });
  const search = () => need(provider.search)("x", 1);
  for (let i = 0; i < 45; i++) await search();
  let refused = 0;
  for (let i = 0; i < 65; i++) {
    search().catch((error: unknown) => {
      if (error instanceof DeezerError && /busy/.test(error.message)) refused++;
    });
  }
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(refused, 5);
});

test("artistReleases lists dated albums, singles and EPs newest first, skipping compilations", async () => {
  const { provider } = make({
    "/search/artist": artists,
    "/artist/2/albums": {
      data: [
        { id: 1, title: "Old", release_date: "2019-01-02", record_type: "album", cover_big: "c1" },
        { id: 2, title: "Hits", release_date: "2024-03-01", record_type: "compile" },
        { id: 3, title: "Fresh", release_date: "2026-12-01", record_type: "single", explicit_lyrics: false },
        { id: 4, title: "Undated", release_date: "0000-00-00", record_type: "album" },
        { id: 5, title: "Mini", release_date: "2022-06-30", record_type: "ep" },
      ],
    },
  });
  const found = await need(provider.artistReleases)("Ebi", 2);
  assert.deepEqual(found, [
    { artist: "Ebi", title: "Fresh", releasedOn: "2026-12-01", kind: "single", explicit: false, externalIds: { deezer: "3" } },
    { artist: "Ebi", title: "Mini", releasedOn: "2022-06-30", kind: "ep", externalIds: { deezer: "5" } },
  ]);
  assert.deepEqual(await need(provider.artistReleases)("nobody", 5), []);
});

test("trackVersions keeps one same-titled song per other artist", async () => {
  const { provider, calls } = make({
    "/search": {
      data: [
        song(1, "Gole Yakh", "Kourosh Yaghmaei"),
        song(2, "Gole Yakh (Remix)", "Ebi"),
        song(3, "Gole Yakh", "Ebi"),
        song(4, "Gole Yakh Part Two", "Dariush"),
        song(5, "Gole Yakh", "Karaoke Stars"),
      ],
    },
  });
  const found = await provider.trackVersions?.({ title: "Gole Yakh - Live", artist: "Kourosh Yaghmaei" }, 5);
  assert.deepEqual(found?.map((v) => [v.track.externalIds.deezer, v.confirmed]), [["2", false]]);
  assert.equal(calls[0]?.searchParams.get("q"), 'track:"gole yakh"');
});
