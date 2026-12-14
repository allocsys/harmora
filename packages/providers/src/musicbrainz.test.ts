import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderRegistry } from "@harmora/core";
import { MusicBrainzError, createMusicBrainzProvider } from "./index.ts";
import type { MusicBrainzOptions } from "./index.ts";

interface Call {
  readonly url: URL;
  readonly headers: Headers;
  readonly at: number;
}

function make(body: unknown, extra: { status?: number; options?: Partial<MusicBrainzOptions> } = {}) {
  const calls: Call[] = [];
  const clock = { time: 1000 };
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({
      url: new URL(input instanceof Request ? input.url : input),
      headers: new Headers(init?.headers),
      at: clock.time,
    });
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return new Response(text, { status: extra.status ?? 200 });
  };
  const provider = createMusicBrainzProvider({
    userAgent: "Harmora-test/0.0 (test@example.com)",
    fetch: impl as typeof fetch,
    now: () => clock.time,
    sleep: async (ms) => {
      clock.time += ms;
    },
    ...extra.options,
  });
  return { provider, calls, clock };
}

function need<T>(fn: T | undefined): T {
  assert.ok(fn, "capability missing");
  return fn;
}

const googoosh = {
  id: "a-1",
  score: 100,
  name: "Googoosh",
  "sort-name": "Googoosh",
  country: "IR",
  aliases: [{ name: "گوگوش" }, { name: "Googoosh" }, { name: "Faegheh Atashin" }],
  tags: [
    { name: "pop", count: 1 },
    { name: "persian", count: 3 },
    { name: "wrong", count: 0 },
  ],
};

test("artistInfo maps country, aliases and tags and identifies the client", async () => {
  const { provider, calls } = make({ artists: [googoosh] });

  assert.deepEqual(await need(provider.artistInfo).call(provider, "Googoosh"), {
    name: "Googoosh",
    aliases: ["گوگوش", "Faegheh Atashin"],
    tags: ["persian", "pop"],
    country: "IR",
    externalIds: { musicbrainz: "a-1" },
  });
  const call = calls[0];
  assert.equal(call?.url.pathname, "/ws/2/artist");
  assert.equal(call?.url.searchParams.get("fmt"), "json");
  assert.equal(call?.url.searchParams.get("query"), 'artist:"Googoosh" OR alias:"Googoosh"');
  assert.equal(call?.headers.get("user-agent"), "Harmora-test/0.0 (test@example.com)");
});

test("artistInfo matches Persian aliases across letter variants", async () => {
  const artist = { id: "a-2", score: 90, name: "Kiosk", aliases: [{ name: "کیوسک" }] };
  const { provider } = make({ artists: [artist] });
  // Typed with Arabic kaf and yeh.
  const info = await need(provider.artistInfo).call(provider, "كيوسك");
  assert.equal(info?.name, "Kiosk");
});

test("artistInfo ignores fuzzy hits and placeholder countries", async () => {
  const fuzzy = make({ artists: [{ id: "x", score: 100, name: "Googoosh Tribute Band" }] });
  assert.equal(await need(fuzzy.provider.artistInfo).call(fuzzy.provider, "Googoosh"), undefined);

  const worldwide = make({ artists: [{ id: "w", score: 100, name: "Band", country: "XW" }] });
  const info = await need(worldwide.provider.artistInfo).call(worldwide.provider, "Band");
  assert.equal(info?.country, undefined);

  const blank = make({ artists: [googoosh] });
  assert.equal(await need(blank.provider.artistInfo).call(blank.provider, "  "), undefined);
  assert.equal(blank.calls.length, 0);
});

test("tracksByTag and search map recordings with full artist credits", async () => {
  const body = {
    recordings: [
      {
        id: "r-1",
        title: "Duet",
        "artist-credit": [
          { name: "A", joinphrase: " feat. " },
          { artist: { name: "B" } },
        ],
        tags: [{ name: "pop", count: 2 }],
        "first-release-date": "1975-03-21",
      },
      { id: "r-2", title: "No artist" },
    ],
  };
  const { provider, calls } = make(body);

  assert.deepEqual(await need(provider.tracksByTag).call(provider, "persian", 5), [
    { title: "Duet", artist: "A feat. B", tags: ["persian", "pop"], year: 1975, externalIds: { musicbrainz: "r-1" } },
  ]);
  const found = await need(provider.search).call(provider, 'duet: "live" AND (x)', 5);
  assert.deepEqual(found[0]?.tags, ["pop"]);

  assert.equal(calls[0]?.url.pathname, "/ws/2/recording");
  assert.equal(calls[0]?.url.searchParams.get("query"), 'tag:"persian"');
  assert.equal(calls[1]?.url.searchParams.get("query"), 'duet\\: \\"live\\" and \\(x\\)');
});

test("concurrent requests are spaced at least 1100 ms apart", async () => {
  const { provider, calls, clock } = make({ recordings: [] });
  const search = need(provider.search);

  await Promise.all(["a", "b", "c"].map((q) => search.call(provider, q, 1)));
  assert.deepEqual(
    calls.map((c) => c.at),
    [1000, 2100, 3200],
  );

  // After an idle period there is nothing to wait for.
  clock.time = 10_000;
  await search.call(provider, "d", 1);
  assert.equal(calls[3]?.at, 10_000);
});

test("errors, bad limits and a missing userAgent are rejected", async () => {
  const limited = make({ error: "rate limit" }, { status: 503 });
  await assert.rejects(
    () => need(limited.provider.search).call(limited.provider, "q", 5),
    (error: unknown) => error instanceof MusicBrainzError && error.status === 503,
  );

  const garbled = make("<html>");
  await assert.rejects(() => need(garbled.provider.search).call(garbled.provider, "q", 5), MusicBrainzError);

  const { provider, calls } = make({});
  await assert.rejects(() => need(provider.search).call(provider, "q", 101), RangeError);
  await assert.rejects(() => need(provider.tracksByTag).call(provider, "pop", 0), RangeError);
  assert.equal(calls.length, 0);

  assert.throws(() => createMusicBrainzProvider({ userAgent: " " }), /userAgent/);
});

test("retries a 503 with backoff and then succeeds", async () => {
  const calls: number[] = [];
  const clock = { time: 0 };
  const responses = [
    new Response("busy", { status: 503 }),
    new Response("busy", { status: 503, headers: { "retry-after": "3" } }),
    new Response(JSON.stringify({ recordings: [] }), { status: 200 }),
  ];
  const provider = createMusicBrainzProvider({
    userAgent: "Harmora-test/0.0 (test@example.com)",
    fetch: (async () => {
      calls.push(clock.time);
      return responses.shift()!;
    }) as typeof fetch,
    now: () => clock.time,
    sleep: async (ms) => {
      clock.time += ms;
    },
  });
  assert.deepEqual(await need(provider.search).call(provider, "q", 5), []);
  // 2000ms backoff, then the server's Retry-After of 3s; the 1100ms spacing is already covered.
  assert.deepEqual(calls, [0, 2000, 5000]);
});

test("gives up after maxRetries and never retries other errors", async () => {
  const busy = make({}, { status: 503, options: { maxRetries: 1 } });
  await assert.rejects(() => need(busy.provider.search).call(busy.provider, "q", 5), MusicBrainzError);
  assert.equal(busy.calls.length, 2);

  const missing = make({}, { status: 404 });
  await assert.rejects(() => need(missing.provider.search).call(missing.provider, "q", 5), MusicBrainzError);
  assert.equal(missing.calls.length, 1);
});

test("plugs into ProviderRegistry.queryArtistInfo", async () => {
  const registry = new ProviderRegistry();
  registry.register(make({ artists: [googoosh] }).provider);
  const result = await registry.queryArtistInfo("گوگوش");
  assert.deepEqual(result.sources, ["musicbrainz"]);
  assert.equal(result.info?.country, "IR");
});

test("artists asked about together share one request", async () => {
  const queries: string[] = [];
  const provider = createMusicBrainzProvider({
    userAgent: "Harmora-test/0.0 (test@example.com)",
    minIntervalMs: 0,
    fetch: (async (url: URL) => {
      queries.push(url.searchParams.get("query")!);
      return Response.json({ count: 2, artists: [{ name: "Ebi" }, { name: "Dariush" }] });
    }) as typeof fetch,
  });
  const found = await Promise.all(["Ebi", "Dariush", "Nobody"].map((name) => provider.artistInfo!(name)));
  assert.deepEqual(found.map((info) => info?.name), ["Ebi", "Dariush", undefined]);
  assert.equal(queries.length, 1);
  assert.match(queries[0]!, /Ebi.*Dariush.*Nobody/);
});

test("searchArtists returns fuzzy hits with their aliases, best score first", async () => {
  const { provider } = make({ artists: [{ id: "b", score: 40, name: "Googoosh Tribute" }, googoosh] });
  const found = await need(provider.searchArtists).call(provider, "گوگوش", 5);
  assert.equal(found[0]?.name, "Googoosh");
  assert.deepEqual(found[0]?.aliases, ["گوگوش", "Faegheh Atashin"]);
  assert.equal(found[1]?.name, "Googoosh Tribute");
});

test("a call that would queue behind too many others fails at once, and the line clears", async () => {
  const { provider, calls } = make({ artists: [] }, { options: { minIntervalMs: 1000, maxQueued: 3 } });
  const search = (name: string) => need(provider.searchArtists)(name, 3);
  const results = await Promise.allSettled(["a", "b", "c", "d", "e", "f"].map(search));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 3);
  const refused = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  assert.equal(refused.length, 3);
  assert.ok(refused.every((r) => r.reason instanceof MusicBrainzError && r.reason.status === 429));
  assert.equal(calls.length, 3);
  // Once the line has gone, calls are accepted again.
  await search("g");
  assert.equal(calls.length, 4);
});

test("a request that waited too long for its turn is dropped without being sent", async () => {
  const { provider, calls } = make({ artists: [] }, { options: { maxWaitMs: 1500 } });
  const search = (name: string) => need(provider.searchArtists).call(provider, name, 3);
  const results = await Promise.allSettled(["a", "b", "c", "d"].map(search));
  // "a" goes at once and "b" after one interval; "c" and "d" waited past the limit.
  assert.equal(calls.length, 2);
  const dropped = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  assert.equal(dropped.length, 2);
  assert.ok(dropped.every((r) => r.reason instanceof MusicBrainzError && r.reason.status === 408));
});

test("dropped requests give their turn back, so the next one isn't delayed for them", async () => {
  const { provider, calls, clock } = make({ artists: [] }, { options: { maxWaitMs: 1500 } });
  const search = (name: string) => need(provider.searchArtists).call(provider, name, 3);
  await Promise.allSettled(["a", "b", "c", "d"].map(search));
  const after = clock.time;
  await search("e");
  // The slots of "c" and "d" were returned: only the spacing after "b" applies.
  assert.equal(calls.length, 3);
  assert.equal(calls[2]?.at, after);
  assert.equal(calls[2]!.at - calls[1]!.at, 1100);
});

test("artist lookups that waited too long are dropped and cost no request", async () => {
  const { provider, calls } = make({ artists: [googoosh] }, { options: { maxWaitMs: 500 } });
  // Something else holds the turn, so the lookups wait a whole interval.
  const first = need(provider.searchArtists).call(provider, "x", 3);
  const lookups = await Promise.allSettled([
    need(provider.artistInfo).call(provider, "Googoosh"),
    need(provider.artistInfo).call(provider, "Kian"),
  ]);
  await first;
  assert.equal(calls.length, 1);
  assert.ok(lookups.every((r) => r.status === "rejected" && r.reason instanceof MusicBrainzError && r.reason.status === 408));
  // The queue is not stuck: a lookup made now is answered.
  const info = await need(provider.artistInfo).call(provider, "Googoosh");
  assert.equal(info?.name, "Googoosh");
  assert.equal(calls.length, 2);
});

test("lookups that are still fresh when their turn comes are sent together as before", async () => {
  const { provider, calls } = make({ artists: [googoosh] }, { options: { maxWaitMs: 5000 } });
  const first = need(provider.searchArtists).call(provider, "x", 3);
  const [info] = await Promise.all([need(provider.artistInfo).call(provider, "Googoosh"), first]);
  assert.equal(info?.name, "Googoosh");
  assert.equal(calls.length, 2);
});

test("trackVersions follows the song to its work and returns other artists as confirmed", async () => {
  const recording = (id: string, title: string, artist: string) => ({ id, title, "artist-credit": [{ name: artist }] });
  const paths: string[] = [];
  const impl = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    paths.push(url.pathname);
    if (url.pathname.endsWith("/recording/r1")) return Response.json({ relations: [{ work: { id: "w1" } }] });
    if (url.searchParams.get("work") === "w1") {
      return Response.json({ recordings: [recording("r1", "Song", "Ebi"), recording("r2", "ترانه", "Dariush")] });
    }
    return Response.json({ recordings: [recording("r1", "Song", "Ebi")] });
  };
  const provider = createMusicBrainzProvider({
    userAgent: "Harmora-test/0.0 (test@example.com)",
    fetch: impl as typeof fetch,
    minIntervalMs: 0,
  });
  const found = await provider.trackVersions?.({ title: "Song", artist: "Ebi" }, 5);
  assert.deepEqual(found?.map((v) => [v.track.artist, v.confirmed]), [["Dariush", true]]);
  assert.equal(paths.length, 3);
});
