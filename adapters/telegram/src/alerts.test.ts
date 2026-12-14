import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderRegistry, RecommendationEngine } from "@harmora/core";
import type { Release } from "@harmora/core";
import { InMemoryUserStore } from "@harmora/storage";
import { alertMessage, createReleaseAlerts } from "./alerts.ts";
import { createBot } from "./bot.ts";

const release = (title: string, extra: Partial<Release> = {}): Release => ({
  artist: "Fav",
  title,
  releasedOn: new Date().toISOString().slice(0, 10),
  kind: "single",
  externalIds: { deezer: "42" },
  ...extra,
});

async function setup(releases: Release[], fail: (method: string) => string | undefined = () => undefined) {
  const sent: { method: string; params: Record<string, any> }[] = [];
  const api = async (method: string, params: Record<string, unknown> = {}) => {
    const error = fail(method);
    if (error !== undefined) throw new Error(error);
    sent.push({ method, params });
    return { message_id: 1 };
  };
  const registry = new ProviderRegistry();
  registry.register({ id: "rel", artistReleases: async () => releases });
  const store = new InMemoryUserStore();
  // A day ahead on every look, so the listener is always due.
  let now = Date.now();
  const engine = new RecommendationEngine({ registry, store, now: () => now });
  const { userId } = await engine.createProfile({});
  await engine.pinArtist(userId, "Fav");
  await store.linkAccount(userId, "telegram", "7");
  await engine.setReleaseAlerts(userId, true);
  const alerts = createReleaseAlerts({ api, engine, store, pause: async () => {} });
  const tick = async () => {
    await alerts.tick();
    now += 25 * 60 * 60 * 1000;
  };
  return { sent, store, engine, userId, api, tick };
}

test("an alert links to Deezer, escapes names and follows the language", () => {
  const { caption, buttons } = alertMessage(release("A <b> & B"), "fa");
  assert.match(caption, /A &lt;b&gt; &amp; B \(تک‌آهنگ\)/);
  assert.equal(buttons[0]![0]!.url, "https://www.deezer.com/album/42");
  assert.deepEqual(alertMessage(release("x", { externalIds: {} }), "en").buttons, []);
});

test("sends each release once, with its cover when there is one", async () => {
  const { sent, tick } = await setup([release("One", { artworkUrl: "https://example.com/c.jpg" }), release("Two")]);
  await tick();
  assert.deepEqual(sent.map((s) => s.method).sort(), ["sendMessage", "sendPhoto"]);
  await tick();
  assert.equal(sent.length, 2);
});

test("a refused cover falls back to text; a timeout waits for the next check", async () => {
  let error: string | undefined = "timed out";
  const { sent, tick } = await setup([release("One", { artworkUrl: "https://example.com/c.jpg" })], (method) =>
    method === "sendPhoto" ? error : undefined,
  );
  await tick();
  assert.equal(sent.length, 0);
  error = "Telegram sendPhoto failed: Bad Request: wrong file identifier";
  await tick();
  assert.deepEqual(sent.map((s) => s.method), ["sendMessage"]);
});

test("alerts stop for a listener who blocked the bot", async () => {
  const { engine, userId, tick } = await setup([release("One")], () => "Telegram sendMessage failed: Forbidden: bot was blocked by the user");
  await tick();
  assert.equal(await engine.releaseAlertsOn(userId), false);
});

test("the Settings button turns alerts on and off, keeping the language", async () => {
  const { sent, engine, store, userId, api } = await setup([]);
  await engine.setReleaseAlerts(userId, false);
  const dispatch = createBot({ api, engine, store, log: () => {} });
  const press = (update_id: number) =>
    dispatch({
      update_id,
      callback_query: { id: "cb", from: { id: 7, language_code: "fa" }, data: "m:ra", message: { message_id: 1, chat: { id: 7, type: "private" } } },
    });
  await press(1);
  assert.equal(await engine.releaseAlertsOn(userId), true);
  assert.equal(await store.getSession(userId, "release-alert-lang"), "fa");
  assert.ok(sent.some((s) => String(s.params.text).includes("✅") || JSON.stringify(s.params).includes("✅")));
  await press(2);
  assert.equal(await engine.releaseAlertsOn(userId), false);
  assert.equal(await store.getSession(userId, "release-alert-lang"), undefined);
});
