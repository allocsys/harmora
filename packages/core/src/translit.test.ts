import assert from "node:assert/strict";
import { test } from "node:test";
import { hasPersianScript, romanizePersian } from "./translit.ts";

test("common words come out readable", () => {
  assert.equal(romanizePersian("دل"), "del");
  assert.equal(romanizePersian("خانه"), "khane");
  assert.equal(romanizePersian("دوست"), "dust");
  assert.equal(romanizePersian("من"), "men");
});

test("short vowel marks are used when written", () => {
  assert.equal(romanizePersian("دِل"), "del");
  assert.equal(romanizePersian("مَن"), "man");
});

test("Latin text, spacing and line breaks stay as they are", () => {
  assert.equal(romanizePersian("hello دل\nbye"), "hello del\nbye");
});

test("digits and Persian punctuation are converted", () => {
  assert.equal(romanizePersian("۱۲۳، ؟"), "123, ?");
});

test("hasPersianScript tells scripts apart", () => {
  assert.equal(hasPersianScript("دل"), true);
  assert.equal(hasPersianScript("heart"), false);
});
