import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderRegistry, trackKey } from "./index.ts";
import type { Provider, Track } from "./index.ts";

function track(title: string, artist: string, extra: Partial<Track> = {}): Track {
  return { title, artist, tags: [], externalIds: {}, ...extra };
}

function fake(id: string, tracks: readonly Track[]): Provider {
  return { id, similarTracks: async () => tracks, search: async () => tracks };
}

test("trackKey ignores case and extra whitespace but keeps distinct titles apart", () => {
  assert.equal(trackKey(track(" Hello  World ", "ADELE")), trackKey(track("hello world", "Adele")));
  assert.notEqual(trackKey(track("Hello", "Adele")), trackKey(track("Hello", "Lionel Richie")));
  assert.notEqual(trackKey(track("夜に駆ける", "YOASOBI")), trackKey(track("群青", "YOASOBI")));
});

test("merges and dedupes across providers, unioning tags and ids", async () => {
  const registry = new ProviderRegistry();
  registry.register(
    fake("a", [track("Song", "Artist", { tags: ["pop"], externalIds: { a: "1" } })]),
  );
  registry.register(
    fake("b", [
      track("song", "artist", { tags: ["pop", "chill"], country: "SE", externalIds: { b: "2" } }),
      track("Other", "Someone"),
    ]),
  );

  const { candidates, failures } = await registry.queryTracks("similarTracks", { title: "x", artist: "y" }, 10);

  assert.equal(failures.length, 0);
  assert.equal(candidates.length, 2);
  const [first, second] = candidates;
  assert.deepEqual(first?.sources, ["a", "b"]);
  assert.equal(first?.weight, 2);
  assert.deepEqual(first?.track.tags, ["pop", "chill"]);
  assert.equal(first?.track.country, "SE");
  assert.deepEqual(first?.track.externalIds, { a: "1", b: "2" });
  assert.equal(second?.track.title, "Other");
});

test("per-provider weights order candidates", async () => {
  const registry = new ProviderRegistry();
  registry.register(fake("low", [track("Low pick", "X")]), { weight: 1 });
  registry.register(fake("high", [track("High pick", "Y")]), { weight: 3 });

  const { candidates } = await registry.queryTracks("search", "anything", 5);
  assert.deepEqual(
    candidates.map((c) => c.track.title),
    ["High pick", "Low pick"],
  );
});

test("a failing provider is skipped and reported, not fatal", async () => {
  const registry = new ProviderRegistry();
  const boom = new Error("rate limited");
  registry.register({
    id: "broken",
    search: async () => {
      throw boom;
    },
  });
  registry.register(fake("ok", [track("Fine", "Z")]));

  const { candidates, failures } = await registry.queryTracks("search", "q", 5);
  assert.equal(candidates.length, 1);
  assert.deepEqual(failures, [{ providerId: "broken", error: boom }]);
});

test("providers lacking the capability are not called", async () => {
  const registry = new ProviderRegistry();
  registry.register({ id: "tags-only", tagsForTrack: async () => ["rock"] });
  registry.register(fake("full", [track("T", "A")]));

  assert.deepEqual(registry.supporting("tagsForTrack"), ["tags-only"]);
  assert.deepEqual(registry.supporting("chartsByCountry"), []);
  const { candidates } = await registry.queryTracks("chartsByCountry", "JP", 5);
  assert.deepEqual(candidates, []);
});

test("unregister removes a provider; duplicate ids and bad weights are rejected", async () => {
  const registry = new ProviderRegistry();
  registry.register(fake("a", [track("T", "A")]));
  assert.throws(() => registry.register(fake("a", [])), /already registered/);
  assert.throws(() => registry.register(fake("b", []), { weight: 0 }), RangeError);
  assert.throws(() => registry.register(fake("c", []), { weight: Number.NaN }), RangeError);

  assert.equal(registry.unregister("a"), true);
  assert.equal(registry.unregister("a"), false);
  const { candidates } = await registry.queryTracks("search", "q", 5);
  assert.deepEqual(candidates, []);
});

test("duplicates within one provider count once", async () => {
  const registry = new ProviderRegistry();
  registry.register(fake("a", [track("Dup", "X"), track("dup", "x")]));
  const { candidates } = await registry.queryTracks("search", "q", 5);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.weight, 1);
});

test("tracks sharing an external ID merge even when names differ (e.g. Latin vs Persian script)", async () => {
  const registry = new ProviderRegistry();
  registry.register(
    fake("lastfm", [track("Hello", "Googoosh", { externalIds: { musicbrainz: "mbid-1" } })]),
  );
  registry.register(
    fake("mb", [
      track("سلام", "گوگوش", { country: "IR", language: "fa", externalIds: { musicbrainz: "mbid-1" } }),
    ]),
  );

  const { candidates } = await registry.queryTracks("search", "q", 5);
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0]?.sources, ["lastfm", "mb"]);
  assert.equal(candidates[0]?.track.country, "IR");
  assert.equal(candidates[0]?.track.language, "fa");
});

test("later same-name tracks join a candidate that was merged via external ID", async () => {
  const registry = new ProviderRegistry();
  registry.register(fake("a", [track("Hello", "Googoosh", { externalIds: { musicbrainz: "m1" } })]));
  registry.register(fake("b", [track("سلام", "گوگوش", { externalIds: { musicbrainz: "m1" } })]));
  registry.register(fake("c", [track("سلام", "گوگوش")]));

  const { candidates } = await registry.queryTracks("search", "q", 5);
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0]?.sources, ["a", "b", "c"]);
});

test("different external IDs with the same names still merge by name; blank IDs are ignored", async () => {
  const registry = new ProviderRegistry();
  registry.register(fake("a", [track("T", "A", { externalIds: { musicbrainz: "" } })]));
  registry.register(fake("b", [track("t", "a", { externalIds: { musicbrainz: "" } })]));
  registry.register(fake("c", [track("Other", "B", { externalIds: { musicbrainz: "" } })]));

  const { candidates } = await registry.queryTracks("search", "q", 5);
  assert.equal(candidates.length, 2);
  assert.deepEqual(candidates[0]?.sources, ["a", "b"]);
});

test("a fresh preview comes from the best provider that has one; failures are skipped", async () => {
  const registry = new ProviderRegistry();
  registry.register({ id: "broken", previewUrl: async () => { throw new Error("down"); } }, { weight: 3 });
  registry.register({ id: "none", previewUrl: async () => undefined }, { weight: 2 });
  registry.register({ id: "good", previewUrl: async () => "https://prev.example/fresh.mp3" });
  assert.equal(await registry.queryPreview(track("A", "B")), "https://prev.example/fresh.mp3");
  assert.equal(await new ProviderRegistry().queryPreview(track("A", "B")), undefined);
});
