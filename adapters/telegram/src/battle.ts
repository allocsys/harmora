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
  /** The final was "neither": over, with nobody crowned. */
  over?: boolean;
}

/** A battle restored from session storage, if it still looks like one. */
export function asBattle(value: unknown): Battle | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const battle = value as Partial<Battle>;
  const songs = (list: unknown): list is Recommendation[] =>
    Array.isArray(list) &&
    list.every(
      (song) =>
        typeof song === "object" &&
        song !== null &&
        typeof (song as Recommendation).songId === "string" &&
        typeof (song as Recommendation).track?.title === "string" &&
        typeof (song as Recommendation).track?.artist === "string",
    );
  if (
    (battle.lang !== "en" && battle.lang !== "fa") ||
    !songs(battle.queue) ||
    !songs(battle.winners) ||
    typeof battle.played !== "number" ||
    typeof battle.matches !== "number" ||
    battle.champion !== undefined ||
    battle.over === true ||
    // Mid-battle there is always a pair to play, and a round of whole pairs.
    battle.queue.length < 2 ||
    battle.queue.length % 2 !== 0 ||
    battle.played >= battle.matches
  ) {
    return undefined;
  }
  return battle as Battle;
}

/** Undefined with fewer than two songs. Uses the largest power of two, so nobody gets a bye. */
export function createBattle(songs: readonly Recommendation[], lang: Lang): Battle | undefined {
  if (songs.length < 2) return undefined;
  const size = 2 ** Math.floor(Math.log2(Math.min(songs.length, BATTLE_SONGS)));
  return { lang, queue: songs.slice(0, size), winners: [], played: 0, matches: size - 1 };
}

/**
 * Settles the current match and returns the song that goes through. With
 * neither picked, the first goes through unrated — except in the final,
 * where neither means no champion.
 */
export function playMatch(battle: Battle, choice: "a" | "b" | "neither"): Recommendation {
  const [a, b] = battle.queue.splice(0, 2);
  const winner = choice === "b" ? b! : a!;
  battle.winners.push(winner);
  battle.played++;
  if (battle.queue.length === 0) {
    if (battle.winners.length === 1) {
      if (choice === "neither") battle.over = true;
      else battle.champion = winner;
    }
    else battle.queue = battle.winners;
    battle.winners = [];
  }
  return winner;
}

function listen(label: string, { songId, track }: Recommendation): Button {
  // Preview links expire within minutes, so the button asks for a fresh one when
  // tapped; `previewUrl` only says one exists. Without it, YouTube search stands in.
  if (track.previewUrl) return { text: label, callback_data: `v:${songId}` };
  return {
    text: label,
    url: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${track.artist} ${track.title}`)}`,
  };
}

const name = ({ track }: Recommendation) => `${track.title} — ${track.artist}`;

export interface BattleView {
  /** Cover of the song in the spotlight: 🅰 during a match, the champion at the end. */
  readonly photo?: string | undefined;
  readonly text: string;
  readonly buttons: Button[][];
}

export function battleView(battle: Battle): BattleView {
  const t = TEXT[battle.lang];
  const again = [{ text: t.suggestButton, callback_data: "go" }, { text: t.battleButton, callback_data: "battle" }];
  if (battle.champion) {
    return {
      photo: battle.champion.track.artworkUrl,
      text: `${t.champion}\n${name(battle.champion)}`,
      buttons: [[listen(t.listen, battle.champion)], again],
    };
  }
  if (battle.over) {
    return { text: t.noChampion, buttons: [again] };
  }
  const [a, b] = battle.queue as [Recommendation, Recommendation];
  const match = battle.played;
  return {
    photo: a.track.artworkUrl,
    text: `${t.thisOrThat} (${match + 1} / ${battle.matches})\n\n🅰 ${name(a)}\n\n🅱 ${name(b)}`,
    buttons: [
      [listen("▶️ 🅰", a), listen("▶️ 🅱", b)],
      [{ text: "🅰", callback_data: `b:${match}:a` }, { text: "🅱", callback_data: `b:${match}:b` }],
      [{ text: t.neither, callback_data: `b:${match}:neither` }, { text: t.stop, callback_data: `b:${match}:stop` }],
    ],
  };
}
