import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { ProviderRegistry, RecommendationEngine } from "@harmora/core";
import type { Provider } from "@harmora/core";
import { InMemoryUserStore } from "@harmora/storage";
import type { Update } from "./api.ts";
import { createTelegramApi } from "./api.ts";
import { asBattle, createBattle } from "./battle.ts";
import { createAllowance, createBot } from "./bot.ts";
import { playlistFilename, playlistM3u } from "./menu.ts";
import { seedFromLink } from "./seed.ts";
import { createHttpServer } from "./server.ts";

const provider: Provider = {
  id: "fake",
  artistTopTracks: async (artist) => [{ title: `${artist} hit`, artist, tags: ["pop"], externalIds: {} }],
  similarArtists: async () => [{ name: "Cousin", tags: [], externalIds: {} }],
};

function setup() {
  const sent: { method: string; params: Record<string, any> }[] = [];
  const registry = new ProviderRegistry();
  registry.register(provider);
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  let id = 0;
  const say = (text: string, lang = "en", type = "private") =>
    dispatch({
      update_id: ++id,
      message: { message_id: id, from: { id: 7, language_code: lang }, chat: { id: 7, type }, text },
    });
  const press = (data: string, photo = false, lang = "en") =>
    dispatch({
      update_id: ++id,
      callback_query: {
        id: "cb",
        from: { id: 7, language_code: lang },
        data,
        message: { message_id: 100, chat: { id: 7, type: "private" }, ...(photo ? { photo: [{}] } : {}) },
      },
    });
  const profile = async () => store.getProfile((await store.findUserByAccount("telegram", "7")) ?? "");
  const texts = () => sent.map((s) => String(s.params.text));
  return { sent, store, say, press, profile, texts };
}

test("onboards, saves favorites, suggests songs and records a rating", async () => {
  const { sent, say, press, profile, texts, store } = setup();
  await say("/start");
  await say("Googoosh, Ebi");
  await say("ebi، Dariush");
  assert.deepEqual((await profile())?.favoriteArtists, ["Googoosh", "ebi", "Dariush"]);

  sent.length = 0;
  await say("/suggest@HarmoraBot");
  // The "searching" note is replaced by one photo card for the whole batch.
  assert.deepEqual(
    sent.map((s) => s.method),
    ["sendMessage", "sendPhoto", "deleteMessage"],
    texts().join("\n"),
  );
  const first = sent[1]!;
  // The fake provider has no covers, so the placeholder is used.
  assert.match(first.params.photo, /cover\.png$/);
  const [link, rating, nav] = first.params.reply_markup.inline_keyboard;
  assert.match(link[0].url, /^https:\/\/www\.youtube\.com\/results\?search_query=/);
  assert.match(link[1].url, /^https:\/\/www\.google\.com\/search\?q=.+%20lyrics$/);
  assert.equal(rating.length, 5);
  assert.ok(Buffer.byteLength(rating[4].callback_data) <= 64);
  assert.equal(nav[0].callback_data, "p:1");

  sent.length = 0;
  await press(rating[4].callback_data);
  const userId = (await profile())!.userId;
  assert.equal((await store.listRatings(userId))[0]?.value, 5);
  assert.equal(sent.at(-1)!.method, "editMessageMedia");
  assert.match(sent.at(-1)!.params.media.caption, /\n2 \/ \d+$/);

  await press("p:0");
  assert.equal(sent.at(-1)!.params.reply_markup.inline_keyboard[1][4].text, "✅ 5");
  await press("r:unknown:3");
  assert.match(texts().at(-1)!, /no longer know/);
});

test("a card names the album, unless it is just the song's own title", async () => {
  for (const [album, shown] of [["Best Of", true], ["Googoosh hit", false]] as const) {
    const captions: string[] = [];
    const registry = new ProviderRegistry();
    registry.register({
      ...provider,
      artistTopTracks: async (artist) => [{ title: `${artist} hit`, artist, album, tags: [], externalIds: {} }],
      similarArtists: async () => [],
    });
    const store = new InMemoryUserStore();
    const dispatch = createBot({
      api: async (method, params = {}) => {
        if (method === "sendPhoto") captions.push(String(params.caption));
        return { message_id: 100 };
      },
      engine: new RecommendationEngine({ registry, store, random: () => 0 }),
      store,
      log: () => {},
    });
    const from = { id: 7 };
    const chat = { id: 7, type: "private" };
    await dispatch({ update_id: 1, message: { message_id: 1, from, chat, text: "Googoosh" } });
    await dispatch({ update_id: 2, message: { message_id: 2, from, chat, text: "/suggest" } });
    assert.equal(captions[0]!.includes("💿"), shown);
  }
});

test("a card can mark a song as known, and deal more like it on a new card", async () => {
  const { sent, say, press } = setup();
  await say("Googoosh");
  sent.length = 0;
  await say("/suggest");
  const card = sent.find((s) => s.method === "sendPhoto")!.params;
  const [known, more] = card.reply_markup.inline_keyboard.at(-1);
  sent.length = 0;
  await press(known.callback_data);
  assert.match(String(sent[0]!.params.text), /won't suggest it again/);
  assert.match(sent.at(-1)!.params.media.caption, /\n2 \/ \d+/);
  sent.length = 0;
  await press(more.callback_data);
  assert.ok(sent.some((s) => s.method === "sendPhoto"));
});

test("a brand-new listener can start with a blind set", async () => {
  const sent: { method: string; params: Record<string, any> }[] = [];
  const registry = new ProviderRegistry();
  registry.register({
    ...provider,
    tracksByTag: async (tag) => [
      { title: `${tag} song`, artist: `${tag} act`, tags: [tag], externalIds: {}, previewUrl: "https://example.com/p.mp3" },
    ],
  });
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  await dispatch({
    update_id: 1,
    message: { message_id: 1, from: { id: 7 }, chat: { id: 7, type: "private" }, text: "/blind" },
  });
  assert.match(sent.find((s) => s.method === "sendPhoto")!.params.caption, /Mystery song/);
});

test("the emerging radar deals only quiet songs and keeps its More button", async () => {
  const sent: { method: string; params: Record<string, any> }[] = [];
  const registry = new ProviderRegistry();
  registry.register({
    ...provider,
    artistTopTracks: async () => [
      { title: "Loud", artist: "Big", tags: [], externalIds: {}, popularity: 0.9 },
      { title: "Hush", artist: "Small", tags: [], externalIds: {}, popularity: 0.04 },
    ],
  });
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  await dispatch({ update_id: 1, message: { message_id: 1, from, chat, text: "Googoosh" } });
  sent.length = 0;
  await dispatch({
    update_id: 2,
    callback_query: { id: "cb", from, data: "em", message: { message_id: 100, chat } },
  });
  const card = sent.find((s) => s.method === "sendPhoto")!.params;
  assert.match(card.caption, /Hush/);
  assert.ok(!JSON.stringify(sent).includes("Loud"));
});

test("album mode shows an album card and a rating rates all its songs", async () => {
  const sent: { method: string; params: Record<string, any> }[] = [];
  const registry = new ProviderRegistry();
  registry.register({
    ...provider,
    artistTopTracks: async () => ["Alpha", "Beta", "Gamma"].map((title) => ({ title, artist: "Band", album: "Record", tags: [], externalIds: {} })),
    similarArtists: async () => [],
  });
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  await dispatch({ update_id: 1, message: { message_id: 1, from, chat, text: "Band" } });
  sent.length = 0;
  await dispatch({ update_id: 2, callback_query: { id: "cb", from, data: "alb", message: { message_id: 100, chat } } });
  const card = sent.find((s) => s.method === "sendPhoto")!.params;
  assert.match(card.caption, /<b>Record<\/b>\nBand[\s\S]*• Alpha[\s\S]*• Beta[\s\S]*• Gamma/);
  const rate = card.reply_markup.inline_keyboard.flat().find((b: any) => /^r:.+:5$/.test(b.callback_data));
  await dispatch({ update_id: 3, callback_query: { id: "cb", from, data: rate.callback_data, message: { message_id: 100, chat, photo: [{}] } } });
  const userId = (await store.findUserByAccount("telegram", "7"))!;
  assert.equal((await store.listRatings(userId)).length, 3);
});

test("/artist deals one artist's songs to a brand-new listener, and a card can start it", async () => {
  const sent: { method: string; params: Record<string, any> }[] = [];
  const registry = new ProviderRegistry();
  registry.register({
    ...provider,
    artistTopTracks: async (artist) => [
      { title: "Quiet One", artist, tags: [], externalIds: {}, popularity: 0.1 },
      { title: "Big One", artist, tags: [], externalIds: {}, popularity: 0.8 },
    ],
    similarArtists: async () => [],
  });
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  await dispatch({ update_id: 1, message: { message_id: 1, from, chat, text: "/artist" } });
  assert.match(String(sent.at(-1)!.params.text), /\/artist Googoosh/);
  sent.length = 0;
  await dispatch({ update_id: 2, message: { message_id: 2, from, chat, text: "/artist Kaveh" } });
  const card = sent.find((s) => s.method === "sendPhoto")!.params;
  assert.match(card.caption, /Big One[\s\S]*Kaveh[\s\S]*Kaveh's catalog/);
  const button = card.reply_markup.inline_keyboard.flat().find((b: any) => b.callback_data?.startsWith("ad:"));
  assert.ok(button);
  sent.length = 0;
  await dispatch({ update_id: 3, callback_query: { id: "cb", from, data: button.callback_data, message: { message_id: 100, chat, photo: [{}] } } });
  assert.match(sent.find((s) => s.method === "sendPhoto")!.params.caption, /Kaveh's catalog/);
});

test("a brand-new listener can explore a country's chart from the menu", async () => {
  const sent: { method: string; params: Record<string, any> }[] = [];
  const registry = new ProviderRegistry();
  registry.register({ ...provider, chartsByCountry: async () => [{ title: "Sarki", artist: "Act", tags: [], externalIds: {} }] });
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  const press = (data: string) =>
    dispatch({
      update_id: 1,
      callback_query: { id: "cb", from: { id: 7 }, data, message: { message_id: 100, chat: { id: 7, type: "private" } } },
    });
  await press("m:look");
  const buttons = sent.at(-1)!.params.reply_markup.inline_keyboard.flat();
  assert.ok(buttons.some((b: any) => b.callback_data === "rg:TR"));
  await press("rg:TR");
  const card = sent.find((s) => s.method === "sendPhoto")!.params;
  assert.match(card.caption, /Sarki[\s\S]*popular in Turkey|Sarki[\s\S]*popular in Türkiye/);
  assert.ok(JSON.stringify(card.reply_markup).includes('"rg:TR"'));
});

test("a cover Telegram cannot load is replaced by the placeholder", async () => {
  const covered: Provider = {
    ...provider,
    artistTopTracks: async (artist) => [
      { title: `${artist} hit`, artist, tags: [], externalIds: {}, artworkUrl: "https://example.com/broken.jpg" },
    ],
  };
  const photos: string[] = [];
  const registry = new ProviderRegistry();
  registry.register(covered);
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      if (method === "sendPhoto") {
        photos.push(String(params.photo));
        if (photos.length === 1) throw new Error("Telegram sendPhoto failed: Bad Request: failed to get HTTP URL content");
      }
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  await dispatch({ update_id: 1, message: { message_id: 1, from, chat, text: "Googoosh" } });
  await dispatch({ update_id: 2, message: { message_id: 2, from, chat, text: "/suggest" } });
  assert.equal(photos[0], "https://example.com/broken.jpg");
  assert.match(photos[1]!, /cover\.png$/);
});

test("low ratings on new artists ask once what is wrong and keep the answer", async () => {
  const { sent, say, press, profile, store } = setup();
  await say("Googoosh");
  const userId = (await profile())!.userId;
  // Proxy songs are stored directly: the fake provider is too small to supply six.
  const songs = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
    songId: `p${n}`,
    track: { title: `t${n}`, artist: `a${n}`, tags: ["pop"], externalIds: {} },
    group: "proxy" as const,
  }));
  await say("/suggest");
  await store.saveSongs(userId, songs);
  sent.length = 0;
  const caption = () => String(sent.filter((s) => s.method === "editMessageMedia").at(-1)?.params.media.caption);
  for (const { songId } of songs.slice(0, 2)) await press(`r:${songId}:1`);
  assert.doesNotMatch(caption(), /You rated these new songs low/);
  await press("r:p3:1");
  // The question is part of the card, under its usual buttons, not a new message.
  assert.match(caption(), /You rated these new songs low/);
  const data = sent.at(-1)!.params.reply_markup.inline_keyboard.map((row: any) => row[0].callback_data);
  assert.ok(data.includes("c:yes"));
  assert.ok(data.includes("c:no") && data.includes("c:other"));
  assert.match(caption(), /t3 — a3 \(1⭐\)/);
  // Only the answers are offered (the song's own stars and arrows are hidden), in colors.
  const open = sent.at(-1)!.params.reply_markup.inline_keyboard.flat() as { text: string; callback_data: string; style?: string }[];
  assert.ok(!open.some((b) => /^[rp]:/.test(b.callback_data)), "no rating or navigation while asking");
  assert.equal(open.find((b) => b.callback_data === "c:yes")!.style, "success");
  assert.equal(open.find((b) => b.callback_data === "c:no")!.style, "danger");
  assert.equal(open.find((b) => b.callback_data === "c:skip")!.style, undefined);
  await press("c:yes");
  assert.doesNotMatch(caption(), /You rated these new songs low/);
  assert.equal(sent.at(-1)!.params.reply_markup.inline_keyboard.length, 7);
  await press("r:p4:1");
  assert.doesNotMatch(caption(), /You rated these new songs low/);
  assert.ok(!sent.some((s) => s.method === "sendMessage"));
  const [answer] = (await profile())!.proxyFeedback!.answers!;
  assert.deepEqual(answer && "trait" in answer && [answer.trait, answer.agreed], [{ kind: "tag", value: "pop" }, true]);
});

test("more songs on a card reuses that message", async () => {
  const { sent, say, press } = setup();
  await say("Googoosh");
  await say("/suggest");
  sent.length = 0;
  await press("go", true);
  const methods = sent.map((s) => s.method);
  assert.deepEqual(methods.slice(0, 2), ["answerCallbackQuery", "editMessageCaption"]);
  // Nothing new is posted, whether or not the fake provider has more songs.
  assert.ok(!methods.some((m) => m.startsWith("send")), methods.join());
  assert.match(sent.at(-1)!.method, /^editMessage(Media|Caption)$/);
  assert.ok(sent.at(-1)!.params.reply_markup);
});

test("avoid, country and delete change the stored profile", async () => {
  const { say, profile } = setup();
  await say("/avoid Cousin");
  await say("/country es");
  assert.deepEqual((await profile())?.avoidArtists, ["Cousin"]);
  assert.equal((await profile())?.country, "ES");
  await say("/delete");
  assert.equal(await profile(), undefined);
});

test("Persian speakers get Persian text and Iran defaults; groups are ignored", async () => {
  const { say, profile, texts, sent } = setup();
  await say("hello all", "en", "group");
  assert.equal(sent.length, 0);
  await say("/start", "fa");
  assert.match(texts()[0]!, /سلام/);
  assert.equal((await profile())?.country, "IR");
});

test("asks for artists before suggesting to a stranger", async () => {
  const { say, texts } = setup();
  await say("/suggest");
  assert.match(texts()[0]!, /artists you love/);
});

test("webhook server checks the secret and serves a health check", async (t) => {
  const got: Update[] = [];
  const server = createHttpServer({ secret: "s3cret", onUpdate: (u) => got.push(u) });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  const post = (body: string, secret = "s3cret") =>
    fetch(`${base}/telegram`, { method: "POST", body, headers: { "x-telegram-bot-api-secret-token": secret } });

  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await post('{"update_id":1}', "wrong!")).status, 401);
  assert.equal((await post("not json")).status, 400);
  assert.equal((await post("null")).status, 400);
  assert.equal((await post('{"update_id":2}')).status, 200);
  assert.deepEqual(got, [{ update_id: 2 }]);
  assert.equal((await fetch(`${base}/other`)).status, 404);
});

test("the taste menu adds and removes artists, genres, regions and liked songs", async () => {
  const { sent, say, press, profile } = setup();
  const buttons = () => sent.at(-1)!.params.reply_markup.inline_keyboard.flat() as { text: string; callback_data: string }[];
  const tap = (label: RegExp) => press(buttons().find((b) => label.test(b.text))!.callback_data);

  await say("Googoosh, Ebi");
  await say("/menu");
  await tap(/My music/);
  await tap(/Artists/);
  await tap(/Ebi/);
  assert.deepEqual((await profile())?.favoriteArtists, ["Googoosh"]);

  await tap(/‹ Back/);
  await tap(/Genres/);
  await tap(/^Rock$/);
  await tap(/^Jazz$/);
  await tap(/✅ Rock/);
  assert.deepEqual((await profile())?.genres, ["jazz"]);

  await say("/country de");
  await say("/menu");
  await tap(/Settings/);
  await tap(/Regions/);
  await tap(/^Iran$/);
  await tap(/✅ Germany/);
  assert.deepEqual((await profile())?.regions, ["IR"]);
  assert.equal((await profile())?.country, undefined);

  await say("/menu");
  await tap(/My music/);
  await tap(/Liked/);
  await tap(/Add/);
  await say("no separator");
  await say("Jay-Z - 99 Problems");
  assert.deepEqual((await profile())?.favoriteTracks, [{ artist: "Jay-Z", title: "99 Problems" }]);
  await tap(/99 Problems/);
  assert.deepEqual((await profile())?.favoriteTracks, []);

  await say("/suggest");
  await press(sent.at(-2)!.params.reply_markup.inline_keyboard[1][4].callback_data);
  await say("/menu");
  await tap(/My music/);
  await tap(/Liked/);
  assert.ok(buttons().some((b) => b.text.startsWith("❌")), "a 5-star song counts as liked");
  await tap(/❌/);
  assert.ok(!buttons().some((b) => b.text.startsWith("❌")));
});

test("the taste menu lists avoided artists and lets one be allowed again", async () => {
  const { sent, say, press, profile } = setup();
  const buttons = () => sent.at(-1)!.params.reply_markup.inline_keyboard.flat() as { text: string; callback_data: string }[];
  const tap = (label: RegExp) => press(buttons().find((b) => label.test(b.text))!.callback_data);

  await say("Googoosh");
  await say("/menu");
  await tap(/My music/);
  await tap(/Avoided/);
  assert.match(String(sent.at(-1)!.params.text), /Nothing here yet/);

  await say("/avoid Cousin");
  await say("/avoid Ebi");
  await say("/menu");
  await tap(/My music/);
  await tap(/Avoided/);
  assert.ok(buttons().some((b) => b.text === "❌ Cousin"));
  assert.ok(buttons().some((b) => /Add/.test(b.text)));
  await tap(/Cousin/);
  assert.deepEqual((await profile())?.avoidArtists, ["Ebi"]);
  assert.ok(!buttons().some((b) => b.text === "❌ Cousin") && buttons().some((b) => b.text === "❌ Ebi"));
});

test("the steering menu sets adventure, popularity, explicit, strict language, languages, decades and age", async () => {
  const { sent, say, press, profile } = setup();
  const buttons = () => sent.at(-1)!.params.reply_markup.inline_keyboard.flat() as { text: string; callback_data: string }[];
  const tap = (label: RegExp) => press(buttons().find((b) => label.test(b.text))!.callback_data);

  await say("Googoosh");
  await say("/menu");
  await tap(/Settings/);
  await tap(/Steering/);
  await tap(/Adventurous/);
  assert.equal((await profile())?.adventure, "adventurous");
  assert.ok(buttons().some((b) => b.text.startsWith("✅") && /Adventurous/.test(b.text)));
  await tap(/^Only these languages$/);
  assert.equal((await profile())?.strictLanguage, true);
  await tap(/Hidden gems/);
  assert.equal((await profile())?.popularity, "obscure");
  assert.ok(buttons().some((b) => b.text.startsWith("✅") && /Hidden gems/.test(b.text)));
  await tap(/Any/);
  assert.equal((await profile())?.popularity, undefined);
  await tap(/^No explicit lyrics$/);
  assert.equal((await profile())?.hideExplicit, true);
  await tap(/No explicit lyrics/);
  assert.equal((await profile())?.hideExplicit, undefined);

  await tap(/Languages/);
  await tap(/^Persian$/);
  assert.deepEqual((await profile())?.languages, ["fa"]);
  await tap(/‹ Back/);
  await tap(/Decades/);
  await tap(/^1990s$/);
  assert.deepEqual((await profile())?.decades, [1990]);
  await tap(/‹ Back/);

  await tap(/Age/);
  await say("abc");
  assert.equal((await profile())?.age, undefined);
  await say("۲۸");
  assert.equal((await profile())?.age, 28);
  assert.ok(buttons().some((b) => b.text === "🎂 Age: 28"));
  await tap(/Clear my age/);
  assert.equal((await profile())?.age, undefined);
});

test("what I learned: pin, hide and reset from the menu, and a pinned genre can be removed", async () => {
  const { sent, say, press, profile, store } = setup();
  const buttons = () => sent.at(-1)!.params.reply_markup.inline_keyboard.flat() as { text: string; callback_data: string }[];
  const tap = (label: RegExp) => press(buttons().find((b) => label.test(b.text))!.callback_data);

  await say("Googoosh");
  const userId = (await profile())!.userId;
  const rate = async (songId: string, artist: string, tags: string[], value: number) => {
    await store.saveSongs(userId, [{ songId, track: { title: songId, artist, tags, externalIds: {} } }]);
    await press(`r:${songId}:${value}`);
  };
  await rate("a1", "Loved", ["dreamy"], 5);
  await rate("a2", "Loved", ["dreamy"], 5);
  await rate("b1", "Hated", ["noise"], 1);

  await say("/menu");
  await tap(/Settings/);
  await tap(/What I learned/);
  await tap(/Artists you seem/);
  assert.ok(buttons().some((b) => b.text === "📌 Loved (+2.0)"));
  await tap(/📌 Loved/);
  assert.deepEqual((await profile())?.favoriteArtists, ["Googoosh", "Loved"]);
  assert.ok(!buttons().some((b) => b.text.startsWith("📌")));

  await tap(/‹ Back/);
  await tap(/Styles you seem/);
  await tap(/🔇/);
  assert.deepEqual((await profile())?.mutedTags, ["dreamy"]);
  await tap(/↩ dreamy/);
  assert.equal((await profile())?.mutedTags, undefined);
  await tap(/📌 dreamy/);
  assert.deepEqual((await profile())?.genres, ["dreamy"]);

  await tap(/‹ Back/);
  await tap(/‹ Back/);
  await tap(/‹ Back/);
  await tap(/My music/);
  await tap(/Genres/);
  await tap(/✅ dreamy/);
  assert.deepEqual((await profile())?.genres, []);

  await tap(/‹ Back/);
  await tap(/‹ Back/);
  await tap(/Settings/);
  await tap(/What I learned/);
  await tap(/Pushed down/);
  await tap(/↩ Hated/);
  assert.ok(!buttons().some((b) => b.text.startsWith("↩")));
});

test("retries when Telegram asks to wait, and never resends a message that may have arrived", async () => {
  const waits: number[] = [];
  let calls = 0;
  const limited = createTelegramApi("t", "http://x", (async () =>
    Response.json(++calls === 1 ? { ok: false, parameters: { retry_after: 2 } } : { ok: true, result: 1 })) as typeof fetch,
    async (ms) => void waits.push(ms));
  assert.equal(await limited("sendMessage"), 1);
  assert.deepEqual(waits, [2000]);
  calls = 0;
  const down = createTelegramApi("t", "http://x", (async () => {
    calls++;
    throw new TypeError("fetch failed");
  }) as typeof fetch, async () => {});
  await assert.rejects(down("sendMessage"));
  assert.equal(calls, 1);
  await assert.rejects(down("editMessageMedia"));
  assert.equal(calls, 4);
});

test("a running search doesn't hold up other taps, and only one runs at a time", async () => {
  let finish = () => {};
  const gate = new Promise<void>((resolve) => (finish = resolve));
  const registry = new ProviderRegistry();
  registry.register({ id: "slow", artistTopTracks: async (artist) => (await gate, [{ title: "a", artist, tags: [], externalIds: {} }]) });
  const store = new InMemoryUserStore();
  const methods: string[] = [];
  const texts: string[] = [];
  const dispatch = createBot({
    api: async (method, params = {}) => (methods.push(method), texts.push(String(params.text)), { message_id: 1 }),
    engine: new RecommendationEngine({ registry, store }),
    store,
    log: () => {},
  });
  const say = (text: string) =>
    dispatch({ update_id: 1, message: { message_id: 1, from: { id: 7 }, chat: { id: 7, type: "private" }, text } });
  await say("Ebi");
  const first = say("/suggest");
  await say("/suggest");
  assert.match(texts.at(-1)!, /Still working/);
  assert.ok(!methods.includes("sendPhoto"));
  finish();
  await first;
  assert.ok(methods.includes("sendPhoto"));
});

test("'something else' takes a typed answer instead of saving it as artists", async () => {
  const { say, press, profile } = setup();
  await say("Ebi");
  await press("c:other");
  await say("too old, and I want Persian");
  const saved = (await profile())!;
  assert.deepEqual(saved.favoriteArtists, ["Ebi"]);
  assert.equal(saved.proxyFeedback?.note, "too old, and I want Persian");
  assert.deepEqual(
    saved.proxyFeedback!.answers!.map((a) => "complaint" in a && a.complaint).sort(),
    ["wrong-era", "wrong-language"],
  );
  await say("Dariush");
  assert.deepEqual((await profile())!.favoriteArtists, ["Ebi", "Dariush"]);
});

test("after a no, each low song gets its own reason", async () => {
  const { sent, say, press, profile, store } = setup();
  await say("Googoosh");
  const userId = (await profile())!.userId;
  const songs = [1, 2, 3].map((n) => ({
    songId: `p${n}`,
    track: { title: `t${n}`, artist: `a${n}`, tags: ["pop"], externalIds: {} },
    group: "proxy" as const,
  }));
  await say("/suggest");
  await store.saveSongs(userId, songs);
  for (const { songId } of songs) await press(`r:${songId}:1`);
  const data = () =>
    sent
      .filter((s) => s.method === "editMessageMedia")
      .at(-1)!
      .params.reply_markup.inline_keyboard.flat()
      .map((b: any) => b.callback_data);
  await press("c:no");
  // One song at a time: answering brings up the next.
  const asked = () => data().filter((d: string | undefined) => d?.startsWith("w:")).map((d: string) => d.split(":")[1]);
  const first = asked()[0]!;
  assert.ok(asked().every((id: string) => id === first));
  await press(`w:${first}:singer`);
  const second = asked()[0]!;
  assert.notEqual(second, first);
  assert.deepEqual((await profile())!.avoidArtists, [first.replace("p", "a")]);
  // Skipping passes one song, even if tapped twice.
  await press(`x:${second}`);
  await press(`x:${second}`);
  const third = asked()[0]!;
  assert.ok(third !== first && third !== second);
  await press(`x:${third}`);
  assert.deepEqual(asked(), []);
});

test("typed artist names take the catalogue's spelling, and unsure ones are asked about", async () => {
  const registry = new ProviderRegistry();
  registry.register({
    ...provider,
    searchArtists: async (query) => {
      const name = query.toLowerCase() === "ebi" ? "Ebi" : "Coldplay";
      return [{ name, tags: [], externalIds: {} }];
    },
  });
  const sent: Record<string, any>[] = [];
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (_method, params = {}) => {
      sent.push(params);
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  const profile = async () => store.getProfile((await store.findUserByAccount("telegram", "7")) ?? "");
  await dispatch({ update_id: 1, message: { message_id: 1, from, chat, text: "ebi, Coldpaly" } });
  assert.deepEqual((await profile())?.favoriteArtists, ["Ebi", "Coldpaly"]);
  const [choice] = sent.at(-1)!.reply_markup.inline_keyboard;
  assert.equal(choice[0].text, "Coldplay");
  const press = () =>
    dispatch({ update_id: 2, callback_query: { id: "cb", from, data: choice[0].callback_data, message: { message_id: 100, chat } } });
  await press();
  assert.deepEqual((await profile())?.favoriteArtists, ["Ebi", "Coldplay"]);
  await press();
  assert.deepEqual((await profile())?.favoriteArtists, ["Ebi", "Coldplay"]);
});

test("a taste check rates songs with thumbs and moves on until done", async () => {
  const { sent, say, press, profile, store } = setup();
  await say("Googoosh");
  sent.length = 0;
  await press("cal");
  const card = sent.find((s) => s.method === "sendPhoto")!;
  let buttons = card.params.reply_markup.inline_keyboard[1];
  assert.deepEqual(buttons.map((b: any) => b.text), ["👎", "⏭", "👍"]);
  const first = buttons[2].callback_data;
  await press(first, true);
  buttons = sent.at(-1)!.params.reply_markup.inline_keyboard[1];
  // A second tap on the song already passed changes nothing.
  await press(first, true);
  await press(buttons[0].callback_data, true);
  const userId = (await profile())!.userId;
  const ratings = await store.listRatings(userId);
  assert.deepEqual(ratings.map((r) => r.value).sort(), [2, 4]);
  assert.ok(ratings.every((r) => r.group === undefined));
  assert.match(sent.at(-1)!.params.caption, /know you better/);
});

test("a pasted link, a forwarded song and a ListenBrainz import seed the taste", async () => {
  const sent: Record<string, any>[] = [];
  const registry = new ProviderRegistry();
  registry.register(provider);
  const store = new InMemoryUserStore();
  const fakeFetch = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes("youtube.com/oembed")) return Response.json({ title: "Googoosh - Talagh (Official Video)" });
    if (url.includes("api.listenbrainz.org"))
      return Response.json({ payload: { artists: [{ artist_name: "Ebi" }, { artist_name: "Dariush" }] } });
    return new Response("nope", { status: 404 });
  }) as typeof fetch;
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
    fetch: fakeFetch,
  });
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  const profile = async () => store.getProfile((await store.findUserByAccount("telegram", "7")) ?? "");

  await dispatch({
    update_id: 1,
    message: { message_id: 1, from, chat, text: "https://www.youtube.com/watch?v=abc" },
  });
  assert.deepEqual((await profile())?.favoriteTracks, [{ artist: "Googoosh", title: "Talagh" }]);

  await dispatch({
    update_id: 2,
    message: { message_id: 2, from, chat, audio: { performer: "Ebi", title: "Khalij" } },
  });
  assert.deepEqual((await profile())?.favoriteTracks.at(-1), { artist: "Ebi", title: "Khalij" });

  await dispatch({ update_id: 3, message: { message_id: 3, from, chat, text: "/import someuser" } });
  assert.deepEqual((await profile())?.favoriteArtists, ["Ebi", "Dariush"]);
  assert.match(String(sent.at(-1)!.params.text), /Imported artists: 2/);
});

test("a taste check works for a brand-new English user with nothing set", async () => {
  const registry = new ProviderRegistry();
  registry.register({
    id: "tags",
    tracksByTag: async (tag) => [
      { title: `${tag} song`, artist: `${tag} act`, tags: [tag], externalIds: {} },
    ],
  });
  const sent: Record<string, any>[] = [];
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  const from = { id: 9, language_code: "en" };
  const chat = { id: 9, type: "private" };
  await dispatch({ update_id: 1, message: { message_id: 1, from, chat, text: "/menu" } });
  await dispatch({
    update_id: 2,
    callback_query: { id: "cb", from, data: "cal", message: { message_id: 100, chat } },
  });
  const card = sent.find((s) => s.method === "sendPhoto");
  assert.ok(card, "calibration card shown");
  assert.deepEqual(
    card.params.reply_markup.inline_keyboard[1].map((b: any) => b.text),
    ["👎", "⏭", "👍"],
  );
});

test("song links: Spotify takes the artist from the page, YouTube drops '- Topic', liked songs aren't cut at 50", async () => {
  const page = (content: string) => new Response(`<meta property="og:description" content="${content}" />`);
  const fakeFetch = (async (input: string | URL) => {
    const url = String(input);
    if (url.startsWith("https://open.spotify.com/oembed")) return Response.json({ title: "Talagh - Remastered" });
    if (url.startsWith("https://open.spotify.com/track/")) return page("Googoosh · Do Panjereh · Song · 1972");
    return Response.json({ title: "Khalij", author_name: "Ebi - Topic" });
  }) as typeof fetch;
  const fromSpotify = await seedFromLink("https://open.spotify.com/intl-de/track/abc123?si=x", fakeFetch);
  assert.deepEqual(fromSpotify, { artist: "Googoosh", title: "Talagh - Remastered" });
  assert.deepEqual(await seedFromLink("https://music.youtube.com/watch?v=abc", fakeFetch), { artist: "Ebi", title: "Khalij" });

  const registry = new ProviderRegistry();
  const store = new InMemoryUserStore();
  const engine = new RecommendationEngine({ registry, store, random: () => 0 });
  const dispatch = createBot({ api: async () => ({ message_id: 1 }), engine, store, log: () => {} });
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  const send = (id: number) =>
    dispatch({ update_id: id, message: { message_id: id, from, chat, audio: { performer: "A", title: `t${id}` } } });
  await send(1);
  const userId = (await store.findUserByAccount("telegram", "7"))!;
  await engine.updateProfile(userId, {
    favoriteTracks: Array.from({ length: 60 }, (_, i) => ({ artist: "B", title: `s${i}` })),
  });
  await send(2);
  assert.equal((await store.getProfile(userId))!.favoriteTracks.length, 61);
});

test("this or that: a knockout rates only what was picked and crowns a champion", async () => {
  const registry = new ProviderRegistry();
  registry.register({
    id: "tags",
    tracksByTag: async (tag) => [1, 2].map((n) => ({ title: `${tag} ${n}`, artist: `${tag} act ${n}`, tags: [tag], externalIds: {} })),
  });
  const sent: Record<string, any>[] = [];
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, ...params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  await dispatch({ update_id: 1, message: { message_id: 1, from, chat, text: "/battle" } });
  const card = () => sent.filter((s) => s.method === "sendPhoto" || s.method === "editMessageMedia").at(-1)!;
  const rows = () => card().reply_markup.inline_keyboard;
  const caption = () => card().caption ?? card().media.caption;
  const press = (data: string) =>
    dispatch({ update_id: 2, callback_query: { id: "cb", from, data, message: { message_id: 100, chat } } });
  assert.match(caption(), /1 \/ 7/);
  const first = rows()[1][0].callback_data;
  await press(first);
  // A second tap on a decided match changes nothing.
  await press(first);
  await press(rows()[2][0].callback_data);
  for (let i = 0; i < 5; i++) await press(rows()[1][1].callback_data);
  assert.match(caption(), /champion/);
  const userId = (await store.findUserByAccount("telegram", "7"))!;
  const ratings = await store.listRatings(userId);
  assert.equal(ratings.filter((r) => r.value === 5).length, 1);
  assert.ok(ratings.every((r) => r.value >= 4 && r.group === undefined));
});

test("a battle survives a restart, previews beat search links, neither crowns nobody", async () => {
  const registry = new ProviderRegistry();
  registry.register({
    id: "tags",
    tracksByTag: async (tag) => [
      {
        title: `${tag} song`,
        artist: `${tag} act`,
        tags: [tag],
        artworkUrl: `https://img.example/${tag}.jpg`,
        previewUrl: `https://prev.example/${tag}.mp3`,
        externalIds: {},
      },
    ],
  });
  const sent: Record<string, any>[] = [];
  const store = new InMemoryUserStore();
  const make = () =>
    createBot({
      api: async (method, params = {}) => {
        sent.push({ method, ...params });
        return { message_id: 100 };
      },
      engine: new RecommendationEngine({ registry, store, random: () => 0 }),
      store,
      log: () => {},
    });
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  const card = () => sent.filter((s) => s.method === "sendPhoto" || s.method === "editMessageMedia").at(-1)!;
  const rows = () => card().reply_markup.inline_keyboard;
  const caption = () => card().caption ?? card().media.caption;
  let dispatch = make();
  const press = (data: string) =>
    dispatch({ update_id: 2, callback_query: { id: "cb", from, data, message: { message_id: 100, chat } } });

  await dispatch({ update_id: 1, message: { message_id: 1, from, chat, text: "/battle" } });
  assert.match(card().photo, /img\.example/);
  // The expiring link itself is never put on a button.
  assert.match(rows()[0][0].callback_data, /^v:/);
  assert.equal(rows()[0][0].url, undefined);
  await press(rows()[1][0].callback_data);
  assert.match(caption(), /2 \/ 3/);

  // Restart: a fresh bot over the same store picks the bracket up.
  dispatch = make();
  await press(rows()[2][0].callback_data);
  assert.match(caption(), /3 \/ 3/);
  await press(rows()[2][0].callback_data);
  assert.match(caption(), /No champion/);
  const userId = (await store.findUserByAccount("telegram", "7"))!;
  assert.equal(await store.getSession(userId, "battle"), undefined);
});

/** A bot whose catalogue has one song per tag, each with a preview flag and a fresh link on request. */
function battleBot(
  options: {
    failEdit?: () => boolean;
    freshPreview?: () => string | Promise<string | undefined> | undefined;
    /** Searches hold here until it resolves. */
    gate?: Promise<void>;
    onArtistSearch?: () => void;
  } = {},
) {
  const registry = new ProviderRegistry();
  registry.register({
    id: "tags",
    searchArtists: async () => {
      options.onArtistSearch?.();
      return [];
    },
    tracksByTag: async (tag) => {
      await options.gate;
      return [
      {
        title: `${tag} song`,
        artist: `${tag} act`,
        tags: [tag],
        artworkUrl: `https://img.example/${tag}.jpg`,
        previewUrl: "https://prev.example/stale.mp3",
        externalIds: {},
      },
    ];
    },
    previewUrl: async () => (options.freshPreview ? options.freshPreview() : "https://prev.example/fresh.mp3"),
  });
  const sent: Record<string, any>[] = [];
  const logged: string[] = [];
  const store = new InMemoryUserStore();
  let messageId = 0;
  const dispatch = createBot({
    api: async (method, params = {}) => {
      // A call that fails never reaches the chat, so it isn't recorded.
      if (method === "editMessageMedia" && options.failEdit?.()) throw new Error("Bad Request: boom");
      sent.push({ method, ...params });
      return { message_id: ++messageId };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: (message) => void logged.push(message),
    // Imports and links never reach the real network from a test.
    fetch: async () => new Response("{}", { status: 404 }),
  });
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  let id = 0;
  const say = (text: string, person = 7) =>
    dispatch({ update_id: ++id, message: { message_id: id, from: { id: person }, chat: { id: person, type: "private" }, text } });
  const press = (data: string, message_id: number) =>
    dispatch({ update_id: ++id, callback_query: { id: `cb${id}`, from, data, message: { message_id, chat } } });
  const cards = () => sent.filter((s) => s.method === "sendPhoto" || s.method === "editMessageMedia");
  const caption = () => cards().at(-1)!.caption ?? cards().at(-1)!.media.caption;
  const rows = () => cards().at(-1)!.reply_markup.inline_keyboard;
  // Every call that reaches the chat hands out the next message id, in order.
  const lastCardId = () => sent.findLastIndex((s) => s.method === "sendPhoto") + 1;
  const answers = () => sent.filter((s) => s.method === "answerCallbackQuery");
  const texts = (person = 7) => sent.filter((s) => s.method === "sendMessage" && s.chat_id === person).map((s) => String(s.text));
  return { say, press, sent, logged, store, caption, rows, lastCardId, answers, texts };
}

test("a preview button asks for a fresh link and sends the audio; without one it says so", async () => {
  let fresh: string | undefined = "https://prev.example/fresh.mp3";
  const bot = battleBot({ freshPreview: () => fresh });
  await bot.say("/battle");
  const button = bot.rows()[0][0];
  assert.match(button.callback_data, /^v:/);
  await bot.press(button.callback_data, bot.lastCardId());
  const audio = bot.sent.filter((s) => s.method === "sendAudio");
  assert.equal(audio.length, 1);
  assert.equal(audio[0]!.audio, "https://prev.example/fresh.mp3");
  assert.equal(audio[0]!.chat_id, 7);

  // The other song has no fresh link to give.
  fresh = undefined;
  await bot.press(bot.rows()[0][1].callback_data, bot.lastCardId());
  assert.equal(bot.sent.filter((s) => s.method === "sendAudio").length, 1);
  assert.match(bot.answers().at(-1)!.text, /No preview/);
  // A song nobody was shown is just expired.
  await bot.press("v:unknownsong", bot.lastCardId());
  assert.match(bot.answers().at(-1)!.text, /no longer know/);
});

test("a failed card edit doesn't strand a battle: the same tap shows it again, without rating twice", async () => {
  let fail = false;
  const bot = battleBot({ failEdit: () => (fail ? ((fail = false), true) : false) });
  await bot.say("/battle");
  const card = bot.lastCardId();
  const pick = bot.rows()[1][0].callback_data;
  fail = true;
  await bot.press(pick, card);
  assert.ok(bot.logged.some((l) => /boom/.test(l)));
  assert.match(bot.caption(), /1 \/ 3/);
  // The bracket moved on, so the stale card's tap just draws the current match.
  await bot.press(pick, card);
  assert.match(bot.caption(), /2 \/ 3/);
  const userId = (await bot.store.findUserByAccount("telegram", "7"))!;
  assert.equal((await bot.store.listRatings(userId)).length, 1);
  // And play goes on from there.
  await bot.press(bot.rows()[1][0].callback_data, card);
  assert.match(bot.caption(), /3 \/ 3/);
});

test("starting a second battle ends the first one", async () => {
  const bot = battleBot();
  await bot.say("/battle");
  const first = bot.lastCardId();
  const oldPick = bot.rows()[1][0].callback_data;
  await bot.say("/battle");
  const second = bot.lastCardId();
  assert.notEqual(first, second);
  await bot.press(oldPick, first);
  assert.match(bot.answers().at(-1)!.text, /match is over/);
  const userId = (await bot.store.findUserByAccount("telegram", "7"))!;
  assert.equal((await bot.store.listRatings(userId)).length, 0);
  await bot.press(bot.rows()[1][0].callback_data, second);
  assert.match(bot.caption(), /2 \/ 3/);
});

test("a restored bracket must still have a pair to play", () => {
  const song = (n: number) => ({
    songId: `s${n}`,
    track: { title: `t${n}`, artist: `a${n}`, tags: [], externalIds: {} },
    group: "wildcard",
    score: 1,
    reasons: [],
  });
  const battle = createBattle([1, 2, 3, 4].map(song) as never, "en")!;
  const saved = JSON.parse(JSON.stringify(battle));
  assert.ok(asBattle(saved));
  assert.equal(asBattle({ ...saved, queue: saved.queue.slice(0, 1) }), undefined);
  assert.equal(asBattle({ ...saved, queue: saved.queue.slice(0, 3) }), undefined);
  assert.equal(asBattle({ ...saved, played: saved.matches }), undefined);
  assert.equal(asBattle({ ...saved, over: true }), undefined);
});

test("preview taps are limited: one lookup at a time, a few a minute, repeats reuse the link", async () => {
  let lookups = 0;
  const bot = battleBot({
    freshPreview: () => (lookups++, new Promise((resolve) => setTimeout(() => resolve(`https://prev.example/${lookups}.mp3`), 20))),
  });
  await bot.say("/battle");
  const card = bot.lastCardId();
  const data = bot.rows()[0][0].callback_data;
  const audio = () => bot.sent.filter((s) => s.method === "sendAudio");
  const slowed = () => bot.answers().filter((a) => /One preview at a time/.test(a.text ?? ""));

  // Fifty taps at once: one lookup, one audio, the rest told to slow down.
  await Promise.all(Array.from({ length: 50 }, () => bot.press(data, card)));
  assert.equal(lookups, 1);
  assert.equal(audio().length, 1);
  assert.equal(slowed().length, 49);

  // Taps one after another reuse the link, and stop at the per-minute limit (10 in all).
  for (let i = 0; i < 12; i++) await bot.press(data, card);
  assert.equal(lookups, 1);
  assert.equal(audio().length, 10);
  assert.equal(slowed().length, 49 + 3);
});

test("typed names past the allowance are saved as typed, not checked and not dropped", async () => {
  let lookups = 0;
  const bot = battleBot({ onArtistSearch: () => void lookups++ });
  // Five names cost ten of the twenty a minute.
  for (let i = 0; i < 6; i++) await bot.say([1, 2, 3, 4, 5].map((n) => `band ${i}-${n}`).join(", "));
  assert.equal(lookups, 10);
  const userId = (await bot.store.findUserByAccount("telegram", "7"))!;
  const saved = (await bot.store.getProfile(userId))!.favoriteArtists;
  assert.equal(saved.length, 30);
  assert.ok(saved.includes("band 5-5"));
});

test("pasted links and imports share a per-person allowance and then say so", async () => {
  const bot = battleBot();
  // A link costs two of twenty: ten pass (unsupported site, so no request), the eleventh doesn't.
  for (let i = 0; i < 11; i++) await bot.say(`https://example.com/${i}`);
  const texts = bot.texts();
  assert.equal(texts.filter((t) => /lot of lookups/.test(t)).length, 1);
  assert.match(texts.at(-1)!, /lot of lookups/);
  // The allowance is spent for this person only.
  await bot.say("/import someone", 8);
  assert.doesNotMatch(bot.texts(8).at(-1)!, /lot of lookups/);
  // Imports cost three: another person can do six, not seven.
  for (let i = 0; i < 7; i++) await bot.say("/import nobody", 9);
  assert.equal(bot.texts(9).filter((t) => /lot of lookups/.test(t)).length, 1);
});

test("only a few searches run at once across everyone; the rest are told to wait", async () => {
  let open!: () => void;
  const bot = battleBot({ gate: new Promise<void>((resolve) => (open = resolve)) });
  const running = [1, 2, 3, 4].map((person) => bot.say("/battle", person));
  await bot.say("/battle", 5);
  assert.match(bot.texts(5).at(-1)!, /Lots of people/);
  open();
  await Promise.all(running);
  assert.equal(bot.sent.filter((s) => s.method === "sendPhoto").length, 4);
  // Someone turned away loses nothing: once a search ends, they can go.
  await bot.say("/battle", 5);
  assert.equal(bot.sent.filter((s) => s.method === "sendPhoto" && s.chat_id === 5).length, 1);
});

test("an allowance slides with time, counts nothing it refuses, and forgets people who left", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const allow = createAllowance(10, 1_000);
  assert.ok(allow(1, 6));
  assert.equal(allow(1, 6), false); // would be 12
  assert.ok(allow(1, 4)); // the refusal cost nothing
  assert.equal(allow(1), false);
  t.mock.timers.tick(1_000);
  assert.ok(allow(1, 10));
  // Thousands of people ask once and never return: the next ask sweeps them out.
  for (let person = 100; person < 2_200; person++) allow(person);
  assert.ok(allow.tracked() > 2_000);
  t.mock.timers.tick(1_000);
  allow(5);
  assert.ok(allow.tracked() < 5);
});

// The windows below run on real time in the bot, so these tests move the clock instead.

test("the search allowance reopens when its window has passed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const bot = battleBot();
  const cards = () => bot.sent.filter((s) => s.method === "sendPhoto").length;
  // One search a second for ten seconds; the clock then stands at 10 s.
  for (let n = 0; n < 10; n++) {
    await bot.say("/battle");
    t.mock.timers.tick(1_000);
  }
  assert.equal(cards(), 10);

  await bot.say("/battle");
  assert.match(bot.texts().at(-1)!, /Still working/);
  assert.equal(cards(), 10);
  // Just short of a minute from the first search: still closed.
  t.mock.timers.tick(49_999);
  await bot.say("/battle");
  assert.equal(cards(), 10);
  // The first ask has now left the window, so exactly one more fits.
  t.mock.timers.tick(1);
  await bot.say("/battle");
  assert.equal(cards(), 11);
  await bot.say("/battle");
  assert.equal(cards(), 11);
});

test("preview taps are limited per minute, and the limit lifts when the minute is over", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const bot = battleBot();
  await bot.say("/battle");
  const button = bot.rows()[0][0].callback_data;
  const card = bot.lastCardId();
  const audio = () => bot.sent.filter((s) => s.method === "sendAudio").length;

  for (let n = 0; n < 10; n++) await bot.press(button, card);
  assert.equal(audio(), 10);
  await bot.press(button, card);
  assert.equal(audio(), 10);
  assert.match(bot.answers().at(-1)!.text, /One preview at a time/);

  t.mock.timers.tick(59_999);
  await bot.press(button, card);
  assert.equal(audio(), 10);
  t.mock.timers.tick(1);
  await bot.press(button, card);
  assert.equal(audio(), 11);
});

test("a fresh preview link is reused for a minute, then asked for again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  let asked = 0;
  const bot = battleBot({ freshPreview: () => `https://prev.example/${++asked}.mp3` });
  await bot.say("/battle");
  const button = bot.rows()[0][0].callback_data;
  const card = bot.lastCardId();
  const sentUrls = () => bot.sent.filter((s) => s.method === "sendAudio").map((s) => s.audio);

  await bot.press(button, card);
  t.mock.timers.tick(30_000);
  await bot.press(button, card);
  assert.equal(asked, 1, "the second tap costs the source nothing");
  assert.deepEqual(sentUrls(), ["https://prev.example/1.mp3", "https://prev.example/1.mp3"]);

  // A minute after the link was fetched (not after the last tap) it is fetched again.
  t.mock.timers.tick(29_999);
  await bot.press(button, card);
  assert.equal(asked, 1);
  t.mock.timers.tick(1);
  await bot.press(button, card);
  assert.equal(asked, 2);
  assert.equal(sentUrls().at(-1), "https://prev.example/2.mp3");
});

test("typed names are checked against the sources up to the lookup allowance, then saved unchecked until it reopens", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  let searches = 0;
  const bot = battleBot({ onArtistSearch: () => void searches++ });
  await bot.say("/start");
  const names = (prefix: string) => [1, 2, 3, 4, 5].map((n) => `${prefix}${n}`).join(", ");
  const saved = async () => (await bot.store.getProfile((await bot.store.findUserByAccount("telegram", "7"))!))!.favoriteArtists;

  // Five names cost ten of the twenty.
  await bot.say(names("a"));
  const perMessage = searches;
  assert.ok(perMessage > 0);
  await bot.say(names("b"));
  assert.equal(searches, perMessage * 2);

  // The third message is over the allowance: no lookups, but nothing is dropped.
  await bot.say(names("c"));
  assert.equal(searches, perMessage * 2);
  assert.ok((await saved()).includes("c5"));

  t.mock.timers.tick(59_999);
  await bot.say(names("d"));
  assert.equal(searches, perMessage * 2);
  t.mock.timers.tick(1);
  await bot.say(names("e"));
  assert.equal(searches, perMessage * 3);
});

test("a blind song gives nothing away until it is rated, once", async () => {
  const sent: { method: string; params: Record<string, any> }[] = [];
  const registry = new ProviderRegistry();
  registry.register({
    ...provider,
    artistTopTracks: async (artist) => [
      {
        title: "Secret title",
        artist,
        tags: [],
        externalIds: {},
        artworkUrl: "https://example.com/face.jpg",
        previewUrl: "https://example.com/p.mp3",
      },
    ],
    similarArtists: async () => [],
    previewUrl: async () => "https://example.com/fresh.mp3",
  });
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  let id = 0;
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  const say = (text: string) => dispatch({ update_id: ++id, message: { message_id: id, from, chat, text } });
  const press = (data: string) =>
    dispatch({ update_id: ++id, callback_query: { id: "cb", from, data, message: { message_id: 100, chat } } });

  await say("Googoosh");
  sent.length = 0;
  await say("/blind");
  const card = sent.find((s) => s.method === "sendPhoto")!.params;
  assert.doesNotMatch(JSON.stringify(card), /Googoosh|Secret title|face\.jpg|youtube/i);
  const [[preview], stars] = card.reply_markup.inline_keyboard;

  await press(preview.callback_data);
  const audio = sent.find((s) => s.method === "sendAudio")!.params;
  assert.equal(audio.title, "Mystery song");
  assert.equal(audio.performer, "???");

  sent.length = 0;
  await press(stars[3].callback_data);
  const revealed = sent.find((s) => s.method === "editMessageMedia")!.params;
  assert.match(revealed.media.caption, /Secret title[\s\S]*Googoosh/);
  assert.equal(revealed.media.media, "https://example.com/face.jpg");

  sent.length = 0;
  await press(stars[0].callback_data);
  assert.equal(sent.at(-1)!.params.text, "Already rated.");
  const userId = (await store.findUserByAccount("telegram", "7"))!;
  assert.deepEqual((await store.listRatings(userId)).map((r) => r.value), [4]);

  // A restart forgets the cards in memory; the set comes back from session storage.
  const restarted = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  sent.length = 0;
  await restarted({
    update_id: ++id,
    callback_query: { id: "cb", from, data: stars[0].callback_data, message: { message_id: 100, chat } },
  });
  assert.equal(sent.at(-1)!.params.text, "Already rated.");
});

test("the menu's sub-menus cover what the commands did", async () => {
  const { sent, say, press, profile } = setup();
  const data = () => sent.at(-1)!.params.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  await say("/menu");
  assert.deepEqual(data(), ["go", "m:md", "m:p", "m:m", "m:o"]);
  await press("m:p");
  assert.deepEqual(data(), ["cal", "battle", "blind", "guess", "fr", "m:look", "em", "alb", "m:home"]);
  await press("m:v:0");
  assert.ok(data().includes("m:vadd") && data().includes("m:m"));
  await press("m:vadd");
  await say("Ebi");
  assert.deepEqual((await profile())!.avoidArtists, ["Ebi"]);
  await press("m:del");
  assert.ok(data().includes("m:delyes"));
  assert.ok(await profile());
  await press("m:delyes");
  assert.equal(await profile(), undefined);
});

test("rediscover brings a liked song back as a card, and says so when none is liked yet", async () => {
  const { sent, say, press, store, profile } = setup();
  await say("Googoosh");
  await press("redisc");
  assert.match(String(sent.at(-1)!.params.text), /Rate a few songs 4 or 5/);

  await say("/suggest");
  const rating = sent.findLast((s) => s.method === "sendPhoto")!.params.reply_markup.inline_keyboard[1];
  await press(rating[4].callback_data);
  const userId = (await profile())!.userId;
  assert.equal((await store.listRatings(userId))[0]?.value, 5);

  sent.length = 0;
  await press("redisc");
  const card = sent.findLast((s) => s.method === "sendPhoto")!.params;
  assert.match(card.caption, /Still a favorite\?/);
  assert.match(card.reply_markup.inline_keyboard[0].at(-1).url, /%20lyrics$/);
  // It is rated like any other card.
  sent.length = 0;
  await press(card.reply_markup.inline_keyboard[1][1].callback_data);
  assert.equal((await store.listRatings(userId)).find((r) => r.value === 2)?.value, 2);
});

test("the bubble score screen asks for more liked songs first, and is reachable from What I learned", async () => {
  const { sent, say, press } = setup();
  await say("Googoosh");
  await say("/menu");
  await press("m:i");
  const data = sent.at(-1)!.params.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert.ok(data.includes("m:bub"));
  await press("m:bub");
  assert.match(String(sent.at(-1)!.params.text), /Rate at least 5 songs/);
  assert.deepEqual(sent.at(-1)!.params.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data), ["m:i"]);
});

test("collections list songs by group, and export sends the whole list as plain text", async () => {
  const { sent, say, press, store, profile } = setup();
  await say("Googoosh");
  const userId = (await profile())!.userId;
  await press("m:c");
  assert.match(String(sent.at(-1)!.params.text), /Your songs, sorted/);
  const data = () => sent.at(-1)!.params.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert.deepEqual(data(), ["m:cv:n", "m:cv:u", "m:cv:g", "m:m"]);
  await press("m:cv:n");
  assert.match(String(sent.at(-1)!.params.text), /Nothing here yet/);
  assert.deepEqual(data(), ["m:c"], "nothing to export yet");

  for (let n = 1; n <= 30; n++) {
    await store.saveRating(userId, { songId: `s${n}`, track: { artist: `Artist ${n}`, title: `Song ${n}`, tags: [], externalIds: {} }, value: 5, ratedAt: n, group: "proxy" });
  }
  await press("m:cv:n");
  assert.match(String(sent.at(-1)!.params.text), /1\. Artist 30 - Song 30/);
  assert.match(String(sent.at(-1)!.params.text), /and 5 more/);
  assert.deepEqual(data(), ["m:x:n", "m:c"]);

  sent.length = 0;
  await press("m:x:n");
  const lines = sent.filter((s) => s.method === "sendMessage").flatMap((s) => String(s.params.text).split("\n"));
  assert.equal(lines.length, 30, "every song, not just the ones shown");
  assert.equal(lines[0], "Artist 30 - Song 30");
  assert.ok(!sent.some((s) => s.method === "editMessageText"), "the screen stays as it was");

  // The same export also arrives as a .m3u playlist document, after the text.
  const document = sent.find((s) => s.method === "sendDocument")!;
  assert.ok(sent.indexOf(document) > sent.findLastIndex((s) => s.method === "sendMessage"));
  assert.match(document.params.document.name, /\.m3u$/);
  assert.match(String(document.params.caption), /30 songs as a playlist file \(\.m3u\)/);
  const m3u = await (document.params.document as Blob).text();
  assert.ok(m3u.startsWith("#EXTM3U\n#PLAYLIST:"));
  assert.equal(m3u.match(/^#EXTINF:/gm)?.length, 30);
  assert.match(m3u, /#EXTINF:-1,Artist 30 - Song 30\nhttps:\/\/www\.youtube\.com\/results\?search_query=Artist%2030%20Song%2030/);

  // The liked list has the same export, captioned in Persian for a Persian listener.
  await press("m:s:0");
  assert.ok(data().includes("m:x:s"));
  sent.length = 0;
  await press("m:x:s", false, "fa");
  const faDocument = sent.find((s) => s.method === "sendDocument")!;
  assert.match(String(faDocument.params.caption), /فایل فهرست پخش \(\.m3u\)/);
  assert.ok(sent.some((s) => s.method === "sendMessage"), "the plain text export is kept");
});

test("a .m3u playlist links Deezer when the id is known and searches YouTube otherwise", () => {
  const m3u = playlistM3u("شب\nمن", [
    { artist: "گوگوش", title: "من آمده‌ام", externalIds: { deezer: "42" } },
    { artist: "Ebi", title: "Shab\nZadeh", externalIds: {} },
  ]);
  assert.equal(
    m3u,
    "#EXTM3U\n#PLAYLIST:شب من\n" +
      "#EXTINF:-1,گوگوش - من آمده‌ام\nhttps://www.deezer.com/track/42\n" +
      "#EXTINF:-1,Ebi - Shab Zadeh\nhttps://www.youtube.com/results?search_query=Ebi%20Shab%20Zadeh\n",
  );
  assert.equal(playlistFilename("📁 فهرست من!"), "فهرست-من.m3u");
  assert.equal(playlistFilename("///"), "harmora-playlist.m3u");
});

test("a song can be marked as a guilty pleasure before or after rating, which only changes whether it trains taste", async () => {
  const { sent, say, press, store, profile } = setup();
  await say("Googoosh");
  await say("/suggest");
  const keys = (m: { params: { reply_markup: { inline_keyboard: { text: string; callback_data?: string }[][] } } }) =>
    m.params.reply_markup.inline_keyboard.flat();
  const guiltyKey = (m: unknown) => keys(m as never).find((b) => b.callback_data?.startsWith("g:"));
  const first = sent.findLast((s) => s.method === "sendPhoto")!;
  const button = guiltyKey(first)!;
  assert.ok(button);
  assert.doesNotMatch(button.text, /✓/);

  // Marked first: the rating that follows keeps the mark.
  await press(button.callback_data!);
  assert.match(guiltyKey(sent.at(-1)!)!.text, /✓/);
  await press(first.params.reply_markup.inline_keyboard[1][4].callback_data);
  const userId = (await profile())!.userId;
  const [rating] = await store.listRatings(userId);
  assert.equal(rating?.value, 5);
  assert.equal(rating?.guilty, true);

  // Back on that card, one tap takes the mark off.
  await press("p:0");
  assert.match(guiltyKey(sent.at(-1)!)!.text, /✓/);
  await press(button.callback_data!);
  assert.equal((await store.listRatings(userId))[0]?.guilty, undefined);
  assert.doesNotMatch(guiltyKey(sent.at(-1)!)!.text, /✓/);

  // And on again after rating.
  await press(button.callback_data!);
  assert.equal((await store.listRatings(userId))[0]?.guilty, true);
});

test("with enough ratings, a card shows the bot's star guess, then how close it was", async () => {
  const { sent, say, press, store, profile } = setup();
  await say("Googoosh");
  const userId = (await profile())!.userId;
  // Too early to guess: no line on the first card.
  await say("/suggest");
  assert.doesNotMatch(String(sent.findLast((s) => s.method === "sendPhoto")!.params.caption), /My guess/);

  for (let n = 1; n <= 8; n++) {
    const track = { artist: "Googoosh", title: `Old ${n}`, tags: [], externalIds: {} };
    await store.saveSongs(userId, [{ songId: `old-${n}`, track }]);
    await store.saveRating(userId, { songId: `old-${n}`, track, value: 5, ratedAt: n });
  }
  sent.length = 0;
  await say("/suggest");
  const card = sent.findLast((s) => s.method === "sendPhoto")!.params;
  assert.match(String(card.caption), /My guess: 5⭐/);

  sent.length = 0;
  await press(card.reply_markup.inline_keyboard[1][3].callback_data);
  // The rated song moves on; going back shows the comparison and the tally.
  await press("p:0");
  const caption = String(sent.at(-1)!.params.media.caption);
  assert.match(caption, /My guess: 5⭐ · you gave 4⭐ \(off by 1\)/);
  assert.match(caption, /Guesses within a star: 1\/1/);
});

test("the steering menu can switch the rating guesses off and on", async () => {
  const { sent, say, press, store, profile } = setup();
  await say("Googoosh");
  const userId = (await profile())!.userId;
  for (let n = 1; n <= 8; n++) {
    const track = { artist: "Googoosh", title: `Old ${n}`, tags: [], externalIds: {} };
    await store.saveSongs(userId, [{ songId: `old-${n}`, track }]);
    await store.saveRating(userId, { songId: `old-${n}`, track, value: 5, ratedAt: n });
  }
  await press("m:gs");
  assert.equal((await profile())!.hideGuesses, true);
  assert.match(JSON.stringify(sent.at(-1)!.params.reply_markup), /m:gs/);
  sent.length = 0;
  await say("/suggest");
  assert.doesNotMatch(String(sent.findLast((s) => s.method === "sendPhoto")!.params.caption), /My guess/);

  await press("m:gs");
  assert.notEqual((await profile())!.hideGuesses, true);
  sent.length = 0;
  await say("/suggest");
  assert.match(String(sent.findLast((s) => s.method === "sendPhoto")!.params.caption), /My guess: 5⭐/);
});

function autoPreviewBot(autoPreview: boolean, limit?: { lookups: number }, delay = 0) {
  const registry = new ProviderRegistry();
  registry.register({
    id: "previews",
    artistTopTracks: async (artist) =>
      [1, 2, 3].map((n) => ({ title: `${artist} song ${n}`, artist, tags: ["pop"], previewUrl: "https://prev.example/stale.mp3", externalIds: {} })),
    previewUrl: async () => {
      if (limit) limit.lookups++;
      return "https://prev.example/fresh.mp3";
    },
  });
  const sent: Record<string, any>[] = [];
  const store = new InMemoryUserStore();
  let messageId = 0;
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, ...params });
      return { message_id: ++messageId };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
    autoPreview,
    autoPreviewDelayMs: delay,
  });
  let id = 0;
  const say = (text: string) => dispatch({ update_id: ++id, message: { message_id: id, from: { id: 7 }, chat: { id: 7, type: "private" }, text } });
  const press = (data: string, message_id: number) =>
    dispatch({ update_id: ++id, callback_query: { id: `cb${id}`, from: { id: 7 }, data, message: { message_id, chat: { id: 7, type: "private" } } } });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  const audio = () => sent.filter((s) => s.method === "sendAudio");
  // Every call that reaches the chat hands out the next message id, in order.
  const idOf = (call: Record<string, any>) => sent.indexOf(call) + 1;
  const deleted = () => sent.filter((s) => s.method === "deleteMessage").map((s) => s.message_id);
  return { say, press, settle, audio, idOf, deleted, sent };
}

test("auto preview plays each song under its card, and takes it away when the card moves on or the song is rated", async () => {
  const bot = autoPreviewBot(true);
  await bot.say("Googoosh");
  await bot.say("/suggest");
  await bot.settle();
  const card = bot.sent.findLast((s) => s.method === "sendPhoto")!;
  const cardId = bot.idOf(card);
  const first = bot.audio();
  assert.equal(first.length, 1);
  assert.equal(first[0]!.audio, "https://prev.example/fresh.mp3");
  assert.equal(first[0]!.chat_id, 7);
  assert.match(first[0]!.title, /Googoosh song/);
  const firstId = bot.idOf(first[0]!);

  // Moving on replaces it.
  await bot.press("p:1", cardId);
  await bot.settle();
  assert.ok(bot.deleted().includes(firstId));
  assert.equal(bot.audio().length, 2);
  const secondId = bot.idOf(bot.audio()[1]!);

  // Rating the last song takes its audio away and starts nothing new.
  const songId = bot.sent.findLast((s) => s.method === "editMessageMedia")!.reply_markup.inline_keyboard[1][4].callback_data;
  await bot.press(songId, cardId);
  await bot.settle();
  assert.ok(bot.deleted().includes(secondId));
  assert.equal(bot.audio().length, 2);
});

test("auto preview is off unless asked for, and flipping quickly fetches only for the song the card rests on", async () => {
  const off = autoPreviewBot(false);
  await off.say("Googoosh");
  await off.say("/suggest");
  await off.settle();
  assert.equal(off.audio().length, 0);

  const counter = { lookups: 0 };
  const bot = autoPreviewBot(true, counter, 60);
  await bot.say("Googoosh");
  await bot.say("/suggest");
  const cardId = bot.idOf(bot.sent.findLast((s) => s.method === "sendPhoto")!);
  // Flip away and back before the delay is up: nothing was fetched for the song passed over.
  await bot.press("p:1", cardId);
  await bot.press("p:0", cardId);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(counter.lookups, 1);
  assert.equal(bot.audio().length, 1);
  assert.match(bot.audio()[0]!.title, /song 1$/);
});

test("auto preview: a tapped Preview replaces the card's audio instead of adding one, and goes when the card moves on", async () => {
  const bot = autoPreviewBot(true);
  await bot.say("Googoosh");
  await bot.say("/suggest");
  await bot.settle();
  const card = bot.sent.findLast((s) => s.method === "sendPhoto")!;
  const cardId = bot.idOf(card);
  const autoId = bot.idOf(bot.audio()[0]!);
  const previewButton = card.reply_markup.inline_keyboard[0][0].callback_data;
  await bot.press(previewButton, cardId);
  await bot.settle();
  assert.equal(bot.audio().length, 2);
  const tappedId = bot.idOf(bot.audio()[1]!);
  assert.ok(bot.deleted().includes(autoId));
  assert.ok(!bot.deleted().includes(tappedId));

  await bot.press("p:1", cardId);
  await bot.settle();
  assert.ok(bot.deleted().includes(tappedId));
});

test("auto preview: starting a new card takes the audio under the old one away", async () => {
  const bot = autoPreviewBot(true);
  await bot.say("Googoosh");
  await bot.say("/suggest");
  await bot.settle();
  const firstAudio = bot.idOf(bot.audio()[0]!);
  await bot.say("/suggest");
  await bot.settle();
  assert.ok(bot.deleted().includes(firstAudio));
});

test("guess the song plays an unnamed clip, scores a streak and survives a second tap", async () => {
  const sent: { method: string; params: Record<string, any> }[] = [];
  const registry = new ProviderRegistry();
  registry.register({
    ...provider,
    artistTopTracks: async (artist) => [
      { title: `${artist} hit`, artist, tags: [], externalIds: {}, previewUrl: "https://p/x.mp3" },
    ],
    similarArtists: async () =>
      ["Ebi", "Dariush", "Moein", "Hayedeh", "Mahasti"].map((name) => ({ name, tags: [], externalIds: {} })),
    previewUrl: async () => "https://p/fresh.mp3",
  });
  const store = new InMemoryUserStore();
  let nextId = 100;
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: nextId++ };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  let id = 0;
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  const say = (text: string) => dispatch({ update_id: ++id, message: { message_id: id, from, chat, text } });
  const press = (data: string) =>
    dispatch({ update_id: ++id, callback_query: { id: "cb", from, data, message: { message_id: quiz.messageId, chat } } });
  await say("Googoosh");
  let quiz: any;
  const load = async () => (quiz = await store.getSession((await store.findUserByAccount("telegram", "7"))!, "song-quiz"));

  sent.length = 0;
  await say("/guess");
  await load();
  const audio = sent.find((s) => s.method === "sendAudio")!;
  assert.equal(audio.params.performer, "???");
  const question = sent.findLast((s) => s.method === "editMessageText")!;
  const rows = question.params.reply_markup.inline_keyboard;
  assert.equal(rows.length, 5);
  assert.equal(quiz.options.length, 4);

  const right = quiz.options.indexOf(quiz.answer);
  await press(`ga:1:${right}`);
  await press(`ga:1:${(right + 1) % 4}`);
  await load();
  assert.deepEqual([quiz.streak, quiz.best], [1, 1]);
  assert.match(sent.findLast((s) => s.method === "editMessageText")!.params.text, /Correct/);

  sent.length = 0;
  await press("gn:1");
  await load();
  assert.equal(quiz.round, 2);
  assert.ok(sent.some((s) => s.method === "deleteMessage"));
  await press(`ga:2:${(quiz.options.indexOf(quiz.answer) + 1) % 4}`);
  await load();
  assert.deepEqual([quiz.streak, quiz.best], [0, 1]);

  await press("gx:2");
  await press("gn:2");
  assert.match(sent.at(-1)!.params.text, /game is over/);
  // Nothing was rated.
  assert.equal((await store.listRatings((await store.findUserByAccount("telegram", "7"))!)).length, 0);
});

test("a listener makes a list from a card, sees it in the menu and empties it", async () => {
  const { sent, say, press, store, profile } = setup();
  await say("Googoosh");
  await say("/suggest");
  const buttons = () => sent.at(-1)!.params.reply_markup.inline_keyboard.flat();
  const add = sent
    .findLast((s) => s.method === "sendPhoto")!
    .params.reply_markup.inline_keyboard.flat()
    .find((b: any) => b.callback_data?.startsWith("lp:")).callback_data;
  await press(add);
  await press(buttons().at(-1).callback_data);
  await say("Road trip");
  assert.match(String(sent.at(-1)!.params.text), /Added to 📁 Road trip/);

  await press("m:u");
  assert.equal(buttons()[0].text, "Road trip (1)");
  await press(buttons()[0].callback_data);
  const remove = buttons()[0].callback_data;
  assert.ok(Buffer.byteLength(remove) <= 64);
  await press(remove);
  const userId = (await profile())!.userId;
  const lists = (await store.getSession(userId, "user-lists")) as { id: string; songs: unknown[] }[];
  assert.equal(lists[0]!.songs.length, 0);
  await press(`m:udy:${lists[0]!.id}`);
  assert.deepEqual(await store.getSession(userId, "user-lists"), []);
});

test("an occasion deck opens from the mood menu, even for a new listener", async () => {
  const { sent, press } = setup();
  await press("m:oc");
  assert.equal(sent.at(-1)!.params.reply_markup.inline_keyboard[0][0].callback_data, "oc:yalda");
  sent.length = 0;
  await press("oc:yalda");
  assert.ok(sent.some((s) => s.method !== "answerCallbackQuery"));
});

test("a plain-text mood request deals a mood batch, while an artist name is still saved as a favorite", async () => {
  const { sent, say, profile } = setup();
  await say("Coldplay");
  assert.deepEqual((await profile())?.favoriteArtists, ["Coldplay"]);
  sent.length = 0;
  await say("something sad");
  assert.ok(sent.some((s) => s.method !== "answerCallbackQuery"));
  assert.deepEqual((await profile())?.favoriteArtists, ["Coldplay"]);
  sent.length = 0;
  await say("یه آهنگ آرام میخوام", "fa");
  assert.ok(sent.some((s) => s.method !== "answerCallbackQuery"));
  assert.deepEqual((await profile())?.favoriteArtists, ["Coldplay"]);
  await say("Sad Cafe");
  assert.deepEqual((await profile())?.favoriteArtists, ["Coldplay", "Sad Cafe"]);
});

test("friends pair only after the invited one agrees, then blend, and deleting removes them", async () => {
  const sent: { method: string; params: Record<string, any> }[] = [];
  const registry = new ProviderRegistry();
  registry.register(provider);
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return method === "getMe" ? { username: "TestBot" } : { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  let id = 0;
  const say = (who: number, text: string) =>
    dispatch({
      update_id: ++id,
      message: { message_id: id, from: { id: who, first_name: `U${who}` }, chat: { id: who, type: "private" }, text },
    });
  const press = (who: number, data: string) =>
    dispatch({
      update_id: ++id,
      callback_query: { id: "cb", from: { id: who, first_name: `U${who}` }, data, message: { message_id: 100, chat: { id: who, type: "private" } } },
    });
  const userId = async (who: number) => (await store.findUserByAccount("telegram", String(who)))!;
  const friendsOf = async (who: number) => ((await store.getSession(await userId(who), "friends")) ?? []) as unknown[];
  await say(1, "Googoosh, Ebi");
  await say(2, "Ebi, Dariush");

  await press(1, "fi");
  const payload = /t\.me\/TestBot\?start=(\S+)/.exec(String(sent.at(-1)!.params.text))![1]!;
  assert.ok(payload.length <= 64);
  sent.length = 0;
  await say(2, `/start ${payload}`);
  const agree = sent.at(-1)!.params.reply_markup.inline_keyboard[0][0].callback_data;
  assert.ok(Buffer.byteLength(agree) <= 64);
  assert.equal((await friendsOf(1)).length, 0);

  sent.length = 0;
  await press(2, agree);
  assert.deepEqual(sent.filter((s) => s.method === "sendMessage").map((s) => s.params.chat_id), [2, 1]);
  assert.match(String(sent.at(-1)!.params.text), /U2: 50% match\nShared artists: Ebi/);

  sent.length = 0;
  await press(1, `bl:${await userId(2)}`);
  const card = sent.find((s) => s.method === "sendPhoto")!;
  assert.match(card.params.caption, /both like|side/);

  // A gift reaches the friend as a button only; its songs come from their own artists when opened.
  sent.length = 0;
  await press(1, `gs:${await userId(2)}`);
  const choices = sent.at(-1)!.params.reply_markup.inline_keyboard.map((row: any) => row[0].callback_data);
  assert.deepEqual(choices, [`gg:${await userId(2)}`, `gt:${await userId(2)}`, `gm:${await userId(2)}`]);
  sent.length = 0;
  await press(1, choices[1]!);
  assert.deepEqual(sent.filter((s) => s.method === "sendMessage").map((s) => s.params.chat_id), [2, 1]);
  assert.ok(!sent.some((s) => s.method === "sendPhoto"));
  const open = sent.find((s) => s.method === "sendMessage")!.params.reply_markup.inline_keyboard[0][0].callback_data;
  assert.equal(open, `gf:${await userId(1)}`);
  sent.length = 0;
  await press(2, open);
  const gift = sent.find((s) => s.method === "sendPhoto")!;
  assert.equal(gift.params.chat_id, 2);
  assert.match(gift.params.caption, /A gift/);

  sent.length = 0;
  await press(1, `gm:${await userId(2)}`);
  assert.deepEqual(sent.filter((s) => s.method === "sendMessage").map((s) => s.params.chat_id), [1]);
  assert.match(String(sent.at(-1)!.params.text), /already sent/);

  // The sender's own taste, once a day has passed.
  await store.saveSession(await userId(1), "gifts-sent", {});
  sent.length = 0;
  await press(1, choices[0]!);
  const own = sent.find((s) => s.method === "sendMessage")!.params.reply_markup.inline_keyboard[0][0].callback_data;
  assert.equal(own, `gv:${await userId(1)}`);
  sent.length = 0;
  await press(2, own);
  assert.match(sent.find((s) => s.method === "sendPhoto")!.params.caption, /your friend's taste/);

  // The other way round, a mixed gift opens as a blend of both.
  sent.length = 0;
  await press(2, `gm:${await userId(1)}`);
  const mixed = sent.find((s) => s.method === "sendMessage")!.params;
  assert.match(mixed.text, /both your tastes/);
  assert.equal(mixed.reply_markup.inline_keyboard[0][0].callback_data, `bl:${await userId(2)}`);

  await say(2, "/delete");
  assert.equal((await friendsOf(1)).length, 0);
});

test("inline mode shares liked songs, and searches what was typed last", async () => {
  const sent: Record<string, any>[] = [];
  const registry = new ProviderRegistry();
  registry.register({
    ...provider,
    search: async (query) => [{ title: `${query} <song>`, artist: "Ebi", tags: [], externalIds: { deezer: "5" } }],
  });
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (_method, params = {}) => void sent.push(params),
    engine: new RecommendationEngine({ registry, store }),
    store,
    inlineDelayMs: 5,
  });
  const ask = (id: string, query: string) =>
    dispatch({ update_id: 1, inline_query: { id, from: { id: 7 }, query } });
  await ask("a", "");
  assert.deepEqual(sent[0]?.results, []);
  await Promise.all([ask("b", "sha"), ask("c", "shab")]);
  assert.equal(sent.length, 2);
  assert.equal(sent[1]?.inline_query_id, "c");
  assert.match(sent[1]?.results[0].input_message_content.message_text, /shab &lt;song&gt;/);
  assert.equal(sent[1]?.results[0].reply_markup.inline_keyboard[0][0].url, "https://www.deezer.com/track/5");
});

test("/wrapped waits for enough ratings, then uploads a picture of the month", async () => {
  const { sent, say, press, texts, store } = setup();
  await say("/wrapped");
  assert.match(texts().at(-1)!, /at least 5 songs/);

  const userId = (await store.findUserByAccount("telegram", "7"))!;
  for (let i = 0; i < 5; i++) {
    const track = { title: `Song <${i}> & co`, artist: i < 3 ? "گوگوش" : "Ebi", tags: ["persian pop"], externalIds: {} };
    await store.saveRating(userId, { songId: `s${i}`, track, value: 5, ratedAt: Date.now() });
  }
  sent.length = 0;
  await press("m:wr");
  const photo = sent.find((s) => s.method === "sendPhoto")!;
  const bytes = new Uint8Array(await (photo.params.photo as Blob).arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test("a file parameter is uploaded as a form", async () => {
  let body: unknown;
  const api = createTelegramApi("token", "https://example.test", async (_url, init) => {
    body = init?.body;
    return new Response(JSON.stringify({ ok: true, result: true }));
  });
  await api("sendPhoto", { chat_id: 7, photo: new Blob(["x"]), reply_markup: { inline_keyboard: [] } });
  assert.ok(body instanceof FormData);
  assert.equal(body.get("chat_id"), "7");
  assert.equal(body.get("reply_markup"), '{"inline_keyboard":[]}');
});

test("a card lists other versions of its song, covers apart from same titles", async () => {
  const sent: { method: string; params: Record<string, any> }[] = [];
  const registry = new ProviderRegistry();
  registry.register({
    ...provider,
    similarArtists: async () => [],
    trackVersions: async (track) => [
      { track: { title: track.title, artist: "Maybe", tags: [], externalIds: { deezer: "5" } }, confirmed: false },
      { track: { title: track.title, artist: "<Cover>", tags: [], externalIds: {} }, confirmed: true },
    ],
  });
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  await dispatch({ update_id: 1, message: { message_id: 1, from, chat, text: "/artist Kaveh" } });
  const card = sent.find((s) => s.method === "sendPhoto")!.params;
  const button = card.reply_markup.inline_keyboard.flat().find((b: any) => b.callback_data?.startsWith("tv:"));
  sent.length = 0;
  await dispatch({ update_id: 2, callback_query: { id: "cb", from, data: button.callback_data, message: { message_id: 100, chat, photo: [{}] } } });
  const text = String(sent.find((s) => s.method === "sendMessage")!.params.text);
  assert.match(text, /Covers[\s\S]*&lt;Cover&gt;[\s\S]*Same title[\s\S]*deezer\.com\/track\/5">Maybe/);
});

/** A card on screen for one song, with the bot's messages recorded after it. */
async function lyricsCard(options: {
  lyrics: { text: string; instrumental: boolean } | undefined | "fail";
}) {
  const sent: { method: string; params: Record<string, any> }[] = [];
  const registry = new ProviderRegistry();
  registry.register({
    ...provider,
    similarArtists: async () => [],
    lyrics: async () => {
      if (options.lyrics === "fail") throw new Error("down");
      return options.lyrics;
    },
  });
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  const from = { id: 7 };
  const chat = { id: 7, type: "private" };
  await dispatch({ update_id: 1, message: { message_id: 1, from, chat, text: "/artist Kaveh" } });
  const card = sent.find((s) => s.method === "sendPhoto")!.params;
  const button = card.reply_markup.inline_keyboard.flat().find((b: any) => b.callback_data?.startsWith("ly:"));
  sent.length = 0;
  await dispatch({ update_id: 2, callback_query: { id: "cb", from, data: button.callback_data, message: { message_id: 100, chat, photo: [{}] } } });
  return sent.filter((s) => s.method === "sendMessage").map((s) => s.params);
}

/** The Google Translate address behind the button under a message, if there is one. */
const googleLink = (message: Record<string, any> | undefined): string | undefined =>
  message?.reply_markup?.inline_keyboard?.[0]?.[0]?.url;

test("the lyrics button shows Persian lyrics, then Latin letters with a Google Translate button", async () => {
  const messages = await lyricsCard({ lyrics: { text: "دل\nدوست", instrumental: false } });
  assert.equal(messages.length, 2);
  assert.match(String(messages[0]!.text), /دل\nدوست/);
  assert.equal(messages[0]!.reply_markup, undefined);
  assert.match(String(messages[1]!.text), /Sing along[\s\S]*del\ndust/);
  assert.equal(googleLink(messages[1]), `https://translate.google.com/?sl=auto&tl=en&op=translate&text=${encodeURIComponent("دل\nدوست")}`);
});

test("lyrics in Latin letters are shown as they are, with the button under them", async () => {
  const messages = await lyricsCard({ lyrics: { text: "la <la>", instrumental: false } });
  assert.equal(messages.length, 1);
  assert.match(String(messages[0]!.text), /la &lt;la&gt;/);
  assert.equal(googleLink(messages[0]), `https://translate.google.com/?sl=auto&tl=en&op=translate&text=${encodeURIComponent("la <la>")}`);
});

test("missing lyrics and a failing source get different answers", async () => {
  assert.match(String((await lyricsCard({ lyrics: undefined }))[0]!.text), /couldn't find the lyrics/);
  assert.match(String((await lyricsCard({ lyrics: "fail" }))[0]!.text), /look up the lyrics just now/);
  assert.match(String((await lyricsCard({ lyrics: { text: "", instrumental: true } }))[0]!.text), /instrumental/);
});

/** What the bot says back to one typed message. */
async function pasteLine(text: string) {
  const sent: { method: string; params: Record<string, any> }[] = [];
  const registry = new ProviderRegistry();
  registry.register(provider);
  const store = new InMemoryUserStore();
  const dispatch = createBot({
    api: async (method, params = {}) => {
      sent.push({ method, params });
      return { message_id: 100 };
    },
    engine: new RecommendationEngine({ registry, store, random: () => 0 }),
    store,
    log: () => {},
  });
  await dispatch({ update_id: 1, message: { message_id: 1, from: { id: 7 }, chat: { id: 7, type: "private" }, text } });
  return sent.filter((s) => s.method === "sendMessage").map((s) => s.params);
}

test("/translate with a Persian line gives Latin letters and a Google Translate button", async () => {
  const messages = await pasteLine("/translate دل دوست");
  assert.equal(messages.length, 1);
  assert.match(String(messages[0]!.text), /Sing along/);
  assert.doesNotMatch(String(messages[0]!.text), /[؀-ۿ]/);
  assert.equal(googleLink(messages[0]), `https://translate.google.com/?sl=auto&tl=en&op=translate&text=${encodeURIComponent("دل دوست")}`);
});

test("/translate without a line explains how to use it", async () => {
  const messages = await pasteLine("/translate");
  assert.equal(messages.length, 1);
  assert.match(String(messages[0]!.text), /Send \/translate and a line/);
  assert.equal(googleLink(messages[0]), undefined);
});

test("/translate on a Latin line offers the Google Translate button", async () => {
  const messages = await pasteLine("/translate salam");
  assert.equal(messages.length, 1);
  assert.match(String(messages[0]!.text), /Google Translate/);
  assert.equal(googleLink(messages[0]), "https://translate.google.com/?sl=auto&tl=en&op=translate&text=salam");
});
