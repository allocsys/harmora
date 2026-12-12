import assert from "node:assert/strict";
import { test } from "node:test";
import type { UserProfile } from "@harmora/core";
import { InMemoryUserStore } from "./index.ts";

const profile = (userId: string): UserProfile => ({
  userId,
  languages: [],
  favoriteArtists: ["Band"],
  favoriteTracks: [],
  avoidArtists: [],
});
const track = { title: "T", artist: "A", tags: [], externalIds: {} };

test("links platform accounts and refuses to steal one", async () => {
  const store = new InMemoryUserStore();
  await store.createUser(profile("u1"));
  await store.createUser(profile("u2"));
  await store.linkAccount("u1", "telegram", "42");
  assert.equal(await store.findUserByAccount("telegram", "42"), "u1");
  await assert.rejects(() => store.linkAccount("u2", "telegram", "42"), /already linked/);
  await assert.rejects(() => store.linkAccount("nobody", "web", "1"), /Unknown user/);
});

test("deleteUser removes everything about that user only", async () => {
  const store = new InMemoryUserStore();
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

test("stored data cannot be changed from outside", async () => {
  const store = new InMemoryUserStore();
  await store.createUser(profile("u1"));
  const first = await store.getProfile("u1");
  (first?.favoriteArtists as string[]).push("Intruder");
  assert.deepEqual((await store.getProfile("u1"))?.favoriteArtists, ["Band"]);
});
