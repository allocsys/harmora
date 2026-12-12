import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderRegistry } from "./index.ts";
import type { ArtistInfo, Provider } from "./index.ts";

function info(name: string, extra: Partial<ArtistInfo> = {}): ArtistInfo {
  return { name, aliases: [], tags: [], externalIds: {}, ...extra };
}

function withInfo(id: string, result: ArtistInfo | undefined): Provider {
  return { id, artistInfo: async () => result };
}

test("merges artist info: first defined country wins, aliases and tags union", async () => {
  const registry = new ProviderRegistry();
  registry.register(
    withInfo("mb", info("Googoosh", { aliases: ["گوگوش"], tags: ["persian", "pop"], country: "IR", language: "fa", externalIds: { musicbrainz: "a-1" } })),
  );
  registry.register(withInfo("other", info("Googoosh", { aliases: ["Faegheh Atashin"], tags: ["pop", "retro"], country: "SE", externalIds: { musicbrainz: "zzz", other: "9" } })));

  const { info: merged, sources, failures } = await registry.queryArtistInfo("googoosh");

  assert.equal(failures.length, 0);
  assert.deepEqual(sources, ["mb", "other"]);
  assert.equal(merged?.name, "Googoosh");
  assert.equal(merged?.country, "IR");
  assert.equal(merged?.language, "fa");
  assert.deepEqual(merged?.aliases, ["گوگوش", "Faegheh Atashin"]);
  assert.deepEqual(merged?.tags, ["persian", "pop", "retro"]);
  assert.deepEqual(merged?.externalIds, { musicbrainz: "a-1", other: "9" });
});

test("provider weight decides priority over registration order", async () => {
  const registry = new ProviderRegistry();
  registry.register(withInfo("low", info("Artist", { country: "US" })), { weight: 1 });
  registry.register(withInfo("high", info("Artist", { country: "IR" })), { weight: 5 });

  const result = await registry.queryArtistInfo("artist");
  assert.equal(result.info?.country, "IR");
  assert.deepEqual(result.sources, ["high", "low"]);
});

test("a lower-priority provider fills gaps; differing names become aliases", async () => {
  const registry = new ProviderRegistry();
  registry.register(withInfo("a", info("Googoosh", { tags: ["pop"] })), { weight: 2 });
  registry.register(withInfo("b", info("گوگوش", { country: "IR" })));

  const { info: merged } = await registry.queryArtistInfo("x");
  assert.equal(merged?.name, "Googoosh");
  assert.equal(merged?.country, "IR");
  assert.deepEqual(merged?.aliases, ["گوگوش"]);
});

test("aliases are deduped after Persian normalization and never repeat the name", async () => {
  const registry = new ProviderRegistry();
  registry.register(
    withInfo("a", info("Kian", { aliases: ["\u06A9\u06CC\u0627\u0646", "KIAN"] })),
    { weight: 2 },
  );
  registry.register(withInfo("b", info("Kian", { aliases: ["\u0643\u064A\u0627\u0646"] })));

  const { info: merged } = await registry.queryArtistInfo("kian");
  assert.deepEqual(merged?.aliases, ["\u06A9\u06CC\u0627\u0646"]);
});

test("failures are reported, unknown artists give undefined, other providers are skipped", async () => {
  const registry = new ProviderRegistry();
  const boom = new Error("503");
  registry.register({ id: "broken", artistInfo: async () => { throw boom; } });
  registry.register(withInfo("empty", undefined));
  registry.register({ id: "no-capability", search: async () => [] });

  assert.deepEqual(registry.supporting("artistInfo"), ["broken", "empty"]);
  const result = await registry.queryArtistInfo("nobody");
  assert.equal(result.info, undefined);
  assert.deepEqual(result.sources, []);
  assert.deepEqual(result.failures, [{ providerId: "broken", error: boom }]);
});
