/**
 * "Guess the song": a preview plays unnamed and the listener picks it out of four.
 * The game's state and its message live here; audio and storage are the caller's.
 * Nothing is rated: recognising a song says nothing about liking it.
 */
import type { Recommendation } from "@harmora/core";
import type { Button } from "./api.ts";
import { TEXT } from "./text.ts";
import type { Lang } from "./text.ts";

export const QUIZ_OPTIONS = 4;

export interface QuizSong {
  readonly songId: string;
  readonly title: string;
  readonly artist: string;
}

export interface Quiz {
  readonly lang: Lang;
  readonly chatId: number;
  readonly messageId: number;
  /** Where the options come from. */
  readonly songs: readonly QuizSong[];
  /** Songs still to be asked about, as positions in `songs`. */
  queue: number[];
  round: number;
  /** The song being played, and the choices shown, both as positions in `songs`. */
  answer: number;
  options: number[];
  /** What was picked, once it was. */
  picked?: number | undefined;
  /** Right answers in a row, and the longest run so far; both carry over between games. */
  streak: number;
  best: number;
  audioId?: number | undefined;
  stopped?: boolean;
}

export interface Score {
  readonly streak: number;
  readonly best: number;
}

/** The score kept in a saved game, or a clean one. */
export function scoreOf(value: unknown): Score {
  const saved = (typeof value === "object" && value !== null ? value : {}) as Partial<Score>;
  const count = (n: unknown) => (Number.isInteger(n) && (n as number) > 0 ? (n as number) : 0);
  return { streak: count(saved.streak), best: count(saved.best) };
}

/** A game restored from session storage, if it still looks like one and belongs to this message. */
export function asQuiz(value: unknown, chatId: number, messageId: number): Quiz | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const quiz = value as Partial<Quiz>;
  if (quiz.chatId !== chatId || quiz.messageId !== messageId || quiz.stopped === true) return undefined;
  const { songs, queue, options, answer } = quiz;
  if ((quiz.lang !== "en" && quiz.lang !== "fa") || !Array.isArray(songs) || !Array.isArray(queue) || !Array.isArray(options)) {
    return undefined;
  }
  const position = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < songs.length;
  const valid =
    songs.every((s) => typeof s?.songId === "string" && typeof s.title === "string" && typeof s.artist === "string") &&
    queue.every(position) &&
    options.every(position) &&
    options.includes(answer!) &&
    Number.isInteger(quiz.round);
  return valid ? (quiz as Quiz) : undefined;
}

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
  return list;
}

/** Moves to the next song with fresh options; false when none is left. */
export function nextRound(quiz: Quiz, random: () => number = Math.random): boolean {
  const answer = quiz.queue.shift();
  if (answer === undefined) return false;
  const others = shuffle([...quiz.songs.keys()].filter((i) => i !== answer), random).slice(0, QUIZ_OPTIONS - 1);
  quiz.answer = answer;
  quiz.options = shuffle([answer, ...others], random);
  quiz.picked = undefined;
  quiz.round++;
  return true;
}

/** Undefined when there are too few songs with a preview to offer a real choice. */
export function createQuiz(
  songs: readonly Recommendation[],
  { lang, chatId, messageId, streak, best }: { lang: Lang; chatId: number; messageId: number } & Score,
  random: () => number = Math.random,
): Quiz | undefined {
  const playable = songs
    .filter((song) => song.track.previewUrl)
    .map(({ songId, track }) => ({ songId, title: track.title, artist: track.artist }));
  if (playable.length < QUIZ_OPTIONS) return undefined;
  const quiz: Quiz = {
    lang,
    chatId,
    messageId,
    songs: playable,
    queue: shuffle([...playable.keys()], random),
    round: 0,
    answer: 0,
    options: [],
    streak,
    best,
  };
  nextRound(quiz, random);
  return quiz;
}

/** Scores the first pick of a round; false for any later tap or an unknown option. */
export function guess(quiz: Quiz, option: number): boolean {
  const picked = quiz.options[option];
  if (picked === undefined || quiz.picked !== undefined) return false;
  quiz.picked = picked;
  quiz.streak = picked === quiz.answer ? quiz.streak + 1 : 0;
  quiz.best = Math.max(quiz.best, quiz.streak);
  return true;
}

const short = (text: string) => (text.length > 60 ? `${text.slice(0, 59)}…` : text);
const name = ({ title, artist }: QuizSong) => short(`${title} — ${artist}`);

export function quizView(quiz: Quiz, note?: string): { text: string; buttons: Button[][] } {
  const t = TEXT[quiz.lang];
  const score = `🔥 ${t.streak} ${quiz.streak} · 🏅 ${t.best} ${quiz.best}`;
  const { round, picked } = quiz;
  const replay = { text: t.playClip, callback_data: `gp:${round}` };
  if (picked === undefined) {
    return {
      text: `${t.whichSong}\n${score}${note ? `\n\n${note}` : ""}`,
      buttons: [
        ...quiz.options.map((i, n): Button[] => [{ text: name(quiz.songs[i]!), callback_data: `ga:${round}:${n}` }]),
        [replay, { text: t.stop, callback_data: `gx:${round}` }],
      ],
    };
  }
  const right = picked === quiz.answer;
  const more = quiz.queue.length > 0;
  return {
    text: `${right ? t.right : t.wrong}\n${name(quiz.songs[quiz.answer]!)}\n\n${score}`,
    buttons: [
      [more ? { text: t.next, callback_data: `gn:${round}` } : { text: t.playAgain, callback_data: "guess" }],
      [replay, { text: t.stop, callback_data: `gx:${round}` }],
    ],
  };
}
