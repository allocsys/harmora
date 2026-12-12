import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderRegistry, RecommendationEngine, UnknownSongError, UnknownUserError } from "@harmora/core";
import type { Provider, Track } from "@harmora/core";
import { InMemoryUserStore } from "./index.ts";

const t = (artist: string, title: string, tags: string[] = []): Track => ({ artist, title, tags, externalIds: {} });

const fake: Provider = {
  id: "fake",
  similarTracks: async () => [t("Near", "Close One"), t("Fav", "Known")],
  artistTopTracks: async (artist) => [1, 2, 3].map((n) => t(artist, `${artist} hit ${n}`)),
  similarArtists: async () => [{ name: "Cousin", tags: [], externalIds: {} }],
  artistInfo: async (name) => ({ name, aliases: [], tags: ["persian pop"], externalIds: {} }),
  tracksByTag: async (tag) => [t(`${tag} act`, `${tag} song`, [tag])],
  chartsByCountry: async () => [t("Charter", "Chart Song"), t("Blocked", "Nope")],
  tagsForTrack: async () => ["dreamy"],
};

function setup(...providers: Provider[]) {
  const registry = new ProviderRegistry();
  for (const provider of providers) registry.register(provider);
  const store = new InMemoryUserStore();
  return { store, engine: new RecommendationEngine({ registry, store, random: () => 0, now: () => 5 }) };
}

const input = {
  country: "ir",
  favoriteArtists: ["Fav"],
  favoriteTracks: [{ artist: "Fav", title: "Known" }],
  avoidArtists: ["blocked"],
};

test("recommends from every source with reasons, within the rules", async () => {
  const { engine } = setup(fake);
  const { userId, country } = await engine.createProfile(input);
  assert.equal(country, "IR");

  const { songs, failures } = await engine.recommend(userId, { count: 50, mood: "calm" });
  assert.deepEqual(failures, []);

  const titles = songs.map((s) => s.track.title);
  assert.ok(!titles.includes("Known"), "favorite track is not suggested again");
  assert.ok(!titles.includes("Nope"), "avoided artist is excluded");
  assert.equal(songs.filter((s) => s.track.artist === "Fav").length, 2, "at most two per artist");
  assert.equal(new Set(songs.map((s) => s.songId)).size, songs.length);

  const kinds = new Set(songs.flatMap((s) => s.reasons.map((r) => r.kind)));
  assert.deepEqual(
    [...kinds].sort(),
    ["country-chart", "favorite-artist", "mood", "similar-artist", "similar-track", "tag"],
  );
  assert.deepEqual(songs.map((s) => s.score), songs.map((s) => s.score).sort((a, b) => b - a));
});

test("ratings remove the song and move its artist up or down", async () => {
  const { engine, store } = setup(fake);
  const { userId } = await engine.createProfile(input);
  const first = await engine.recommend(userId, { count: 50 });
  const scoreOf = (songs: typeof first.songs, title: string) => songs.find((s) => s.track.title === title)?.score;
  const cousin = first.songs.find((s) => s.track.artist === "Cousin");
  const chart = first.songs.find((s) => s.track.title === "Chart Song");
  assert.ok(cousin && chart);

  await engine.recordRating(userId, chart.songId, 1);
  await engine.recordRating(userId, cousin.songId, 5);
  // Tags were fetched for an untagged song, so the rating can generalize.
  assert.deepEqual((await store.listRatings(userId))[0]?.track.tags, ["dreamy"]);

  const second = await engine.recommend(userId, { count: 50 });
  assert.equal(scoreOf(second.songs, chart.track.title), undefined);
  const sibling = first.songs.find((s) => s.track.artist === "Cousin" && s.songId !== cousin.songId);
  assert.ok(sibling);
  assert.ok((scoreOf(second.songs, sibling.track.title) ?? 0) > sibling.score);

  // Changing a rating replaces it rather than adding another.
  await engine.recordRating(userId, cousin.songId, 2);
  assert.equal((await store.listRatings(userId)).length, 2);
});

test("a failing provider is reported and the rest still recommend", async () => {
  const broken: Provider = {
    id: "broken",
    chartsByCountry: async () => {
      throw new Error("down");
    },
  };
  const { engine } = setup(fake, broken);
  const { userId } = await engine.createProfile(input);
  const { songs, failures } = await engine.recommend(userId, { count: 3 });
  assert.equal(songs.length, 3);
  assert.equal(failures[0]?.providerId, "broken");
});

test("rejects bad input, unknown users and unknown songs; deleteUser forgets", async () => {
  const { engine } = setup(fake);
  await assert.rejects(() => engine.createProfile({ country: "Iran" }), RangeError);
  const { userId } = await engine.createProfile(input);
  await assert.rejects(() => engine.recommend(userId, { count: 0 }), RangeError);
  await assert.rejects(() => engine.recordRating(userId, "nope", 5), UnknownSongError);
  await assert.rejects(() => engine.recordRating(userId, "nope", 6 as 5), RangeError);
  await engine.deleteUser(userId);
  await assert.rejects(() => engine.recommend(userId, { count: 1 }), UnknownUserError);
});

test("songs from the listener's formative years get a bonus", async () => {
  const eras: Provider = {
    id: "eras",
    chartsByCountry: async () => [
      { ...t("New", "Recent"), year: 2025 },
      { ...t("Old", "Classic"), year: 2000 },
    ],
  };
  const registry = new ProviderRegistry();
  registry.register(eras);
  const engine = new RecommendationEngine({
    registry,
    store: new InMemoryUserStore(),
    random: () => 0,
    now: () => Date.UTC(2026, 0, 1),
  });
  const { userId } = await engine.createProfile({ country: "ES", age: 42 }); // was 16 in 2000
  const { songs } = await engine.recommend(userId, { count: 2 });
  assert.deepEqual(songs.map((s) => s.track.title), ["Classic", "Recent"]);
});

test("one artist's Latin and Persian spellings count as the same artist", async () => {
  const provider: Provider = {
    id: "mixed",
    artistInfo: async (name) =>
      name.toLowerCase() === "googoosh" ? { name: "Googoosh", aliases: ["گوگوش"], tags: [], externalIds: {} } : undefined,
    artistTopTracks: async (artist) =>
      artist === "Googoosh" ? [] : [1, 2, 3].map((n) => t(artist, `${artist} ${n}`)),
    similarArtists: async () => [],
    tracksByTag: async () => [t("گوگوش", "پیچک"), t("گوگوش", "ققنوس"), t("گوگوش", "بیا"), t("Other", "Plain")],
  };

  // Liking the Latin spelling lifts songs credited under the Persian one.
  const liked = setup(provider);
  const { userId } = await liked.engine.createProfile({ favoriteArtists: ["Googoosh"] });
  const { songs } = await liked.engine.recommend(userId, { count: 10, mood: "pop" });
  const scoreOf = (title: string) => songs.find((s) => s.track.title === title)?.score ?? NaN;
  assert.ok(scoreOf("پیچک") > scoreOf("Plain"), "Persian spelling gets the artist bonus");
  assert.equal(songs.filter((s) => s.track.artist === "گوگوش").length, 2, "at most two per artist");

  // Avoiding one spelling hides the other.
  const avoided = setup(provider);
  const other = await avoided.engine.createProfile({ avoidArtists: ["Googoosh"] });
  const result = await avoided.engine.recommend(other.userId, { count: 10, mood: "pop" });
  assert.deepEqual(result.songs.map((s) => s.track.title), ["Plain"]);

  // With lookups off, the spellings stay separate.
  const registry = new ProviderRegistry();
  registry.register(provider);
  const plain = new RecommendationEngine({ registry, store: new InMemoryUserStore(), random: () => 0, maxAliasLookups: 0 });
  const p = await plain.createProfile({ avoidArtists: ["Googoosh"] });
  const unmerged = await plain.recommend(p.userId, { count: 10, mood: "pop" });
  assert.ok(unmerged.songs.some((s) => s.track.artist === "گوگوش"));
});
