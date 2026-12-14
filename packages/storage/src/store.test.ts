import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { UserProfile, UserStore } from "@harmora/core";
import { InMemoryUserStore, PostgresUserStore } from "./index.ts";

const profile = (userId: string): UserProfile => ({
  userId,
  languages: [],
  favoriteArtists: ["Band"],
  favoriteTracks: [],
  avoidArtists: [],
});
const track = { title: "T", artist: "A", tags: [], externalIds: {} };

async function postgres(): Promise<UserStore> {
  const db = new PGlite(); // real Postgres compiled to WASM, in memory
  const store = new PostgresUserStore({
    query: (text, values) => db.query(text, values),
  });
  await store.migrate();
  await store.migrate(); // running again must be harmless
  return store;
}

const stores: Record<string, () => Promise<UserStore>> = {
  memory: async () => new InMemoryUserStore(),
  postgres,
};

for (const [kind, create] of Object.entries(stores)) {

test(`${kind}: links platform accounts and refuses to steal one`, async () => {
  const store = await create();
  await store.createUser(profile("u1"));
  await store.createUser(profile("u2"));
  await store.linkAccount("u1", "telegram", "42");
  assert.equal(await store.findUserByAccount("telegram", "42"), "u1");
  await assert.rejects(() => store.linkAccount("u2", "telegram", "42"), /already linked/);
  await assert.rejects(() => store.linkAccount("nobody", "web", "1"), /Unknown user/);
});

test(`${kind}: finds the account a user has on a platform`, async () => {
  const store = await create();
  await store.createUser(profile("u1"));
  await store.createUser(profile("u2"));
  assert.equal(await store.findAccount("u1", "telegram"), undefined);
  await store.linkAccount("u1", "telegram", "42");
  await store.linkAccount("u1", "web", "w1");
  assert.equal(await store.findAccount("u1", "telegram"), "42");
  assert.equal(await store.findAccount("u1", "web"), "w1");
  assert.equal(await store.findAccount("u2", "telegram"), undefined);
  assert.equal(await store.findAccount("nobody", "telegram"), undefined);
  await store.deleteUser("u1");
  assert.equal(await store.findAccount("u1", "telegram"), undefined);
});

test(`${kind}: remembers why a song was picked, and copes with songs saved without it`, async () => {
  const store = await create();
  await store.createUser(profile("u1"));
  await store.saveSongs("u1", [
    { songId: "p", track, group: "proxy" },
    { songId: "old", track },
  ]);
  await store.saveRating("u1", { songId: "p", track, value: 4, ratedAt: 1, group: "proxy" });
  await store.saveRating("u1", { songId: "old", track, value: 3, ratedAt: 2 });
  assert.equal((await store.getSong("u1", "p"))?.group, "proxy");
  assert.equal((await store.getSong("u1", "old"))?.group, undefined);
  assert.deepEqual((await store.listRatings("u1")).map((r) => r.group), ["proxy", undefined]);
});

test(`${kind}: lists the songs shown since a time, rated or not`, async () => {
  const store = await create();
  await store.createUser(profile("u1"));
  const before = Date.now() - 1000;
  assert.deepEqual(await store.listSeenSongs("u1", before), []);
  await store.saveSongs("u1", [
    { songId: "a", track, group: "proxy" },
    { songId: "b", track },
  ]);
  await store.saveRating("u1", { songId: "a", track, value: 4, ratedAt: 1, group: "proxy" });
  const seen = await store.listSeenSongs("u1", before);
  assert.deepEqual(seen.map((s) => s.songId).sort(), ["a", "b"]);
  assert.equal(seen.find((s) => s.songId === "a")?.group, "proxy");
  assert.deepEqual(await store.listSeenSongs("u1", Date.now() + 60_000), []);
  assert.deepEqual(await store.listSeenSongs("nobody", before), []);
});

test(`${kind}: session state round-trips, replaces and deletes`, async () => {
  const store = await create();
  await store.createUser(profile("u1"));
  assert.equal(await store.getSession("u1", "battle"), undefined);
  await store.saveSession("u1", "battle", { played: 1, queue: ["a", "b"] });
  assert.deepEqual(await store.getSession("u1", "battle"), { played: 1, queue: ["a", "b"] });
  await store.saveSession("u1", "battle", { played: 2, queue: [] });
  assert.deepEqual(await store.getSession("u1", "battle"), { played: 2, queue: [] });
  await store.deleteSession("u1", "battle");
  assert.equal(await store.getSession("u1", "battle"), undefined);
  await assert.rejects(() => store.saveSession("nobody", "battle", {}), /Unknown user/);
});

test(`${kind}: keeps the newest unrated songs and every rated one`, async () => {
  const store = await create();
  await store.createUser(profile("u"));
  const song = (songId: string) => ({ songId, track });
  await store.saveSongs("u", [song("rated")]);
  await store.saveRating("u", { songId: "rated", track, value: 5, ratedAt: 1 });
  for (let i = 0; i < 21; i++) {
    await store.saveSongs("u", Array.from({ length: 100 }, (_, j) => song(`s${i * 100 + j}`)));
  }
  // 2100 unrated shown: the oldest hundred are gone, the rest and the rated song stay.
  assert.equal(await store.getSong("u", "s99"), undefined);
  assert.ok(await store.getSong("u", "s100"));
  assert.ok(await store.getSong("u", "s2099"));
  assert.ok(await store.getSong("u", "rated"));
  // A song shown again counts as new, so the one that goes is another from its old batch.
  await store.saveSongs("u", [song("s100")]);
  await store.saveSongs("u", [song("extra")]);
  assert.ok(await store.getSong("u", "s100"));
  assert.ok(await store.getSong("u", "extra"));
  let gone = 0;
  for (let n = 101; n < 200; n++) if ((await store.getSong("u", `s${n}`)) === undefined) gone++;
  assert.equal(gone, 1);
});

test(`${kind}: release alerts are opt-in, queue the longest unchecked first and go with the user`, async () => {
  const store = await create();
  for (const id of ["u1", "u2", "u3"]) await store.createUser(profile(id));
  assert.equal(await store.getReleaseAlerts("u1"), undefined);
  await store.updateReleaseAlerts("u1", { checkedAt: 5 });
  assert.equal(await store.getReleaseAlerts("u1"), undefined);
  await assert.rejects(() => store.startReleaseAlerts("nobody", 1), /Unknown user/);

  await store.startReleaseAlerts("u1", 1_800_000_000_000);
  await store.startReleaseAlerts("u2", 2);
  await store.updateReleaseAlerts("u1", { checkedAt: 1_800_000_000_100, announced: ["a|b"] });
  await store.startReleaseAlerts("u1", 9);
  await store.updateReleaseAlerts("u1", { checkedAt: 1_800_000_000_200 });
  assert.deepEqual(await store.getReleaseAlerts("u1"), {
    since: 1_800_000_000_000,
    checkedAt: 1_800_000_000_200,
    announced: ["a|b"],
  });
  assert.deepEqual(await store.listDueReleaseAlerts(1_900_000_000_000, 10), ["u2", "u1"]);
  assert.deepEqual(await store.listDueReleaseAlerts(1_900_000_000_000, 1), ["u2"]);
  assert.deepEqual(await store.listDueReleaseAlerts(1_000, 10), ["u2"]);

  await store.stopReleaseAlerts("u2");
  assert.equal(await store.getReleaseAlerts("u2"), undefined);
  await store.deleteUser("u1");
  assert.equal(await store.getReleaseAlerts("u1"), undefined);
  assert.deepEqual(await store.listDueReleaseAlerts(1_900_000_000_000, 10), []);
});

test(`${kind}: deleteUser removes everything about that user only`, async () => {
  const store = await create();
  for (const id of ["u1", "u2"]) {
    await store.createUser(profile(id));
    await store.saveSongs(id, [{ songId: "s", track }]);
    await store.saveRating(id, { songId: "s", track, value: 5, ratedAt: 1 });
    await store.linkAccount(id, "telegram", id);
  }
  await store.deleteUser("u1");

  assert.equal(await store.getProfile("u1"), undefined);
  assert.equal(await store.getSong("u1", "s"), undefined);
  assert.deepEqual(await store.listRatings("u1"), []);
  assert.equal(await store.findUserByAccount("telegram", "u1"), undefined);
  assert.equal(await store.findUserByAccount("telegram", "u2"), "u2");
  assert.equal((await store.listRatings("u2")).length, 1);
});

test(`${kind}: stored data cannot be changed from outside`, async () => {
  const store = await create();
  await store.createUser(profile("u1"));
  const first = await store.getProfile("u1");
  (first?.favoriteArtists as string[]).push("Intruder");
  assert.deepEqual((await store.getProfile("u1"))?.favoriteArtists, ["Band"]);
});

test(`${kind}: saves, replaces and reads back songs and ratings`, async () => {
  const store = await create();
  await store.createUser(profile("u1"));
  await assert.rejects(() => store.createUser(profile("u1")), /already exists/);
  const persian = { title: "من آمده‌ام", artist: "گوگوش", tags: ["pop"], externalIds: { musicbrainz: "m" } };

  await store.saveSongs("u1", []);
  await store.saveSongs("u1", [{ songId: "s", track }, { songId: "s", track: persian }]);
  assert.deepEqual(await store.getSong("u1", "s"), { songId: "s", track: persian });
  assert.equal(await store.getSong("u1", "other"), undefined);

  await store.saveRating("u1", { songId: "s", track, value: 2, ratedAt: 1 });
  await store.saveRating("u1", { songId: "s", track: persian, value: 5, ratedAt: 1_800_000_000_000 });
  assert.deepEqual(await store.listRatings("u1"), [
    { songId: "s", track: persian, value: 5, ratedAt: 1_800_000_000_000 },
  ]);

  await store.saveRating("u1", { songId: "s", track, value: 1, ratedAt: 2, onlySong: true });
  assert.equal((await store.listRatings("u1"))[0]?.onlySong, true);

  await store.saveRating("u1", { songId: "s", track, value: 5, ratedAt: 3, guilty: true });
  const [guilty] = await store.listRatings("u1");
  assert.equal(guilty?.guilty, true);
  assert.equal(guilty?.onlySong, undefined);
  await store.saveRating("u1", { songId: "s", track, value: 5, ratedAt: 4 });
  assert.equal((await store.listRatings("u1"))[0]?.guilty, undefined);

  await assert.rejects(() => store.saveSongs("nobody", [{ songId: "s", track }]), /Unknown user/);
  await assert.rejects(() => store.saveRating("nobody", { songId: "s", track, value: 1, ratedAt: 1 }), /Unknown user/);
});

test(`${kind}: updates an existing profile only`, async () => {
  const store = await create();
  await store.createUser(profile("u1"));
  await store.updateProfile({ ...profile("u1"), favoriteArtists: ["New"] });
  assert.deepEqual((await store.getProfile("u1"))?.favoriteArtists, ["New"]);
  await assert.rejects(() => store.updateProfile(profile("nobody")), /Unknown user/);
});
}
