/** Comparing two listeners' tastes. Pure; the engine supplies the tastes. */
import type { Taste } from "./scoring.ts";

/** How alike two sets of likings are, 0 to 1: the cosine of the positive weights. */
function overlap(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): { value: number; shared: string[] } {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const shared: { key: string; weight: number }[] = [];
  for (const [key, x] of a) {
    if (x <= 0) continue;
    na += x * x;
    const y = b.get(key) ?? 0;
    if (y <= 0) continue;
    dot += x * y;
    shared.push({ key, weight: x * y });
  }
  for (const y of b.values()) if (y > 0) nb += y * y;
  return {
    value: na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0,
    shared: shared.sort((x, y) => y.weight - x.weight).map((s) => s.key),
  };
}

const liked = (map: ReadonlyMap<string, number>) => [...map.values()].some((v) => v > 0);

/** Undefined while either of them likes no artist yet. Styles count when both have some. */
export function matchTastes(a: Taste, b: Taste): { score: number; artists: string[]; tags: string[] } | undefined {
  if (!liked(a.artists) || !liked(b.artists)) return undefined;
  const artists = overlap(a.artists, b.artists);
  const tags = overlap(a.tags, b.tags);
  const value = liked(a.tags) && liked(b.tags) ? 0.6 * artists.value + 0.4 * tags.value : artists.value;
  return { score: Math.round(100 * Math.min(value, 1)), artists: artists.shared, tags: tags.shared };
}
