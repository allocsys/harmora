import assert from "node:assert/strict";
import { test } from "node:test";
import { WEIGHTS, evaluateScoring, tuneWeights } from "./index.ts";
import type { EvaluationUser, RatingValue, StoredRating, UserProfile, Weights } from "./index.ts";

const profile = (extra: Partial<UserProfile> = {}): UserProfile => ({
  userId: "u",
  languages: [],
  favoriteArtists: [],
  favoriteTracks: [],
  avoidArtists: [],
  ...extra,
});

const rating = (
  n: number,
  artist: string,
  value: RatingValue,
  extra: Partial<StoredRating> & { year?: number; tags?: string[] } = {},
): StoredRating => {
  const { year, tags, ...rest } = extra;
  return {
    songId: `s${n}`,
    track: { artist, title: `song ${n}`, tags: tags ?? [], externalIds: {}, ...(year !== undefined ? { year } : {}) },
    value,
    ratedAt: n,
    ...rest,
  };
};

/** Alternating liked and disliked artists, so what was learned from earlier ratings predicts later ones. */
const twoArtists = (count: number): StoredRating[] =>
  Array.from({ length: count }, (_, n) => (n % 2 === 0 ? rating(n, "Loved", 5) : rating(n, "Hated", 1)));

test("ratings are predicted from the ratings before them", () => {
  const report = evaluateScoring([{ profile: profile(), ratings: twoArtists(12) }]);
  // The first 5 only make history, so 7 are predicted.
  assert.equal(report.predictions, 7);
  assert.equal(report.users, 1);
  assert.equal(report.auc, 1);
  // Ratings of only two values tie a lot, which keeps a perfect ordering below 1.
  assert.ok((report.correlation ?? 0) > 0.8);
});

test("the order of the input does not matter", () => {
  const ratings = twoArtists(12);
  const a = evaluateScoring([{ profile: profile(), ratings }]);
  const b = evaluateScoring([{ profile: profile(), ratings: [...ratings].reverse() }]);
  assert.deepEqual(a, b);
});

test("a rating marked only-this-song is not predicted, and minHistory is respected", () => {
  const ratings = twoArtists(12).map((r) => (r.songId === "s8" ? { ...r, onlySong: true } : r));
  assert.equal(evaluateScoring([{ profile: profile(), ratings }]).predictions, 6);
  assert.equal(evaluateScoring([{ profile: profile(), ratings }], { minHistory: 10 }).predictions, 2);
});

test("weights can be swapped: with no taste weights, scores tie and the result is a coin flip", () => {
  const flat: Weights = { ...WEIGHTS, artist: 0, tag: 0, country: 0, language: 0, era: 0, decade: 0 };
  const report = evaluateScoring([{ profile: profile(), ratings: twoArtists(12) }], { weights: flat });
  assert.equal(report.auc, 0.5);
});

test("results are broken down by how the song was suggested", () => {
  const ratings = twoArtists(14).map((r, i) => (i % 4 < 2 ? { ...r, group: "proxy" as const } : r));
  const report = evaluateScoring([{ profile: profile(), ratings }]);
  assert.deepEqual(Object.keys(report.byGroup).sort(), ["proxy", "unknown"]);
  assert.equal(report.byGroup.proxy!.predictions + report.byGroup.unknown!.predictions, report.predictions);
});

test("a listener with nothing to compare gives no AUC, and no history gives no predictions", () => {
  const onlyLikes = twoArtists(12).map((r) => ({ ...r, value: 5 as const }));
  assert.equal(evaluateScoring([{ profile: profile(), ratings: onlyLikes }]).auc, undefined);
  const empty = evaluateScoring([{ profile: profile(), ratings: [] }]);
  assert.equal(empty.predictions, 0);
  assert.equal(empty.users, 0);
});

test("a range predicts only that slice, still using everything before it as history", () => {
  const all = evaluateScoring([{ profile: profile(), ratings: twoArtists(20) }]);
  const late = evaluateScoring([{ profile: profile(), ratings: twoArtists(20) }], { range: { from: 0.5, to: 1 } });
  assert.equal(all.predictions, 15);
  assert.equal(late.predictions, 10);
  assert.equal(late.auc, 1);
});

/** A listener whose picked decade is the one they dislike, so the decade bonus misleads. */
function misled(): EvaluationUser {
  const ratings = Array.from({ length: 60 }, (_, n) =>
    n % 2 === 0 ? rating(n, `Old ${n}`, 5, { year: 1985 }) : rating(n, `New ${n}`, 1, { year: 2005 }),
  );
  return { profile: profile({ decades: [2000] }), ratings };
}

test("tuning finds a weight that hurts, and only adopts it when the later ratings agree", () => {
  const result = tuneWeights([misled()], { currentYear: 2026, minChecked: 5 });
  assert.deepEqual(result.changes, [{ weight: "decade", from: WEIGHTS.decade, to: 0 }]);
  assert.equal(result.train.before.auc, 0);
  assert.equal(result.train.after.auc, 0.5);
  assert.equal(result.check.before.auc, 0);
  assert.equal(result.check.after.auc, 0.5);
  assert.equal(result.weights.decade, 0);
  assert.equal(result.adopt, true);
});

test("tuning leaves good weights alone", () => {
  const result = tuneWeights([{ profile: profile(), ratings: twoArtists(60) }], { minChecked: 5 });
  assert.deepEqual(result.changes, []);
  assert.equal(result.adopt, false);
  assert.deepEqual(result.weights, WEIGHTS);
});

test("a result is not adopted when the check holds too few liked and disliked ratings", () => {
  const result = tuneWeights([misled()], { currentYear: 2026 });
  assert.equal(result.changes.length, 1);
  assert.equal(result.adopt, false);
});
