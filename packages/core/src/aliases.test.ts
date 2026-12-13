import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderRegistry, plainArtistKey, resolveArtistKeys } from "./index.ts";
import type { ArtistInfo, Provider } from "./index.ts";

const opts = { maxLookups: 10, timeoutMs: 1000 };

function registryWith(artistInfo: NonNullable<Provider["artistInfo"]>): ProviderRegistry {
  const registry = new ProviderRegistry();
  registry.register({ id: "p", artistInfo });
  return registry;
}

const info = (name: string, aliases: string[]): ArtistInfo => ({ name, aliases, tags: [], externalIds: {} });

test("spellings of one artist share a key; unknown names keep their plain key", async () => {
  const registry = registryWith(async (name) =>
    name === "Googoosh" ? info("Googoosh", ["گوگوش", "Googoosh Atashin"]) : undefined,
  );
  const { keyOf, failures } = await resolveArtistKeys(registry, ["Googoosh", "Nobody"], opts);
  assert.deepEqual(failures, []);
  assert.equal(keyOf("گوگوش"), keyOf("googoosh"));
  assert.equal(keyOf("Googoosh Atashin"), keyOf("GOOGOOSH"));
  assert.notEqual(keyOf("Ebi"), keyOf("Googoosh"));
  assert.equal(keyOf("  Nobody "), plainArtistKey("Nobody"));
});

test("Persian orthographic variants of an alias still match", async () => {
  const registry = registryWith(async () => info("Hayedeh", ["هايده"]));
  const { keyOf } = await resolveArtistKeys(registry, ["Hayedeh"], opts);
  assert.equal(keyOf("هایده"), keyOf("Hayedeh"));
});

test("artists sharing an alias are merged transitively", async () => {
  const registry = registryWith(async (name) =>
    name === "A" ? info("A", ["shared"]) : name === "B" ? info("B", ["shared"]) : undefined,
  );
  const { keyOf } = await resolveArtistKeys(registry, ["A", "B"], opts);
  assert.equal(keyOf("a"), keyOf("b"));
});

test("only maxLookups artists are looked up, in the given order", async () => {
  const asked: string[] = [];
  const registry = registryWith(async (name) => {
    asked.push(name);
    return undefined;
  });
  await resolveArtistKeys(registry, ["one", "ONE", "two", "three"], { maxLookups: 2, timeoutMs: 1000 });
  assert.deepEqual(asked, ["one", "two"]);
});

test("failures are reported, and a slow lookup is not waited for", async () => {
  const broken = new ProviderRegistry();
  broken.register({
    id: "broken",
    artistInfo: async () => {
      throw new Error("down");
    },
  });
  const failed = await resolveArtistKeys(broken, ["x"], opts);
  assert.equal(failed.failures[0]?.providerId, "broken");
  assert.equal(failed.keyOf("x"), plainArtistKey("x"));

  const slow = registryWith(() => new Promise<ArtistInfo>((resolve) => setTimeout(() => resolve(info("x", ["y"])), 200)));
  const started = Date.now();
  const { keyOf } = await resolveArtistKeys(slow, ["x"], { maxLookups: 5, timeoutMs: 20 });
  assert.ok(Date.now() - started < 150, "did not wait for the slow lookup");
  assert.notEqual(keyOf("x"), keyOf("y"));
});

test("known groups merge spellings without a lookup, and new ones are reported as learned", async () => {
  const asked: string[] = [];
  const registry = registryWith(async (name) => {
    asked.push(name);
    return name === "Ebi" ? info("Ebi", ["ابی"]) : undefined;
  });
  const known = [["Googoosh", "گوگوش"]];
  const { keyOf, learned } = await resolveArtistKeys(registry, ["Googoosh", "Ebi"], { ...opts, known });
  assert.deepEqual(asked, ["Ebi"], "a covered artist is not looked up again");
  assert.equal(keyOf("گوگوش"), keyOf("Googoosh"));
  assert.equal(keyOf("ابی"), keyOf("Ebi"));
  assert.deepEqual(learned, [["Ebi", "Ebi", "ابی"]]);
});
