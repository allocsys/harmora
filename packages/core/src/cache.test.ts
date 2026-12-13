import assert from "node:assert/strict";
import { test } from "node:test";
import { withCache, withStoredArtistInfo } from "./index.ts";
import type { CacheOptions, Provider } from "./index.ts";

function setup(options: CacheOptions = {}) {
  const calls: string[] = [];
  let fail = false;
  const clock = { time: 0 };
  const inner: Provider = {
    id: "inner",
    async search(query) {
      calls.push(query);
      if (fail) throw new Error("down");
      return [{ title: query, artist: "A", tags: [], externalIds: {} }];
    },
  };
  const provider = withCache(inner, { now: () => clock.time, ...options });
  const search = (q: string, limit = 5) => provider.search!(q, limit);
  return { provider, search, calls, clock, setFail: (v: boolean) => (fail = v) };
}

test("reuses answers until they expire, keyed by all arguments", async () => {
  const { search, calls, clock } = setup({ ttlMs: 100 });
  await search("a");
  await search("a");
  await search("a", 6);
  assert.deepEqual(calls, ["a", "a"]);
  clock.time = 100;
  await search("a");
  assert.equal(calls.length, 3);
});

test("shares overlapping calls and does not cache failures", async () => {
  const { search, calls, setFail } = setup();
  await Promise.all([search("a"), search("a")]);
  assert.equal(calls.length, 1);

  setFail(true);
  await assert.rejects(() => search("b"), /down/);
  setFail(false);
  assert.equal((await search("b"))[0]?.title, "b");
  assert.equal(calls.length, 3);
});

test("drops the least recently used entry and keeps the provider shape", async () => {
  const { provider, search, calls } = setup({ maxEntries: 2 });
  await search("a");
  await search("b");
  await search("a");
  await search("c"); // evicts b
  await search("a");
  await search("b");
  assert.deepEqual(calls, ["a", "b", "c", "b"]);
  assert.equal(provider.id, "inner");
  assert.equal(provider.similarTracks, undefined);
  assert.throws(() => withCache(provider, { ttlMs: 0 }), RangeError);
});

test("stored artist info is reused, including unknown artists, and survives a broken store", async () => {
  let calls = 0;
  const provider = { id: "p", artistInfo: async () => void calls++ };
  const saved = new Map<string, { info: null; fetchedAt: number }>();
  const stored = withStoredArtistInfo(provider, {
    get: async (key) => saved.get(key),
    set: async (key, _info, fetchedAt) => void saved.set(key, { info: null, fetchedAt }),
  });
  await stored.artistInfo!("Ebi");
  await stored.artistInfo!("ebi");
  assert.equal(calls, 1);
  const broken = async (): Promise<never> => Promise.reject(new Error("down"));
  await withStoredArtistInfo(provider, { get: broken, set: broken }).artistInfo!("Ebi");
  assert.equal(calls, 2);
});

test("preview links are never cached: they expire within minutes", async () => {
  let n = 0;
  const provider = withCache({ id: "p", previewUrl: async () => `https://prev.example/${++n}.mp3` }, { ttlMs: 1000 });
  const track = { title: "a", artist: "b", tags: [], externalIds: {} };
  assert.equal(await provider.previewUrl!(track), "https://prev.example/1.mp3");
  assert.equal(await provider.previewUrl!(track), "https://prev.example/2.mp3");
});
