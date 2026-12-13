/**
 * "This or that": a knockout between songs, two at a time, in one message. The
 * bracket lives here; rating what was picked is left to the caller.
 */
import type { Recommendation } from "@harmora/core";
import type { Button } from "./api.ts";
import { TEXT } from "./text.ts";
import type { Lang } from "./text.ts";

export const BATTLE_SONGS = 8;

export interface Battle {
  readonly lang: Lang;
  /** Songs still to play this round, a pair at a time from the front. */
  queue: Recommendation[];
  winners: Recommendation[];
  /** Matches decided so far; also guards against a second tap. */
  played: number;
  readonly matches: number;
  champion?: Recommendation;
}

/** Undefined with fewer than two songs. Uses the largest power of two, so nobody gets a bye. */
export function createBattle(songs: readonly Recommendation[], lang: Lang): Battle | undefined {
  if (songs.length < 2) return undefined;
  const size = 2 ** Math.floor(Math.log2(Math.min(songs.length, BATTLE_SONGS)));
  return { lang, queue: songs.slice(0, size), winners: [], played: 0, matches: size - 1 };
}

/**
 * Settles the current match and returns the song that goes through. With
 * neither picked, the first goes through unrated.
 */
export function playMatch(battle: Battle, choice: "a" | "b" | "neither"): Recommendation {
  const [a, b] = battle.queue.splice(0, 2);
  const winner = choice === "b" ? b! : a!;
  battle.winners.push(winner);
  battle.played++;
  if (battle.queue.length === 0) {
    if (battle.winners.length === 1) battle.champion = winner;
    else battle.queue = battle.winners;
    battle.winners = [];
  }
  return winner;
}

function listen(label: string, { track }: Recommendation): Button {
  const query = encodeURIComponent(`${track.artist} ${track.title}`);
  return { text: label, url: `https://www.youtube.com/results?search_query=${query}` };
}

const name = ({ track }: Recommendation) => `${track.title} — ${track.artist}`;

export function battleView(battle: Battle): { text: string; buttons: Button[][] } {
  const t = TEXT[battle.lang];
  if (battle.champion) {
    return {
      text: `${t.champion}\n${name(battle.champion)}`,
      buttons: [
        [listen(t.listen, battle.champion)],
        [{ text: t.suggestButton, callback_data: "go" }, { text: t.battleButton, callback_data: "battle" }],
      ],
    };
  }
  const [a, b] = battle.queue as [Recommendation, Recommendation];
  const match = battle.played;
  return {
    text: `${t.thisOrThat} (${match + 1} / ${battle.matches})\n\n🅰 ${name(a)}\n\n🅱 ${name(b)}`,
    buttons: [
      [listen("▶️ 🅰", a), listen("▶️ 🅱", b)],
      [{ text: "🅰", callback_data: `b:${match}:a` }, { text: "🅱", callback_data: `b:${match}:b` }],
      [{ text: t.neither, callback_data: `b:${match}:neither` }, { text: t.stop, callback_data: `b:${match}:stop` }],
    ],
  };
}
