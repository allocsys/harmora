import assert from "node:assert/strict";
import { test } from "node:test";
import { googleTranslateUrl, pieces } from "./translate.ts";

test("pieces cut at line breaks and keep every line", () => {
  assert.deepEqual(pieces("aa\nbb\ncc", 5), ["aa\nbb", "cc"]);
  assert.deepEqual(pieces("aa\n\nbb", 10), ["aa\n\nbb"]);
});

test("a line longer than the limit is cut", () => {
  assert.deepEqual(pieces("abcdefg", 3), ["abc", "def", "g"]);
});

test("the Google Translate address carries the text and the target language", () => {
  assert.equal(
    googleTranslateUrl("hello world", "fa"),
    "https://translate.google.com/?sl=auto&tl=fa&op=translate&text=hello%20world",
  );
  assert.equal(new URL(googleTranslateUrl("دل\nدوست", "en")!).searchParams.get("text"), "دل\nدوست");
});

test("there is no address for blank text", () => {
  assert.equal(googleTranslateUrl("  \n ", "en"), undefined);
});

test("a long text is cut at a line break to keep the address short", () => {
  const lines = Array.from({ length: 200 }, (_, i) => `line number ${i}`);
  const url = googleTranslateUrl(lines.join("\n"), "en")!;
  assert.ok(url.length <= 2000, String(url.length));
  const kept = new URL(url).searchParams.get("text")!.split("\n");
  assert.ok(kept.length > 1 && kept.length < 200);
  assert.deepEqual(kept, lines.slice(0, kept.length));
});

test("one very long line is cut without splitting a character", () => {
  const url = googleTranslateUrl("😀".repeat(1000), "en")!;
  assert.ok(url.length <= 2000, String(url.length));
  assert.match(new URL(url).searchParams.get("text")!, /^😀+$/u);
});
