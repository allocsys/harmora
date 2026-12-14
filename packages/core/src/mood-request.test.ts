import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMoodRequest } from "./index.ts";

test("reads mood requests in English and Persian", () => {
  const cases: [string, string][] = [
    ["something sad", "sad"],
    ["play something chill please", "calm"],
    ["I want upbeat music", "happy"],
    ["music for the gym", "energetic"],
    ["songs for studying", "focus"],
    ["یه آهنگ غمگین میخوام", "sad"],
    ["آهنگ آرام", "calm"],
    ["اهنگ عاشقانه برام بزن", "romantic"],
    ["حالم خوب نیست، غمگین", "sad"],
  ];
  for (const [text, mood] of cases) assert.equal(parseMoodRequest(text), mood, text);
});

test("leaves artist names and unclear messages alone", () => {
  const cases = [
    "Sad Cafe",
    "Love",
    "Happy",
    "Calm Jazz Trio, Coldplay",
    "something sad but also happy",
    "give me a very long sentence that goes on about many unrelated things and sad",
    "",
  ];
  for (const text of cases) assert.equal(parseMoodRequest(text), undefined, text);
});
