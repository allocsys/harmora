import { normalizeText } from "./normalize.ts";
import type { ProviderFailure, ProviderRegistry } from "./provider.ts";

/** Maps an artist name to a key shared by all of that artist's known spellings. */
export type ArtistKey = (name: string) => string;

export interface AliasResolution {
  readonly keyOf: ArtistKey;
  readonly failures: readonly ProviderFailure[];
}

export interface AliasOptions {
  /** How many artists to look up at most. Earlier names take priority. */
  readonly maxLookups: number;
  /**
   * How long to wait for the lookups. Slow ones are left to finish in the
   * background (a cached provider keeps their answers for next time).
   */
  readonly timeoutMs: number;
}

/** Without alias data, two names are the same artist only if they normalize equally. */
export const plainArtistKey: ArtistKey = normalizeText;

/**
 * Learns which spellings belong to one artist (e.g. "Googoosh" and "گوگوش")
 * from the providers' artist info, so taste, avoid lists and per-artist limits
 * treat them as one. Only the given names are looked up; any name it learns
 * nothing about keeps its plain normalized form. Never throws.
 */
export async function resolveArtistKeys(
  registry: ProviderRegistry,
  names: readonly string[],
  options: AliasOptions,
): Promise<AliasResolution> {
  const wanted = new Map<string, string>();
  for (const name of names) {
    const key = normalizeText(name);
    if (key !== "" && !wanted.has(key)) wanted.set(key, name);
  }
  const lookups = [...wanted.values()].slice(0, Math.max(0, options.maxLookups));

  const groups: string[][] = [];
  const failures: ProviderFailure[] = [];
  let open = true;
  const pending = lookups.map(async (name) => {
    try {
      const result = await registry.queryArtistInfo(name);
      if (!open) return;
      failures.push(...result.failures);
      if (result.info) groups.push([name, result.info.name, ...result.info.aliases]);
    } catch {
      // Aliases are an improvement, never a requirement.
    }
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, options.timeoutMs));
  });
  try {
    await Promise.race([Promise.all(pending), deadline]);
  } finally {
    clearTimeout(timer);
    open = false;
  }

  // Union-find over normalized spellings; the root is the first spelling seen.
  const parent = new Map<string, string>();
  const find = (key: string): string => {
    let root = key;
    while (parent.has(root) && parent.get(root) !== root) root = parent.get(root)!;
    parent.set(key, root);
    return root;
  };
  for (const group of groups) {
    const keys = group.map(normalizeText).filter((key) => key !== "");
    for (const key of keys) if (!parent.has(key)) parent.set(key, key);
    const first = keys[0];
    if (first === undefined) continue;
    for (const key of keys.slice(1)) {
      const a = find(first);
      const b = find(key);
      if (a !== b) parent.set(b, a);
    }
  }
  return {
    keyOf: (name) => {
      const key = normalizeText(name);
      return parent.has(key) ? find(key) : key;
    },
    failures,
  };
}
