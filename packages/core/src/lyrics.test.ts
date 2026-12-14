import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderRegistry, withCache } from "./index.ts";
import type { Provider } from "./index.ts";

const ask = { title: "Song", artist: "Singer" };
const words = { text: "la la", instrumental: false };

test("lyrics come from the best provider that has them", async () => {
  const registry = new ProviderRegistry();
  registry.register({ id: "empty", lyrics: async () => undefined }, { weight: 3 });
  registry.register({ id: "has", lyrics: async () => words }, { weight: 2 });
  registry.register({ id: "other", lyrics: async () => ({ text: "x", instrumental: false }) }, { weight: 1 });
  assert.deepEqual(await registry.queryLyrics(ask), { lyrics: words, failed: false });
});

test("a failing provider is skipped, and failed says so only if nobody had them", async () => {
  const broken: Provider = {
    id: "broken",
    lyrics: async () => {
      throw new Error("down");
    },
  };
  const none = new ProviderRegistry();
  none.register(broken);
  assert.deepEqual(await none.queryLyrics(ask), { lyrics: undefined, failed: true });

  const some = new ProviderRegistry();
  some.register(broken, { weight: 2 });
  some.register({ id: "has", lyrics: async () => words });
  assert.deepEqual(await some.queryLyrics(ask), { lyrics: words, failed: false });
});

test("no provider with the capability means no lyrics and no failure", async () => {
  const registry = new ProviderRegistry();
  registry.register({ id: "plain", search: async () => [] });
  assert.deepEqual(await registry.queryLyrics(ask), { lyrics: undefined, failed: false });
});

test("the cache never keeps lyrics", async () => {
  let calls = 0;
  const cached = withCache({
    id: "p",
    lyrics: async () => {
      calls++;
      return words;
    },
  });
  await cached.lyrics?.(ask);
  await cached.lyrics?.(ask);
  assert.equal(calls, 2);
});
