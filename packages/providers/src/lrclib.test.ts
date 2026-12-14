import assert from "node:assert/strict";
import { test } from "node:test";
import { LrclibError, createLrclibProvider } from "./index.ts";

type Answer = { status?: number; body?: unknown };

/** Answers by path; records every request. */
function make(routes: Record<string, Answer>) {
  const calls: URL[] = [];
  const fake = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push(url);
    const answer = routes[url.pathname] ?? { status: 404 };
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), { status: answer.status ?? 200 });
  };
  const provider = createLrclibProvider({ userAgent: "Test/1", fetch: fake as typeof fetch });
  return { provider, calls };
}

const ask = { title: "Song", artist: "Singer" };

test("an exact hit gives plain text with normalized line breaks", async () => {
  const { provider, calls } = make({ "/api/get": { body: { plainLyrics: "one\r\ntwo\r\n", instrumental: false } } });
  assert.deepEqual(await provider.lyrics?.(ask), { text: "one\ntwo", instrumental: false });
  assert.equal(calls[0]?.searchParams.get("track_name"), "Song");
  assert.equal(calls[0]?.searchParams.get("artist_name"), "Singer");
});

test("an instrumental has no text", async () => {
  const { provider } = make({ "/api/get": { body: { plainLyrics: null, instrumental: true } } });
  assert.deepEqual(await provider.lyrics?.(ask), { text: "", instrumental: true });
});

test("a miss falls back to search and only takes the same artist", async () => {
  const { provider } = make({
    "/api/search": {
      body: [
        { artistName: "Someone Else", plainLyrics: "wrong" },
        { artistName: "singer", plainLyrics: "right" },
      ],
    },
  });
  assert.deepEqual(await provider.lyrics?.(ask), { text: "right", instrumental: false });
});

test("nothing found is undefined, not an error", async () => {
  const { provider } = make({});
  assert.equal(await provider.lyrics?.(ask), undefined);
});

test("a server error is thrown so the caller can say it failed", async () => {
  const { provider } = make({ "/api/get": { status: 500 } });
  await assert.rejects(() => provider.lyrics?.(ask) ?? Promise.resolve(), LrclibError);
});

test("an empty title or artist asks nothing", async () => {
  const { provider, calls } = make({});
  assert.equal(await provider.lyrics?.({ title: " ", artist: "Singer" }), undefined);
  assert.equal(calls.length, 0);
});
