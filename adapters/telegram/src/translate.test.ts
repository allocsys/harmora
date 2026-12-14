import assert from "node:assert/strict";
import { test } from "node:test";
import { createLibreTranslate, pieces } from "./translate.ts";

test("pieces cut at line breaks and keep every line", () => {
  assert.deepEqual(pieces("aa\nbb\ncc", 5), ["aa\nbb", "cc"]);
  assert.deepEqual(pieces("aa\n\nbb", 10), ["aa\n\nbb"]);
});

test("a line longer than the limit is cut", () => {
  assert.deepEqual(pieces("abcdefg", 3), ["abc", "def", "g"]);
});

test("the translator posts each piece and joins the answers", async () => {
  const bodies: Record<string, unknown>[] = [];
  const fake = async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, string>;
    bodies.push(body);
    return new Response(JSON.stringify({ translatedText: `<${body.q}>` }));
  };
  const translate = createLibreTranslate({ url: "https://t.example/", apiKey: "k", fetch: fake as typeof fetch });
  assert.equal(await translate("hello", "fa"), "<hello>");
  assert.deepEqual(bodies[0], { q: "hello", source: "auto", target: "fa", format: "text", api_key: "k" });
  assert.equal(await translate("   ", "fa"), undefined);
});

test("a failing service throws so the caller can say so", async () => {
  const fake = async () => new Response("no", { status: 500 });
  const translate = createLibreTranslate({ url: "https://t.example", fetch: fake as typeof fetch });
  await assert.rejects(() => translate("hello", "en"), /HTTP 500/);
});
