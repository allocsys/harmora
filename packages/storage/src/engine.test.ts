import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderRegistry, RECENCY, RecommendationEngine, UnknownSongError, UnknownUserError, activeAnswers, buildTaste, songId } from "@harmora/core";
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
  for (const group of ["favorite", "proxy", "wildcard"] as const) {
    const scores = songs.filter((s) => s.group === group).map((s) => s.score);
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a), `${group} songs are best first`);
  }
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

const catalog: Provider = {
  id: "catalog",
  artistTopTracks: async (artist) => [1, 2, 3].map((n) => t(artist, `${artist} ${n}`)),
  similarArtists: async (artist) =>
    ({
      Fav: ["Solo", "Shared", "Echo"],
      Other: ["Shared", "Other2"],
    })[artist]?.map((name) => ({ name, tags: [], externalIds: {} })) ?? [],
  tracksByTag: async (tag) => [t(`${tag} act`, `${tag} song 1`), t(`${tag} act`, `${tag} song 2`)],
  chartsByCountry: async () => [t("Charter", "Chart Song")],
};

test("a batch mixes favorites, proxies and a wildcard, alternating, without repeating an artist back to back", async () => {
  const { engine } = setup(catalog);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav", "Other"], country: "IR" });
  const { songs } = await engine.recommend(userId, { count: 8, mood: "calm" });
  assert.equal(songs.length, 8);

  const groups = songs.map((s) => s.group);
  assert.deepEqual(
    ["favorite", "proxy", "wildcard"].map((g) => groups.filter((x) => x === g).length),
    [4, 3, 1],
  );
  assert.ok(groups.every((g, i) => i === 0 || g !== groups[i - 1]), `groups alternate: ${groups.join(",")}`);
  songs.forEach((s, i) => assert.ok(i === 0 || s.track.artist !== songs[i - 1]?.track.artist));

  const proxy = songs.find((s) => s.group === "proxy");
  assert.equal(proxy?.reasons.some((r) => r.kind === "similar-artist"), true, "proxies say whose taste they follow");
  assert.ok(!songs.some((s) => s.group === "favorite" && !["Fav", "Other"].includes(s.track.artist)));
});

test("an artist that several liked artists point to is the better proxy", async () => {
  const { engine } = setup(catalog);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav", "Other"] });
  const { songs } = await engine.recommend(userId, { count: 20 });
  const best = (artist: string) => Math.max(...songs.filter((s) => s.track.artist === artist).map((s) => s.score));
  assert.ok(best("Shared") > best("Solo"), "liked by two seeds beats liked by one");
});

test("an artist the listener rated 1 star is not suggested again", async () => {
  const { engine } = setup(catalog);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav"] });
  const first = await engine.recommend(userId, { count: 20 });
  const solo = first.songs.find((s) => s.track.artist === "Solo");
  assert.ok(solo);
  await engine.recordRating(userId, solo.songId, 1);
  const second = await engine.recommend(userId, { count: 20 });
  assert.ok(!second.songs.some((s) => s.track.artist === "Solo"));
});

test("allowing an artist again brings them back, even after a 1 star rating", async () => {
  const { engine, store } = setup(catalog);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav"] });
  const first = await engine.recommend(userId, { count: 20 });
  const solo = first.songs.find((s) => s.track.artist === "Solo");
  assert.ok(solo);
  await engine.recordRating(userId, solo.songId, 1);
  await engine.updateProfile(userId, { avoidArtists: ["Solo", "Other"] });
  assert.ok(!(await engine.recommend(userId, { count: 20 })).songs.some((s) => s.track.artist === "Solo"));

  const profile = await engine.unavoidArtist(userId, " solo ");
  assert.deepEqual(profile.avoidArtists, ["Other"]);
  assert.equal((await store.listRatings(userId))[0]?.onlySong, true);
  assert.ok((await engine.recommend(userId, { count: 20 })).songs.some((s) => s.track.artist === "Solo"));

  // An artist that isn't on the list changes nothing.
  assert.deepEqual((await engine.unavoidArtist(userId, "Nobody")).avoidArtists, ["Other"]);
});

/** Six low-rated proxy songs by the given artists, with a favorite in Latin script. */
async function disappointed(artists: string[]) {
  let time = 0;
  const registry = new ProviderRegistry();
  const store = new InMemoryUserStore();
  const engine = new RecommendationEngine({ registry, store, random: () => 0, now: () => ++time });
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav"], languages: ["fa"] });
  let n = 0;
  const rate = async (artist: string, value: 1 | 5) => {
    const songId = `s${n++}`;
    await store.saveSongs(userId, [{ songId, track: t(artist, "-", ["x" + n]), group: "proxy" }]);
    await engine.recordRating(userId, songId, value);
  };
  for (const artist of artists) await rate(artist, 1);
  return { engine, store, userId, rate };
}

const persian = ["ا", "ب", "پ", "ت", "ج", "چ"];

test("the question lists the low songs, names what they share, and is not repeated", async () => {
  const { engine, store, userId, rate } = await disappointed(persian.slice(0, 3));
  const { due, lows, trait } = await engine.proxyFeedback(userId);
  assert.equal(due, true);
  assert.equal(lows.length, 3);
  assert.deepEqual(trait, { kind: "script", value: "persian" });

  await engine.askedProxyQuestion(userId, { songIds: lows.map((l) => l.songId), trait: trait! });
  assert.equal((await engine.proxyFeedback(userId)).due, false, "not asked again right away");
  await engine.answerProxyTrait(userId, true);
  await engine.answerProxyTrait(userId, true); // a second tap changes nothing
  const saved = (await store.getProfile(userId))!.proxyFeedback!;
  assert.equal(saved.answers?.length, 1);
  assert.equal(saved.pending, undefined);

  for (const artist of persian) await rate(artist, 1);
  assert.equal((await engine.proxyFeedback(userId)).trait?.value === "persian", false, "already answered");
});

test("songs with nothing in common are answered one by one", async () => {
  const { engine, store, userId } = await disappointed(["ا", "b", "پ"]);
  const { lows, trait } = await engine.proxyFeedback(userId);
  assert.equal(trait, undefined);
  await engine.askedProxyQuestion(userId, { songIds: lows.map((l) => l.songId) });
  const [first, second, third] = lows;
  await engine.answerProxySong(userId, first!.songId, "singer");
  await engine.answerProxySong(userId, second!.songId, "song");
  await engine.answerProxySong(userId, third!.songId, "style");
  const profile = (await store.getProfile(userId))!;
  assert.deepEqual(profile.avoidArtists, [first!.track.artist]);
  assert.equal(profile.proxyFeedback?.pending, undefined);
  assert.ok(profile.proxyFeedback?.answers?.every((a) => "trait" in a && a.trait.kind === "tag"));
  const ratings = await store.listRatings(userId);
  assert.equal(ratings.find((r) => r.songId === second!.songId)?.onlySong, true);
  const taste = buildTaste(profile, ratings);
  assert.equal(taste.artists.get(second!.track.artist), undefined, "one bad song doesn't count against the artist");
});

test("older ratings count less in taste, but never below the floor", () => {
  const day = 86_400_000;
  const now = 1000 * day;
  const profile = { userId: "u", languages: [], favoriteArtists: ["Kept"], favoriteTracks: [], avoidArtists: [] };
  const rated = (artist: string, days: number) => ({
    songId: artist,
    track: { title: "t", artist, tags: [], externalIds: {} },
    value: 5,
    ratedAt: now - days * day,
  }) as const;
  const taste = buildTaste(profile, [rated("New", 0), rated("Half", 180), rated("Old", 100_000)], undefined, now);
  const of = (name: string) => taste.artists.get(taste.artistKey(name));

  assert.equal(of("New"), 1);
  assert.equal(of("Half"), 0.625);
  assert.equal(of("Old"), RECENCY.floor);
  assert.equal(of("Kept"), 1);
});

test("an answer fades with later ratings and is dropped when the trait is rated well", async () => {
  const persianTrait = { kind: "script", value: "persian" } as const;
  const answers = [{ trait: persianTrait, agreed: true, at: 0 }];
  const rating = (artist: string, value: 1 | 5, ratedAt: number) => ({ songId: "s", track: t(artist, "-"), value, ratedAt });
  const strength = (ratings: ReturnType<typeof rating>[]) => activeAnswers(answers, ratings).dislikes.get("script:persian");
  assert.equal(strength([]), 1);
  assert.equal(strength(Array.from({ length: 15 }, () => rating("a", 1, 1))), 0.5);
  assert.equal(strength(Array.from({ length: 30 }, () => rating("a", 1, 1))), undefined);
  assert.equal(strength(Array.from({ length: 3 }, () => rating("ا", 5, 1))), undefined);
});

test("a yes moves new artists with that trait down", async () => {
  const provider: Provider = {
    ...catalog,
    artistTopTracks: async (artist) => [t(artist, artist === "Solo" ? "ترانه" : `${artist} hit`)],
  };
  const { engine } = setup(provider);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav", "Other"] });
  const score = async () =>
    (await engine.recommend(userId, { count: 20 })).songs.find((s) => s.track.artist === "Solo")!.score;
  const before = await score();
  await engine.askedProxyQuestion(userId, { songIds: [], trait: { kind: "script", value: "persian" } });
  await engine.answerProxyTrait(userId, true);
  assert.ok((await score()) < before);
});

test("happy proxy ratings never trigger the question", async () => {
  const { engine } = setup(catalog);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav", "Other"] });
  const { songs } = await engine.recommend(userId, { count: 20 });
  for (const song of songs.filter((s) => s.group === "proxy").slice(0, 6)) await engine.recordRating(userId, song.songId, 5);
  const state = await engine.proxyFeedback(userId);
  assert.equal(state.due, false);
  assert.deepEqual(state.lows, []);
});

test("adventure changes how a batch is split between favorites, proxies and wildcards", async () => {
  const { engine } = setup(catalog);
  const counts = async (adventure?: "familiar" | "adventurous") => {
    const { userId } = await engine.createProfile({
      favoriteArtists: ["Fav", "Other", "Third"],
      country: "IR",
      ...(adventure !== undefined ? { adventure } : {}),
    });
    const { songs } = await engine.recommend(userId, { count: 8, mood: "calm" });
    return ["favorite", "proxy", "wildcard"].map((group) => songs.filter((s) => s.group === group).length);
  };
  assert.deepEqual(await counts("familiar"), [6, 2, 0]);
  assert.deepEqual(await counts(), [4, 3, 1]);
  assert.deepEqual(await counts("adventurous"), [2, 3, 3]);
});

test("strict language hides songs known to be in other languages", async () => {
  const provider: Provider = {
    id: "langs",
    tracksByTag: async () => [
      t("Plain Act", "Plain"),
      t("گوگوش", "پیچک"),
      { ...t("Turk", "Sarki"), language: "tr" },
      { ...t("Brit", "Song"), language: "en" },
    ],
  };
  const { engine } = setup(provider);
  const titles = async (languages: string[], strictLanguage: boolean) => {
    const { userId } = await engine.createProfile({ languages, strictLanguage });
    return (await engine.recommend(userId, { count: 10, mood: "pop" })).songs.map((s) => s.track.title).sort();
  };
  assert.deepEqual(await titles(["fa"], true), ["Plain", "پیچک"]);
  assert.deepEqual(await titles(["en"], true), ["Plain", "Song"]);
  assert.deepEqual(await titles(["fa"], false), ["Plain", "Sarki", "Song", "پیچک"]);
});

test("strict language goes by the writing system when a song states no language", async () => {
  const provider: Provider = {
    id: "scripts",
    tracksByTag: async () => [t("Plain Act", "Plain"), t("فیروز", "نسم"), t("아이유", "밤편지"), t("米津玄師", "パプリカ"), t("Кино", "Звезда")],
  };
  const { engine } = setup(provider);
  const titles = async (languages: string[]) => {
    const { userId } = await engine.createProfile({ languages, strictLanguage: true });
    return (await engine.recommend(userId, { count: 10, mood: "pop" })).songs.map((s) => s.track.title).sort();
  };
  assert.deepEqual(await titles(["ar"]), ["Plain", "نسم"]);
  assert.deepEqual(await titles(["ko"]), ["Plain", "밤편지"]);
  assert.deepEqual(await titles(["ja"]), ["Plain", "パプリカ"]);
  assert.deepEqual(await titles(["en"]), ["Plain"]);
});

test("a mood-only batch leaves the usual mix out, and breadth names an untried style", async () => {
  const provider: Provider = {
    id: "challenge",
    artistTopTracks: async (artist) => [t(artist, "usual")],
    tracksByTag: async (tag) => [t(`${tag} act`, `${tag} song`, [tag])],
  };
  const { engine, store } = setup(provider);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav"] });
  const { songs } = await engine.recommend(userId, { count: 8, mood: "jazz", moodOnly: true });
  assert.deepEqual(songs.map((s) => s.track.title), ["jazz song"]);
  for (let i = 0; i < 5; i++) {
    await store.saveRating(userId, { songId: `l${i}`, track: t(`a${i}`, "x", ["jazz fusion"]), value: 5, ratedAt: 0 });
  }
  const breadth = await engine.tasteBreadth(userId);
  assert.ok(breadth?.challenge && breadth.challenge !== "jazz");
});

test("a known song is not suggested again, and more like a song stays close to it", async () => {
  const provider: Provider = {
    id: "like",
    artistTopTracks: async (artist) => [t(artist, `${artist} one`)],
    similarTracks: async (seed) => [t("Near", `near ${seed.title}`)],
    similarArtists: async (artist) => [{ name: `${artist} friend`, tags: [], externalIds: {} }],
  };
  const { engine } = setup(provider);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav"] });
  const titles = async (options = {}) =>
    (await engine.recommend(userId, { count: 8, seenDays: 0, ...options })).songs.map((s) => s.track.title).sort();
  assert.deepEqual(await titles({ like: { artist: "Other", title: "seed" } }), ["Other friend one", "near seed"]);
  const [song] = (await engine.recommend(userId, { count: 8, seenDays: 0 })).songs;
  await engine.setKnown(userId, song!.songId, true);
  assert.ok(!(await titles()).includes(song!.track.title));
  await engine.setKnown(userId, song!.songId, false);
  assert.ok((await titles()).includes(song!.track.title));
});

test("exploring a country deals only its chart, even outside strict languages", async () => {
  const provider: Provider = {
    id: "tour",
    artistTopTracks: async (artist) => [t(artist, "usual")],
    chartsByCountry: async (country) => [{ ...t(`${country} act`, `${country} song`), language: "tr" }],
  };
  const { engine } = setup(provider);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav"], languages: ["fa"], strictLanguage: true });
  const { songs } = await engine.recommend(userId, { count: 8, chart: "tr" });
  assert.deepEqual(songs.map((s) => s.track.title), ["TR song"]);
});

test("emerging radar deals only songs with a known low popularity", async () => {
  const provider: Provider = {
    id: "radar",
    artistTopTracks: async () => [
      { ...t("Big", "Hit"), popularity: 0.9 },
      { ...t("Small", "Quiet"), popularity: 0.05 },
      { ...t("Unknown", "Unread") },
    ],
  };
  const { engine } = setup(provider);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav"] });
  const { songs } = await engine.recommend(userId, { count: 8, emerging: true });
  assert.deepEqual(songs.map((s) => s.track.title), ["Quiet"]);
});

test("album mode deals one card per album, with its other songs as mates", async () => {
  const provider: Provider = {
    id: "albums",
    artistTopTracks: async () => [
      { ...t("Band", "One"), album: "Record" },
      { ...t("Band", "Two"), album: "Record" },
      { ...t("Band", "Three"), album: "Record" },
      { ...t("Band", "Four"), album: "Record" },
      { ...t("Band", "Lone Single"), album: "Lone Single" },
      t("Band", "No Album"),
    ],
  };
  const { engine } = setup(provider);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Band"] });
  const { songs } = await engine.recommend(userId, { count: 8, albums: true });
  assert.equal(songs.length, 1);
  assert.equal(songs[0]!.track.album, "Record");
  assert.equal(songs[0]!.albumMates?.length, 2);
  assert.ok(songs[0]!.albumMates!.every((mate) => mate.track.album === "Record" && mate.songId !== songs[0]!.songId));
  // The mates were saved as shown, so they can be rated.
  await engine.recordRating(userId, songs[0]!.albumMates![0]!.songId, 5);
});

test("an artist deep-dive deals only that artist, best known first, skipping rated songs", async () => {
  const provider: Provider = {
    id: "dive",
    artistTopTracks: async () => [
      { ...t("Band", "Deep Cut"), popularity: 0.05 },
      { ...t("Band", "Hit"), popularity: 0.9 },
      { ...t("Band", "Unread") },
      { ...t("Band", "Middle"), popularity: 0.4 },
      { ...t("Guest", "Feature"), popularity: 0.99 },
      { ...t("Band", "Rated"), popularity: 0.7 },
    ],
  };
  const { engine } = setup(provider);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Other"] });
  const first = await engine.recommend(userId, { count: 8, artist: "Band" });
  const rated = first.songs.find((s) => s.track.title === "Rated")!;
  await engine.recordRating(userId, rated.songId, 4);
  const { songs } = await engine.recommend(userId, { count: 8, artist: "band" });
  assert.deepEqual(songs.map((s) => s.track.title), ["Hit", "Middle", "Deep Cut", "Unread"]);
  assert.equal(songs[0]!.reasons[0]!.kind, "artist-catalog");
});

test("songs from the chosen decades rank higher", async () => {
  const provider: Provider = {
    id: "years",
    chartsByCountry: async () => [
      { ...t("New", "Recent"), year: 2015 },
      { ...t("Old", "Classic"), year: 1985 },
    ],
  };
  const { engine } = setup(provider);
  const order = async (decades: number[]) => {
    const { userId } = await engine.createProfile({ country: "ES", decades });
    return (await engine.recommend(userId, { count: 2 })).songs.map((s) => s.track.title);
  };
  assert.deepEqual(await order([2010]), ["Recent", "Classic"]);
  assert.deepEqual(await order([1980]), ["Classic", "Recent"]);
  await assert.rejects(() => engine.createProfile({ decades: [1985] }), RangeError);
});

test("hideExplicit hides songs known to be explicit, and only those", async () => {
  const provider: Provider = {
    id: "explicit",
    tracksByTag: async () => [
      { ...t("Clean", "Clean Song"), explicit: false },
      { ...t("Raw", "Raw Song"), explicit: true },
      t("Unknown", "Mystery Song"),
    ],
  };
  const { engine } = setup(provider);
  const titles = async (hideExplicit: boolean) => {
    const { userId } = await engine.createProfile({ hideExplicit });
    return (await engine.recommend(userId, { count: 10, mood: "pop" })).songs.map((s) => s.track.title).sort();
  };
  assert.deepEqual(await titles(true), ["Clean Song", "Mystery Song"]);
  assert.deepEqual(await titles(false), ["Clean Song", "Mystery Song", "Raw Song"]);
});

test("popularity steers between hits and hidden gems", async () => {
  const provider: Provider = {
    id: "fame",
    chartsByCountry: async () => [
      { ...t("Star", "Big Hit"), popularity: 0.95 },
      { ...t("Nobody", "Deep Cut"), popularity: 0.02 },
    ],
  };
  const { engine } = setup(provider);
  const order = async (popularity?: "hits" | "any" | "obscure") => {
    const { userId } = await engine.createProfile({ country: "ES", ...(popularity ? { popularity } : {}) });
    return (await engine.recommend(userId, { count: 2 })).songs.map((s) => s.track.title);
  };
  assert.deepEqual(await order("hits"), ["Big Hit", "Deep Cut"]);
  assert.deepEqual(await order("obscure"), ["Deep Cut", "Big Hit"]);
});

test("a song with no popularity reading ranks between hits and gems, whichever side is picked", async () => {
  const provider: Provider = {
    id: "fame-unknown",
    chartsByCountry: async () => [
      { ...t("Star", "Big Hit"), popularity: 0.95 },
      t("Mystery", "No Reading"),
      { ...t("Nobody", "Deep Cut"), popularity: 0.02 },
    ],
  };
  const { engine } = setup(provider);
  const order = async (popularity: "hits" | "obscure") => {
    const { userId } = await engine.createProfile({ country: "ES", popularity });
    return (await engine.recommend(userId, { count: 3 })).songs.map((s) => s.track.title);
  };
  assert.deepEqual(await order("hits"), ["Big Hit", "No Reading", "Deep Cut"]);
  assert.deepEqual(await order("obscure"), ["Deep Cut", "No Reading", "Big Hit"]);
});

test("inferred taste lists what the ratings say, and each correction takes effect", async () => {
  const { engine, store } = setup(catalog);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav"], genres: ["rock"] });
  const rate = async (id: string, artist: string, tags: string[], value: 1 | 2 | 3 | 4 | 5) => {
    await store.saveSongs(userId, [{ songId: id, track: t(artist, id, tags) }]);
    await engine.recordRating(userId, id, value);
  };
  await rate("a1", "Loved", ["dreamy", "rock"], 5);
  await rate("a2", "Loved", ["dreamy"], 4);
  await rate("b1", "Hated", ["noise"], 1);
  await rate("c1", "Fav", ["dreamy"], 5);

  const taste = await engine.inferredTaste(userId);
  assert.deepEqual(taste.artists.map((a) => a.name), ["Loved"], "favorites are not repeated");
  assert.equal(taste.artists[0]?.weight, 1.5);
  assert.deepEqual(taste.pushedDown.map((a) => a.name), ["Hated"]);
  assert.deepEqual(taste.tags.map((x) => x.name), ["dreamy"], "picked genres are not repeated");

  await engine.pinArtist(userId, "Loved");
  await engine.avoidArtist(userId, "Hated");
  const after = await engine.inferredTaste(userId);
  assert.deepEqual([after.artists, after.pushedDown], [[], []]);
  const profile = (await store.getProfile(userId))!;
  assert.deepEqual(profile.favoriteArtists, ["Fav", "Loved"]);
  assert.deepEqual(profile.avoidArtists, ["Hated"]);

  await rate("d1", "Meh", ["dull"], 2);
  assert.deepEqual((await engine.inferredTaste(userId)).pushedDown.map((a) => a.name), ["Meh"]);
  await engine.resetArtist(userId, "meh");
  assert.deepEqual((await engine.inferredTaste(userId)).pushedDown, []);
  assert.ok(!(await engine.inferredTaste(userId)).tags.some((x) => x.name === "dull"));

  await engine.pinTag(userId, "dreamy");
  assert.deepEqual((await store.getProfile(userId))!.genres, ["rock", "dreamy"]);
  await engine.muteTag(userId, "Dreamy");
  const muted = (await store.getProfile(userId))!;
  assert.deepEqual([muted.genres, muted.mutedTags], [["rock"], ["dreamy"]]);
  await engine.unmuteTag(userId, "dreamy");
  assert.equal((await store.getProfile(userId))!.mutedTags, undefined);
});

test("a muted style hides every song with that tag", async () => {
  const provider: Provider = {
    id: "tagged",
    tracksByTag: async () => [t("A", "Loud", ["noise"]), t("B", "Soft", ["calm"])],
  };
  const { engine } = setup(provider);
  const { userId } = await engine.createProfile({ mutedTags: ["Noise"] });
  const titles = (await engine.recommend(userId, { count: 5, mood: "pop" })).songs.map((s) => s.track.title);
  assert.deepEqual(titles, ["Soft"]);
});

test("picked genres and every chosen region are fetched", async () => {
  const asked: string[] = [];
  const registry = new ProviderRegistry();
  registry.register({
    id: "spy",
    tracksByTag: async (tag) => (asked.push(`tag:${tag}`), []),
    chartsByCountry: async (country) => (asked.push(`chart:${country}`), []),
  });
  const engine = new RecommendationEngine({ registry, store: new InMemoryUserStore() });
  const { userId } = await engine.createProfile({ country: "de", regions: ["IR", "DE"], genres: ["Jazz", "rock"] });
  await engine.recommend(userId, { count: 8 });
  assert.deepEqual(asked.sort(), ["chart:DE", "chart:IR", "tag:jazz", "tag:rock"]);
});

test("songs from a picked genre count as proxies, so they get a real share of the batch", async () => {
  const provider: Provider = {
    id: "genre",
    tracksByTag: async (tag) => [1, 2, 3, 4].map((n) => t(`${tag} act ${n}`, `${tag} song ${n}`, [tag])),
  } as Provider;
  const { engine } = setup(provider);
  const { userId } = await engine.createProfile({ genres: ["jazz"] });
  const { songs } = await engine.recommend(userId, { count: 8 });
  assert.ok(songs.length > 0);
  assert.ok(songs.every((s) => s.group === "proxy"), "picked-genre songs are proxies, not wildcards");

  const other = await engine.createProfile({});
  const plain = await engine.recommend(other.userId, { count: 8, mood: "calm" });
  assert.ok(plain.songs.every((s) => s.group === "wildcard"), "a mood alone is still a wildcard");
});

test("learned artist spellings are remembered, so the next batch doesn't look them up again", async () => {
  let lookups = 0;
  const provider: Provider = {
    id: "alias-memory",
    artistInfo: async (name) => (lookups++, { name, aliases: ["گوگوش"], tags: [], externalIds: {} }),
    artistTopTracks: async (artist) => [t(artist, `${artist} song`)],
  };
  const registry = new ProviderRegistry();
  registry.register(provider);
  const store = new InMemoryUserStore();
  const engine = new RecommendationEngine({ registry, store });
  const { userId } = await engine.createProfile({ favoriteArtists: ["Googoosh"], genres: ["pop"] });
  await engine.recommend(userId, { count: 4 });
  const first = lookups;
  assert.ok(first > 0);
  assert.deepEqual(await store.getSession(userId, "artist-aliases"), [["Googoosh", "گوگوش"]]);
  await engine.recommend(userId, { count: 4 });
  assert.equal(lookups, first, "no alias lookup for an artist already learned");
  await engine.deleteUser(userId);
});

test("a typed alias is right as typed, and calibration works from nothing", async () => {
  const provider: Provider = {
    id: "alias",
    searchArtists: async () => [{ name: "Googoosh", aliases: ["گوگوش"], tags: [], externalIds: {} }],
    tracksByTag: async (tag) => [t(`${tag} act`, `${tag} song`, [tag])],
  };
  const { engine } = setup(provider);
  assert.deepEqual(await engine.matchArtist("گوگوش"), { exact: "گوگوش", suggestions: [] });
  assert.deepEqual(await engine.matchArtist("googoosh"), { exact: "Googoosh", suggestions: [] });

  const { userId } = await engine.createProfile({});
  const { songs } = await engine.recommend(userId, { count: 5, calibration: true });
  assert.equal(songs.length, 5);
  assert.equal(new Set(songs.map((s) => s.track.artist)).size, 5);
});

test("a slow catalogue doesn't cost a name check the fast one's answer", async () => {
  const registry = new ProviderRegistry();
  registry.register({ id: "fast", searchArtists: async () => [{ name: "Ebi", tags: [], externalIds: {} }] });
  registry.register({ id: "slow", searchArtists: () => new Promise(() => {}) });
  const { items } = await registry.querySearchArtists("Ebl", 3, 20);
  assert.deepEqual(items.map((a) => a.name), ["Ebi"]);
});

test("a taste check falls back to Persian styles when the region has no chart", async () => {
  const asked: string[] = [];
  const registry = new ProviderRegistry();
  registry.register({
    id: "tags",
    chartsByCountry: async () => [],
    tracksByTag: async (tag) => {
      asked.push(tag);
      return [{ title: `${tag} song`, artist: `${tag} act`, tags: [tag], externalIds: {} }];
    },
  });
  const engine = new RecommendationEngine({ registry, store: new InMemoryUserStore(), random: () => 0 });
  const { userId } = await engine.createProfile({ country: "IR", languages: ["fa"] });
  const { songs } = await engine.recommend(userId, { count: 5, calibration: true });
  assert.ok(asked.includes("persian pop"));
  assert.equal(songs.length, 5);
});

test("previews are fetched fresh and never stored", async () => {
  let n = 0;
  const { engine, store } = setup({
    id: "prev",
    tracksByTag: async (tag) => [{ ...t(`${tag} act`, `${tag} song`, [tag]), previewUrl: "https://prev.example/old.mp3" }],
    previewUrl: async () => `https://prev.example/fresh${++n}.mp3`,
  });
  const { userId } = await engine.createProfile({ genres: ["pop"] });
  const { songs } = await engine.recommend(userId, { count: 1 });
  const [song] = songs;
  // The listener is shown the flag, the database never gets it.
  assert.equal(song!.track.previewUrl, "https://prev.example/old.mp3");
  assert.equal((await store.getSong(userId, song!.songId))!.track.previewUrl, undefined);
  await engine.recordRating(userId, song!.songId, 4);
  assert.equal((await store.listRatings(userId))[0]!.track.previewUrl, undefined);

  const first = await engine.previewFor(userId, song!.songId);
  assert.equal(first?.url, "https://prev.example/fresh1.mp3");
  assert.deepEqual([first?.title, first?.artist], [song!.track.title, song!.track.artist]);
  assert.equal((await engine.previewFor(userId, song!.songId))?.url, "https://prev.example/fresh2.mp3");
  await assert.rejects(engine.previewFor(userId, "nope"), UnknownSongError);
});

/** A provider that offers only what a rating or a menu tap might ask for, and counts every call. */
function counting(tagsForTrack: Provider["tagsForTrack"]) {
  const calls: string[] = [];
  const count = <A extends unknown[], R>(name: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      calls.push(name);
      return fn(...args);
    };
  const provider: Provider = {
    id: "counting",
    artistTopTracks: count("artistTopTracks", async (artist: string) => [1, 2, 3, 4, 5, 6].map((n) => t(artist, `${artist} ${n}`))),
    artistInfo: count("artistInfo", async (name: string) => ({ name, aliases: [], tags: [], externalIds: {} })),
    ...(tagsForTrack === undefined ? {} : { tagsForTrack: count("tagsForTrack", tagsForTrack) }),
  };
  return { provider, calls };
}

test("a rating on a song without tags asks for them only a few at a time", async () => {
  const { provider, calls } = counting(() => new Promise(() => {})); // a source that never answers
  const registry = new ProviderRegistry();
  registry.register(provider);
  const store = new InMemoryUserStore();
  const engine = new RecommendationEngine({ registry, store, random: () => 0, now: () => 5, tagTimeoutMs: 10 });
  const { userId } = await engine.createProfile({ favoriteArtists: ["A", "B", "C", "D"] });
  const { songs } = await engine.recommend(userId, { count: 6 });
  assert.equal(songs.length, 6);
  calls.length = 0;

  await Promise.all(songs.map((song) => engine.recordRating(userId, song.songId, 4)));
  // Every rating is saved, but only four went to the source: the others were taken untagged.
  assert.equal(calls.length, 4);
  assert.equal((await store.listRatings(userId)).length, 6);

  // Lookups that timed out still hold their places, so the source isn't piled on afterwards either.
  await engine.recordRating(userId, songs[0]!.songId, 5);
  assert.equal(calls.length, 4);
});

test("a song the sources have no tags for is not asked about again", async () => {
  const { provider, calls } = counting(async () => []);
  const registry = new ProviderRegistry();
  registry.register(provider);
  const engine = new RecommendationEngine({ registry, store: new InMemoryUserStore(), random: () => 0, now: () => 5 });
  const { userId } = await engine.createProfile({ favoriteArtists: ["A", "B", "C", "D"] });
  const [song, other] = (await engine.recommend(userId, { count: 2 })).songs;
  calls.length = 0;

  await engine.recordRating(userId, song!.songId, 2);
  await engine.recordRating(userId, song!.songId, 4);
  await engine.recordRating(userId, song!.songId, 5);
  assert.equal(calls.length, 1);
  // Another song is still looked up.
  await engine.recordRating(userId, other!.songId, 4);
  assert.equal(calls.length, 2);
});

test("a rating still gets tags from a source that answers", async () => {
  const { provider, calls } = counting(async () => ["dreamy", "indie"]);
  const registry = new ProviderRegistry();
  registry.register(provider);
  const store = new InMemoryUserStore();
  const engine = new RecommendationEngine({ registry, store, random: () => 0, now: () => 5 });
  const { userId } = await engine.createProfile({ favoriteArtists: ["A", "B", "C", "D"] });
  const [song] = (await engine.recommend(userId, { count: 1 })).songs;
  calls.length = 0;
  await engine.recordRating(userId, song!.songId, 5);
  assert.equal(calls.length, 1);
  assert.deepEqual([...((await store.listRatings(userId))[0]?.track.tags ?? [])].sort(), ["dreamy", "indie"]);
});

test("the what-I-learned editor and liked songs never ask the sources anything", async () => {
  const { provider, calls } = counting(async () => ["dreamy"]);
  const registry = new ProviderRegistry();
  registry.register(provider);
  const engine = new RecommendationEngine({ registry, store: new InMemoryUserStore(), random: () => 0, now: () => 5 });
  const { userId } = await engine.createProfile({ favoriteArtists: ["A", "B", "C", "D"] });
  const { songs } = await engine.recommend(userId, { count: 6 });
  for (const song of songs) await engine.recordRating(userId, song.songId, song.track.artist === "D" ? 1 : 5);
  calls.length = 0;

  const taste = await engine.inferredTaste(userId, 50);
  await engine.inferredTaste(userId);
  await engine.likedSongs(userId);
  await engine.pinArtist(userId, "A");
  await engine.avoidArtist(userId, "Someone");
  await engine.unavoidArtist(userId, "Someone");
  await engine.resetArtist(userId, "C");
  await engine.pinTag(userId, "dreamy");
  await engine.muteTag(userId, "indie");
  await engine.unmuteTag(userId, "indie");
  await engine.unlikeSong(userId, songs[0]!.songId);
  await engine.updateProfile(userId, { adventure: "adventurous" });
  assert.ok(taste.tags.length > 0, "the menu has something to show");
  assert.deepEqual(calls, []);
});

const DAY = 24 * 60 * 60 * 1000;

async function likedWith(engine: RecommendationEngine, store: InMemoryUserStore, rows: [Track, number, number][]) {
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav"] });
  for (const [i, [track, value, ratedAt]] of rows.entries()) await store.saveRating(userId, { songId: `s${i}`, track, value: value as 1, ratedAt });
  return userId;
}

test("rediscover brings back liked songs, one per artist, older ones first, without asking any source", async () => {
  const registry = new ProviderRegistry();
  const store = new InMemoryUserStore();
  const engine = new RecommendationEngine({ registry, store, random: () => 0, now: () => 30 * DAY });
  const userId = await likedWith(engine, store, [
    [t("Old A", "one"), 5, 0],
    [t("Old A", "two"), 4, 0],
    [t("Old B", "three"), 4, DAY],
    [t("Meh", "four"), 3, 0],
    [t("Hated", "five"), 1, 0],
    [t("Fresh", "six"), 5, 29 * DAY],
  ]);
  const songs = await engine.rediscover(userId, 3);
  assert.equal(songs.length, 3);
  assert.deepEqual(new Set(songs.map((s) => s.track.artist)), new Set(["Old A", "Old B", "Fresh"]));
  assert.ok(songs.every((s) => s.group === "favorite" && s.reasons.length === 0));
  assert.equal(songs.at(-1)!.track.artist, "Fresh", "songs rated within the week only fill in");
  // They can be rated again.
  assert.ok(await store.getSong(userId, songs[0]!.songId));
  await engine.recordRating(userId, songs[0]!.songId, 2);
  const again = await engine.rediscover(userId, 10);
  assert.ok(!again.some((s) => s.songId === songs[0]!.songId), "a song rated down is not brought back");
});

test("a rediscovered song with a Deezer id offers a preview, without storing a link", async () => {
  const store = new InMemoryUserStore();
  const engine = new RecommendationEngine({ registry: new ProviderRegistry(), store });
  const { userId } = await engine.createProfile({});
  const track = { title: "t", artist: "a", tags: [], externalIds: { deezer: "1" } };
  await store.saveRating(userId, { songId: "s", track, value: 5, ratedAt: 0 });
  const [song] = await engine.rediscover(userId, 1);
  assert.ok(song!.track.previewUrl);
  assert.equal((await store.getSong(userId, "s"))!.track.previewUrl, undefined);
});

test("rediscover has nothing to bring back before anything is liked", async () => {
  const { engine, store } = setup(fake);
  const userId = await likedWith(engine, store, [[t("Meh", "four"), 3, 0]]);
  assert.deepEqual(await engine.rediscover(userId, 5), []);
  await assert.rejects(engine.rediscover("nobody", 5), UnknownUserError);
});

test("the bubble score is higher for a taste spread over many styles and artists", async () => {
  const { engine, store } = setup(fake);
  const narrow = await likedWith(
    engine,
    store,
    [1, 2, 3, 4, 5, 6].map((n): [Track, number, number] => [t("Same", `s${n}`, ["lofi"]), 5, 0]),
  );
  const wide = await likedWith(
    engine,
    store,
    ["rock", "jazz", "pop", "metal", "folk", "blues"].map((tag, n): [Track, number, number] => [t(`A${n}`, `s${n}`, [tag]), 4, 0]),
  );
  const few = await likedWith(engine, store, [[t("A", "x", ["rock"]), 5, 0]]);
  assert.equal(await engine.tasteBreadth(few), undefined, "too few liked songs to say");
  const low = (await engine.tasteBreadth(narrow))!;
  const high = (await engine.tasteBreadth(wide))!;
  assert.ok(low.score < 40 && high.score > 55, `${low.score} vs ${high.score}`);
  assert.equal(low.top.name, "lofi");
  assert.equal(low.top.share, 100);
  assert.equal(high.styles, 6);
  assert.equal(high.artists, 6);
});

test("collections sort liked songs into new artists, named but unrated, and hidden gems", async () => {
  const { engine, store } = setup(fake);
  const { userId } = await engine.createProfile({
    favoriteArtists: ["Fav"],
    favoriteTracks: [
      { artist: "Named", title: "Never rated" },
      { artist: "Named", title: "Rated later" },
    ],
  });
  const gem = { ...t("Rare", "gem"), popularity: 0.1 };
  const hit = { ...t("Big", "hit"), popularity: 0.9 };
  await store.saveRating(userId, { songId: "a", track: t("New", "found"), value: 5, ratedAt: 2, group: "proxy" });
  await store.saveRating(userId, { songId: "b", track: gem, value: 4, ratedAt: 3 });
  await store.saveRating(userId, { songId: "c", track: hit, value: 5, ratedAt: 4, group: "proxy" });
  await store.saveRating(userId, { songId: "d", track: gem, value: 2, ratedAt: 5, group: "proxy" });
  await store.saveRating(userId, { songId: songId({ artist: "Named", title: "Rated later" }), track: t("Named", "Rated later"), value: 3, ratedAt: 6 });

  const { newArtists, unrated, gems } = await engine.collections(userId);
  assert.deepEqual(newArtists.map((s) => s.songId), ["c", "a"], "newest first, only 4-5 stars");
  assert.deepEqual(unrated.map((s) => s.track.title), ["Never rated"]);
  assert.deepEqual(gems.map((s) => s.songId), ["b"], "a low rating or a hit is not a gem");
  await assert.rejects(engine.collections("nobody"), UnknownUserError);
});

test("a guilty pleasure stays liked but does not train taste, and can be taken back", async () => {
  const { engine, store } = setup(catalog);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav"] });
  const first = await engine.recommend(userId, { count: 20 });
  const solo = first.songs.find((s) => s.track.artist === "Solo");
  assert.ok(solo);
  await engine.recordRating(userId, solo.songId, 5);
  const taste = async () => buildTaste((await store.getProfile(userId))!, await store.listRatings(userId));

  assert.ok(((await taste()).artists.get("solo") ?? 0) > 0);
  assert.equal(await engine.setGuilty(userId, solo.songId, true), true);
  assert.equal((await store.listRatings(userId))[0]?.guilty, true);
  assert.equal((await taste()).artists.get("solo"), undefined);
  assert.ok((await engine.likedSongs(userId)).some((s) => s.songId === solo.songId));

  await engine.setGuilty(userId, solo.songId, false);
  assert.equal((await store.listRatings(userId))[0]?.guilty, undefined);
  assert.ok(((await taste()).artists.get("solo") ?? 0) > 0);
  assert.equal(await engine.setGuilty(userId, "nope", true), undefined);
});

test("star guesses come from earlier ratings, wait for enough of them, and are scored in a running tally", async () => {
  const { engine, store } = setup();
  const { userId } = await engine.createProfile({ favoriteArtists: [] });
  const song = (artist: string, n: number) => ({ songId: `${artist}-${n}`, track: t(artist, `${artist} ${n}`) });
  const rate = async (artist: string, n: number, value: 1 | 2 | 3 | 4 | 5) => {
    const s = song(artist, n);
    await store.saveSongs(userId, [s]);
    await store.saveRating(userId, { ...s, value, ratedAt: n });
  };
  const fresh = [song("Loved", 99), song("Hated", 99), song("Stranger", 99)];
  await store.saveSongs(userId, fresh);
  const ids = fresh.map((s) => s.songId);

  // Too few ratings: no guess at all.
  for (let n = 1; n <= 3; n++) await rate("Loved", n, 5);
  assert.equal((await engine.guessRatings(userId, ids)).size, 0);

  for (let n = 1; n <= 3; n++) await rate("Hated", n, 1);
  for (let n = 4; n <= 5; n++) await rate("Loved", n, 5);
  const guesses = await engine.guessRatings(userId, ids);
  assert.equal(guesses.get("Loved-99"), 5);
  assert.equal(guesses.get("Hated-99"), 1);
  // Nothing to go on for an unknown artist without styles.
  assert.equal(guesses.has("Stranger-99"), false);

  assert.deepEqual(await engine.scoreGuess(userId, 5, 5), { total: 1, exact: 1, close: 1 });
  assert.deepEqual(await engine.scoreGuess(userId, 5, 4), { total: 2, exact: 1, close: 2 });
  assert.deepEqual(await engine.scoreGuess(userId, 5, 2), { total: 3, exact: 1, close: 2 });
});

const versions: Provider = {
  id: "versions",
  artistTopTracks: async (artist) => [
    t(artist, "Sorrow (Live at Wembley)"),
    t(artist, "Sorrow - 2011 Remastered Version"),
    t(artist, "Sorrow"),
    t(artist, "Sorrow (Remix 2019)"),
    t(artist, "Other Song"),
    t(artist, "Third Song"),
  ],
};

test("remixes, live takes and remasters of one song are suggested once, as the plain title", async () => {
  const { engine } = setup(versions);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Pink"] });
  const { songs } = await engine.recommend(userId, { count: 8 });
  const sorrows = songs.filter((s) => s.track.title.startsWith("Sorrow"));
  assert.deepEqual(sorrows.map((s) => s.track.title), ["Sorrow"]);
});

test("with no plain title, one version is kept; and a version of a rated song is not suggested", async () => {
  const noPlain: Provider = {
    id: "noplain",
    artistTopTracks: async (artist) => [t(artist, "Sorrow (Live)"), t(artist, "Sorrow (Remix 2019)"), t(artist, "Other Song")],
  };
  const { engine } = setup(noPlain);
  const { userId } = await engine.createProfile({ favoriteArtists: ["Pink"] });
  const first = await engine.recommend(userId, { count: 8 });
  const kept = first.songs.filter((s) => s.track.title.startsWith("Sorrow"));
  assert.equal(kept.length, 1);

  // Rating that version means the other one is the same song again.
  await engine.recordRating(userId, kept[0]!.songId, 4);
  const second = await engine.recommend(userId, { count: 8 });
  assert.ok(!second.songs.some((s) => s.track.title.startsWith("Sorrow")));
  assert.ok(second.songs.some((s) => s.track.title === "Other Song"));

  // So does naming the plain title as a favorite.
  const named = await engine.createProfile({ favoriteArtists: ["Pink"], favoriteTracks: [{ artist: "Pink", title: "Sorrow" }] });
  const third = await engine.recommend(named.userId, { count: 8 });
  assert.ok(!third.songs.some((s) => s.track.title.startsWith("Sorrow")));
});

const catalogue: Provider = {
  id: "catalogue",
  artistTopTracks: async (artist) => [1, 2, 3, 4, 5, 6].map((n) => t(artist, `Song ${n}`)),
};

function clocked(seenDays?: number) {
  let clock = 1_000_000;
  const registry = new ProviderRegistry();
  registry.register(catalogue);
  const store = new InMemoryUserStore({ now: () => clock });
  const engine = new RecommendationEngine({ registry, store, random: () => 0, now: () => clock, ...(seenDays === undefined ? {} : { seenDays }) });
  return { engine, advance: (days: number) => void (clock += days * 86_400_000) };
}

test("songs shown but not rated stay out for seven days, then may return", async () => {
  const { engine, advance } = clocked();
  const { userId } = await engine.createProfile({ favoriteArtists: ["Pink", "Floyd"] });
  const titles = (songs: readonly { track: { title: string; artist: string } }[]) => songs.map((s) => `${s.track.artist}/${s.track.title}`);
  const first = titles((await engine.recommend(userId, { count: 4 })).songs);
  const second = titles((await engine.recommend(userId, { count: 4 })).songs);
  assert.equal(first.filter((x) => second.includes(x)).length, 0, "nothing shown twice in a row");

  advance(8);
  const later = titles((await engine.recommend(userId, { count: 12 })).songs);
  assert.ok(first.some((x) => later.includes(x)), "after a week the first batch is eligible again");
});

test("when little is left, shown songs fill the batch instead of leaving it short; seenDays 0 turns it off", async () => {
  const { engine } = clocked();
  const { userId } = await engine.createProfile({ favoriteArtists: ["Pink"] });
  // One artist gives 6 songs, at most 2 per batch... so ask for a batch the catalogue can't fill fresh.
  const a = await engine.recommend(userId, { count: 6 });
  const b = await engine.recommend(userId, { count: 6 });
  assert.ok(b.songs.length >= a.songs.length, "repeats top the batch up");
  const fresh = b.songs.filter((s) => !a.songs.some((x) => x.songId === s.songId));
  assert.ok(fresh.length <= b.songs.length);

  const off = clocked(0);
  const profile = await off.engine.createProfile({ favoriteArtists: ["Pink", "Floyd"] });
  const one = await off.engine.recommend(profile.userId, { count: 4 });
  const two = await off.engine.recommend(profile.userId, { count: 4 });
  assert.deepEqual(two.songs.map((s) => s.songId), one.songs.map((s) => s.songId));

  await assert.rejects(off.engine.recommend(profile.userId, { count: 4, seenDays: -1 }), RangeError);
});

test("an arc opens and closes on familiar songs and peaks on the newest", async () => {
  const { engine } = setup(fake);
  const { userId } = await engine.createProfile(input);
  const plain = await engine.recommend(userId, { count: 8, seenDays: 0 });
  const { songs } = await engine.recommend(userId, { count: 8, seenDays: 0, arc: true });
  assert.deepEqual(songs.map((s) => s.songId).sort(), plain.songs.map((s) => s.songId).sort(), "same songs, new order");
  assert.equal(songs[0]!.group, "favorite");
  assert.equal(songs.at(-1)!.group, "favorite");
  const middle = songs.slice(2, -2);
  assert.ok(middle.some((s) => s.group === "wildcard"), songs.map((s) => s.group).join());
});

test("an occasion deck deals only its own songs, without teaching its search words as a style", async () => {
  const { engine, store } = setup(fake);
  const { userId } = await engine.createProfile(input);
  const { songs } = await engine.recommend(userId, { count: 8, occasion: "yalda" });
  assert.equal(songs.length, 3);
  assert.ok(songs.every((s) => s.reasons[0]!.kind === "occasion" && s.track.tags.length === 0));
  assert.equal((await store.getSong(userId, songs[0]!.songId))?.group, undefined);
});

test("the month summary counts the last 30 days and leaves guilty pleasures out", async () => {
  const day = 86_400_000;
  const store = new InMemoryUserStore();
  const engine = new RecommendationEngine({ registry: new ProviderRegistry(), store, now: () => 100 * day });
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav"] });
  assert.equal(await engine.monthly(userId), undefined);

  const rate = (id: string, artist: string, value: 1 | 4 | 5, ratedAt: number, guilty = false) =>
    store.saveRating(userId, { songId: id, track: t(artist, id, ["pop"]), value, ratedAt, guilty });
  await rate("old", "Before", 5, 10 * day);
  await rate("secret", "Hidden", 5, 90 * day, true);
  await rate("a", "Fav", 4, 90 * day);
  await rate("b", "New", 5, 91 * day);
  await rate("c", "New", 4, 92 * day);
  await rate("d", "Before", 4, 93 * day);
  await rate("e", "Meh", 1, 94 * day);

  const summary = (await engine.monthly(userId))!;
  assert.equal(summary.rated, 5);
  assert.equal(summary.liked, 4);
  assert.equal(summary.newArtists, 1);
  assert.deepEqual(summary.artists[0], { name: "New", songs: 2 });
  assert.deepEqual(summary.styles, ["pop"]);
  assert.equal(summary.songs[0]!.title, "b");
});

test("release alerts announce each release once, from the day they were turned on", async () => {
  const day = 86_400_000;
  let now = Date.parse("2026-12-14T12:00:00Z");
  const out = [
    { artist: "Fav", title: "Before", releasedOn: "2026-12-13", externalIds: {} },
    { artist: "Fav", title: "Today", releasedOn: "2026-12-14", externalIds: {} },
    { artist: "Fav", title: "Rude", releasedOn: "2026-12-14", explicit: true, externalIds: {} },
    { artist: "Fav", title: "Later", releasedOn: "2026-12-16", externalIds: {} },
  ];
  const registry = new ProviderRegistry();
  registry.register({ id: "rel", artistReleases: async () => out });
  const store = new InMemoryUserStore();
  const engine = new RecommendationEngine({ registry, store, now: () => now });
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav"], hideExplicit: true });
  const titles = async () => (await engine.checkReleaseAlerts(userId)).map((r) => r.title);

  assert.deepEqual(await titles(), []);
  assert.deepEqual(await engine.dueReleaseAlerts(5), []);
  await engine.setReleaseAlerts(userId, true);
  assert.equal(await engine.releaseAlertsOn(userId), true);
  assert.deepEqual(await engine.dueReleaseAlerts(5), [userId]);

  assert.deepEqual(await titles(), ["Today"]);
  assert.deepEqual(await engine.dueReleaseAlerts(5), []);
  // Not marked as announced yet, so it is offered again.
  assert.deepEqual(await titles(), ["Today"]);
  await engine.markAnnounced(userId, [out[1]!]);
  assert.deepEqual(await titles(), []);

  now += 2 * day + 1;
  assert.deepEqual(await engine.dueReleaseAlerts(5), [userId]);
  assert.deepEqual(await titles(), ["Later"]);

  await engine.setReleaseAlerts(userId, false);
  await engine.markAnnounced(userId, [out[3]!]);
  assert.equal(await engine.releaseAlertsOn(userId), false);
  assert.deepEqual(await titles(), []);
});

test("new releases come from favorite and liked artists, within the dates, never from avoided ones", async () => {
  const day = 86_400_000;
  const now = Date.parse("2026-12-14T12:00:00Z");
  const release = (artist: string, title: string, releasedOn: string) => ({ artist, title, releasedOn, kind: "single" as const, externalIds: {} });
  const asked: string[] = [];
  const source: Provider = {
    id: "rel",
    artistReleases: async (artist) => {
      asked.push(artist);
      if (artist === "Broken") throw new Error("down");
      return [
        release(artist, `${artist} soon`, "2026-12-20"),
        release(artist, `${artist} new`, "2026-12-12"),
        release(artist, `${artist} edge`, "2026-12-07"),
        release(artist, `${artist} old`, "2026-12-06"),
      ];
    },
  };
  const registry = new ProviderRegistry();
  registry.register(source);
  const store = new InMemoryUserStore();
  const engine = new RecommendationEngine({ registry, store, now: () => now });
  const { userId } = await engine.createProfile({ favoriteArtists: ["Fav", "Broken", "Blocked"], avoidArtists: ["blocked"] });
  await store.saveRating(userId, { songId: "x", track: t("Liked", "x"), value: 5, ratedAt: now - day });
  await store.saveRating(userId, { songId: "y", track: t("Blocked", "y"), value: 5, ratedAt: now - day });

  const { releases, failed } = await engine.newReleases(userId, now - 7 * day);
  assert.deepEqual(asked.sort(), ["Broken", "Fav", "Liked"]);
  assert.deepEqual(releases.map((r) => r.title), ["Fav new", "Liked new", "Fav edge", "Liked edge"]);
  assert.equal(failed, 1);
});
