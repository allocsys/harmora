import { plainArtistKey } from "./aliases.ts";
import type { ArtistKey } from "./aliases.ts";
import { WEIGHTS, buildTaste, scoreTrack } from "./scoring.ts";
import type { Weights } from "./scoring.ts";
import type { RecommendationGroup } from "./types.ts";
import type { StoredRating, UserProfile } from "./user.ts";

/**
 * Replays past ratings offline to see how well the scoring predicts them, and
 * to try other weights before they ship. Nothing here touches a provider or a
 * store: it takes profiles and ratings you already have.
 *
 * Each rating is predicted from only the ratings made before it, as the
 * engine would have seen it. What can be replayed is the part of the score that
 * comes from the listener's taste: artists, tags, region, language, era and
 * decades. Source weights, proxy support and answers to complaints depend on
 * how a song was found, which is not stored with a rating.
 */

/** Ratings at or above this count as liked, at or below `DISLIKED_AT_MOST` as disliked. */
const LIKED_AT_LEAST = 4;
const DISLIKED_AT_MOST = 2;

/** The weights that can be judged from stored ratings alone. */
export const TUNABLE_WEIGHTS = ["artist", "tag", "country", "language", "era", "decade"] as const;
export type TunableWeight = (typeof TUNABLE_WEIGHTS)[number];

export interface EvaluationUser {
  readonly profile: UserProfile;
  readonly ratings: readonly StoredRating[];
}

export interface EvaluationOptions {
  /** Weights to try. Default: the ones the engine uses. */
  readonly weights?: Weights;
  /** Ratings a listener needs before their next one is predicted. Default 5. */
  readonly minHistory?: number;
  /** For the era bonus. Default: this year. */
  readonly currentYear?: number;
  /** Maps artist names to keys. Default: the plain one, as no provider is asked. */
  readonly artistKey?: ArtistKey;
  /**
   * Only predict ratings in this slice of each listener's timeline, as fractions
   * from 0 to 1 (`from` included, `to` excluded). What came before still counts as history.
   */
  readonly range?: { readonly from: number; readonly to: number };
}

/** How well scores ordered the ratings they were compared with. */
export interface Metrics {
  /** Ratings that were predicted. */
  readonly predictions: number;
  readonly liked: number;
  readonly disliked: number;
  /**
   * The chance that a liked song scored above a disliked one (0.5 is a coin
   * flip, 1 is perfect), averaged over listeners by how many pairs each gave.
   */
  readonly auc: number | undefined;
  /** Rank correlation of score and rating (-1 to 1), averaged over listeners by predictions. */
  readonly correlation: number | undefined;
}

export interface EvaluationReport extends Metrics {
  /** Listeners with at least one prediction. */
  readonly users: number;
  /** Songs from before groups were recorded are under `unknown`. */
  readonly byGroup: Partial<Record<RecommendationGroup | "unknown", Metrics>>;
}

interface Prediction {
  readonly score: number;
  readonly value: number;
  readonly group: RecommendationGroup | "unknown";
}

/** Scores every rating from the ratings before it. One list per listener. */
function predict(users: readonly EvaluationUser[], options: EvaluationOptions): Prediction[][] {
  const weights = options.weights ?? WEIGHTS;
  const minHistory = options.minHistory ?? 5;
  const currentYear = options.currentYear ?? new Date().getUTCFullYear();
  const artistKey = options.artistKey ?? plainArtistKey;
  const from = options.range?.from ?? 0;
  const to = options.range?.to ?? 1;

  return users.map(({ profile, ratings: all }) => {
    const ratings = [...all].sort((a, b) => a.ratedAt - b.ratedAt || a.songId.localeCompare(b.songId));
    const out: Prediction[] = [];
    ratings.forEach((rating, i) => {
      // A rating marked "only this song" is a correction, not a sign of taste.
      if (rating.onlySong === true || rating.guilty === true || i < minHistory) return;
      const position = i / ratings.length;
      if (position < from || position >= to) return;
      const taste = buildTaste(profile, ratings.slice(0, i), artistKey, rating.ratedAt);
      const group = rating.group ?? "unknown";
      const score = scoreTrack(
        {
          track: rating.track,
          sources: new Set(),
          providerWeight: 1,
          inLocalChart: false,
          group: group === "unknown" ? "wildcard" : group,
          proxySupport: 0,
        },
        taste,
        profile,
        0,
        currentYear,
        undefined,
        weights,
      );
      out.push({ score, value: rating.value, group });
    });
    return out;
  });
}

/** Ranks from 1, with equal values sharing the average of their ranks. */
function ranks(values: readonly number[]): number[] {
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const out = new Array<number>(values.length).fill(0);
  for (let start = 0; start < order.length; ) {
    let end = start;
    while (end + 1 < order.length && order[end + 1]!.v === order[start]!.v) end++;
    const rank = (start + end) / 2 + 1;
    for (let k = start; k <= end; k++) out[order[k]!.i] = rank;
    start = end + 1;
  }
  return out;
}

/** Spearman rank correlation, or undefined with fewer than 3 points or no spread on one side. */
function spearman(xs: readonly number[], ys: readonly number[]): number | undefined {
  if (xs.length < 3) return undefined;
  const rx = ranks(xs);
  const ry = ranks(ys);
  const mean = (a: readonly number[]) => a.reduce((s, v) => s + v, 0) / a.length;
  const mx = mean(rx);
  const my = mean(ry);
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < rx.length; i++) {
    cov += (rx[i]! - mx) * (ry[i]! - my);
    vx += (rx[i]! - mx) ** 2;
    vy += (ry[i]! - my) ** 2;
  }
  return vx === 0 || vy === 0 ? undefined : cov / Math.sqrt(vx * vy);
}

/** Chance that a liked song outscored a disliked one, ties counting half, and how many pairs that was. */
function auc(predictions: readonly Prediction[]): { value: number; pairs: number } | undefined {
  const liked = predictions.filter((p) => p.value >= LIKED_AT_LEAST);
  const disliked = predictions.filter((p) => p.value <= DISLIKED_AT_MOST);
  if (liked.length === 0 || disliked.length === 0) return undefined;
  let wins = 0;
  for (const l of liked) for (const d of disliked) wins += l.score > d.score ? 1 : l.score === d.score ? 0.5 : 0;
  const pairs = liked.length * disliked.length;
  return { value: wins / pairs, pairs };
}

function summarize(perUser: readonly (readonly Prediction[])[]): Metrics {
  let predictions = 0;
  let liked = 0;
  let disliked = 0;
  let aucSum = 0;
  let aucWeight = 0;
  let corrSum = 0;
  let corrWeight = 0;
  for (const list of perUser) {
    predictions += list.length;
    liked += list.filter((p) => p.value >= LIKED_AT_LEAST).length;
    disliked += list.filter((p) => p.value <= DISLIKED_AT_MOST).length;
    const a = auc(list);
    if (a !== undefined) {
      aucSum += a.value * a.pairs;
      aucWeight += a.pairs;
    }
    const c = spearman(
      list.map((p) => p.score),
      list.map((p) => p.value),
    );
    if (c !== undefined) {
      corrSum += c * list.length;
      corrWeight += list.length;
    }
  }
  return {
    predictions,
    liked,
    disliked,
    auc: aucWeight === 0 ? undefined : aucSum / aucWeight,
    correlation: corrWeight === 0 ? undefined : corrSum / corrWeight,
  };
}

/** How well the weights predict the ratings, overall and for each kind of suggestion. */
export function evaluateScoring(users: readonly EvaluationUser[], options: EvaluationOptions = {}): EvaluationReport {
  const perUser = predict(users, options);
  const groups = new Set(perUser.flat().map((p) => p.group));
  const byGroup: EvaluationReport["byGroup"] = {};
  for (const group of groups) {
    byGroup[group] = summarize(perUser.map((list) => list.filter((p) => p.group === group)));
  }
  return { ...summarize(perUser), users: perUser.filter((list) => list.length > 0).length, byGroup };
}

export interface WeightChange {
  readonly weight: TunableWeight;
  readonly from: number;
  readonly to: number;
}

export interface TuningOptions extends Omit<EvaluationOptions, "weights" | "range"> {
  /** Weights to start from. Default: the ones the engine uses. */
  readonly start?: Weights;
  /** Share of each timeline used to pick weights; the rest checks them. Default 0.7. */
  readonly trainShare?: number;
  /** Passes over the weights. Default 2. */
  readonly passes?: number;
  /** Fewest liked and disliked ratings in the check that make a result worth trusting. Default 10 each. */
  readonly minChecked?: number;
}

export interface TuningResult {
  readonly weights: Weights;
  readonly changes: readonly WeightChange[];
  /** Ratings used to pick the weights, before and after. */
  readonly train: { readonly before: EvaluationReport; readonly after: EvaluationReport };
  /** Later ratings that played no part in picking, before and after. */
  readonly check: { readonly before: EvaluationReport; readonly after: EvaluationReport };
  /**
   * True only when the check has enough liked and disliked ratings and the new
   * weights ordered them better. Otherwise keep the current weights.
   */
  readonly adopt: boolean;
}

/** Each try multiplies the current weight by one of these. */
const FACTORS = [0, 0.5, 0.75, 1.25, 1.5, 2] as const;
/** A change must beat the current weights by this much, so noise doesn't move them. */
const MIN_GAIN = 0.002;

/**
 * Looks for taste weights that order the ratings better, one weight at a time,
 * using the earlier part of each timeline, then checks them on the later part.
 * It only suggests: adopting the result is a decision for a person.
 */
export function tuneWeights(users: readonly EvaluationUser[], options: TuningOptions = {}): TuningResult {
  const { start = WEIGHTS, trainShare = 0.7, passes = 2, minChecked = 10, ...rest } = options;
  const trainRange = { from: 0, to: trainShare };
  const checkRange = { from: trainShare, to: 1 };
  const run = (weights: Weights, range: { from: number; to: number }) =>
    evaluateScoring(users, { ...rest, weights, range });

  let best: Weights = start;
  let bestAuc = run(best, trainRange).auc;
  if (bestAuc !== undefined) {
    for (let pass = 0; pass < passes; pass++) {
      let moved = false;
      for (const key of TUNABLE_WEIGHTS) {
        for (const factor of FACTORS) {
          const candidate: Weights = { ...best, [key]: best[key] * factor };
          const candidateAuc = run(candidate, trainRange).auc;
          if (candidateAuc !== undefined && candidateAuc > bestAuc + MIN_GAIN) {
            best = candidate;
            bestAuc = candidateAuc;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
  }

  const train = { before: run(start, trainRange), after: run(best, trainRange) };
  const check = { before: run(start, checkRange), after: run(best, checkRange) };
  const changes = TUNABLE_WEIGHTS.filter((key) => best[key] !== start[key]).map((weight) => ({
    weight,
    from: start[weight],
    to: best[weight],
  }));
  const enough = check.after.liked >= minChecked && check.after.disliked >= minChecked;
  const adopt =
    changes.length > 0 &&
    enough &&
    check.before.auc !== undefined &&
    check.after.auc !== undefined &&
    check.after.auc > check.before.auc + MIN_GAIN;
  return { weights: best, changes, train, check, adopt };
}
