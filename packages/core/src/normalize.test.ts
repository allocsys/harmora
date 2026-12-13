import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeText, trackKey } from "./index.ts";

test("unifies Arabic and Persian yeh and kaf", () => {
  // "کیان" typed with Arabic kaf + Arabic yeh vs Persian kaf (keheh) + Persian yeh
  assert.equal(normalizeText("\u0643\u064A\u0627\u0646"), normalizeText("\u06A9\u06CC\u0627\u0646"));
  // alef maksura is the other common stand-in for yeh
  assert.equal(normalizeText("\u0645\u0648\u0633\u0649"), normalizeText("\u0645\u0648\u0633\u06CC"));
});

test("treats ZWNJ (half-space) like a space", () => {
  assert.equal(normalizeText("\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645"), normalizeText("\u0645\u06CC \u062E\u0648\u0627\u0647\u0645"));
});

test("strips harakat, tatweel and bidi controls", () => {
  assert.equal(normalizeText("\u0633\u064E\u0644\u0640\u0627\u0645"), normalizeText("\u0633\u0644\u0627\u0645"));
  assert.equal(normalizeText("\u200Fسلام\u200E"), normalizeText("سلام"));
});

test("maps Persian and Arabic-Indic digits to ASCII", () => {
  assert.equal(normalizeText("\u06F1\u06F2\u06F3"), "123");
  assert.equal(normalizeText("\u0661\u0662\u0663"), "123");
  assert.equal(normalizeText("Track \u06F0\u06F9"), "track 09");
});

test("keeps distinct Persian titles and Latin diacritics apart", () => {
  assert.notEqual(normalizeText("گل"), normalizeText("گلی"));
  assert.notEqual(normalizeText("café"), normalizeText("cafe"));
});

test("trackKey matches the same Persian song typed with different yeh/kaf", () => {
  const a = trackKey({ artist: "\u06A9\u06CC\u0627\u0646", title: "\u0645\u06CC\u200C\u0631\u0645" });
  const b = trackKey({ artist: "\u0643\u064A\u0627\u0646", title: "\u0645\u064A \u0631\u0645" });
  assert.equal(a, b);
});

test("workTitle drops version marks but keeps real parts of a title", async () => {
  const { workTitle, isVersion } = await import("./index.ts");
  for (const title of [
    "Sorrow (Remix 2019)",
    "Sorrow - 2011 Remastered Version",
    "Sorrow (Live at Wembley)",
    "Sorrow [Radio Edit]",
    "Sorrow (Acoustic)",
    "Sorrow (feat. Someone)",
    "SORROW - Live",
  ]) {
    assert.equal(workTitle(title), "sorrow", title);
    assert.ok(isVersion(title), title);
  }
  assert.ok(!isVersion("Sorrow"));
  assert.equal(workTitle("(I Can't Get No) Satisfaction"), "(i can't get no) satisfaction");
  assert.equal(workTitle("Dance With Me (Pt. 2)"), "dance with me (pt. 2)");
  assert.notEqual(workTitle("Song Part 2"), workTitle("Song"));
  assert.equal(workTitle("زنده"), "زنده");
  assert.equal(workTitle("می‌رم (اجرای زنده)"), workTitle("می‌رم"));
  assert.equal(workTitle("(Remix)"), "(remix)");
});
