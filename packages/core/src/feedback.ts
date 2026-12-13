import { normalizeText } from "./normalize.ts";
import type { Track } from "./types.ts";
import type { ProxyAnswer, ProxyComplaint, ProxyTrait, StoredRating } from "./user.ts";

/** Ratings after which an answer no longer counts. */
const FADE_RATINGS = 30;
/** Ratings of a disliked trait, and their average, that show the listener likes it after all. */
const REDEEM_MIN_RATINGS = 3;
const REDEEM_AVERAGE = 3.5;
/** Low ratings needed to see a pattern, and the shares that make one. */
const MIN_LOWS = 3;
const MIN_LOW_SHARE = 0.75;
const MAX_GOOD_SHARE = 0.25;

const PERSO_ARABIC = /[\u0600-\u06FF]/;

export function traitsOf(track: Pick<Track, "artist" | "title" | "tags" | "country">): ProxyTrait[] {
  const text = `${track.artist} ${track.title}`;
  const script = PERSO_ARABIC.test(text) ? "persian" : /\p{Script=Latin}/u.test(text) ? "latin" : undefined;
  return [
    ...(script !== undefined ? [{ kind: "script", value: script } as const] : []),
    ...(track.country !== undefined ? [{ kind: "country", value: track.country } as const] : []),
    ...[...new Set(track.tags.map(normalizeText))]
      .filter((tag) => tag !== "")
      .map((value) => ({ kind: "tag", value }) as const),
  ];
}

export const traitId = (trait: ProxyTrait): string => `${trait.kind}:${trait.value}`;

/** The trait most of the low-rated songs share and few of the good ones do, if there is one. */
export function sharedTrait(
  lows: readonly Track[],
  goods: readonly Track[],
  skip: ReadonlySet<string> = new Set(),
): ProxyTrait | undefined {
  if (lows.length < MIN_LOWS) return undefined;
  const count = (tracks: readonly Track[]) => {
    const counts = new Map<string, { trait: ProxyTrait; n: number }>();
    for (const trait of tracks.flatMap(traitsOf)) {
      const id = traitId(trait);
      counts.set(id, { trait, n: (counts.get(id)?.n ?? 0) + 1 });
    }
    return counts;
  };
  const good = count(goods);
  let best: { trait: ProxyTrait; margin: number } | undefined;
  // Insertion order breaks ties: script, then country, then tag.
  for (const [id, { trait, n }] of count(lows)) {
    const lowShare = n / lows.length;
    const goodShare = goods.length === 0 ? 0 : (good.get(id)?.n ?? 0) / goods.length;
    if (skip.has(id) || lowShare < MIN_LOW_SHARE || goodShare > MAX_GOOD_SHARE) continue;
    if (best === undefined || lowShare - goodShare > best.margin) best = { trait, margin: lowShare - goodShare };
  }
  return best?.trait;
}

export interface ActiveAnswers {
  /** `traitId` of each disliked trait, with how strongly it still counts (0 to 1). */
  readonly dislikes: ReadonlyMap<string, number>;
  readonly complaints: ReadonlyMap<ProxyComplaint, number>;
  /** Traits already answered, either way, that should not be asked about yet. */
  readonly answered: ReadonlySet<string>;
}

export function activeAnswers(answers: readonly ProxyAnswer[], ratings: readonly StoredRating[]): ActiveAnswers {
  const dislikes = new Map<string, number>();
  const complaints = new Map<ProxyComplaint, number>();
  const answered = new Set<string>();
  for (const answer of answers) {
    const later = ratings.filter((r) => r.ratedAt > answer.at);
    const strength = 1 - later.length / FADE_RATINGS;
    if (strength <= 0) continue;
    if ("complaint" in answer) {
      complaints.set(answer.complaint, strength);
      continue;
    }
    const id = traitId(answer.trait);
    answered.add(id);
    const same = later.filter((r) => traitsOf(r.track).some((t) => traitId(t) === id));
    const redeemed =
      same.length >= REDEEM_MIN_RATINGS && same.reduce((sum, r) => sum + r.value, 0) / same.length >= REDEEM_AVERAGE;
    if (answer.agreed && !redeemed) dislikes.set(id, strength);
    else dislikes.delete(id);
  }
  return { dislikes, complaints, answered };
}
