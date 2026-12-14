import type { TrackRef, Track } from "@harmora/core";
import { TEXT } from "./text.ts";
import type { Lang } from "./text.ts";

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One song as an inline result: picking it posts a card into the chat the person is in. */
export function inlineResult(track: TrackRef & Partial<Track>, index: number, lang: Lang) {
  const t = TEXT[lang];
  const query = encodeURIComponent(`${track.artist} ${track.title}`);
  const deezer = track.externalIds?.deezer;
  return {
    type: "article",
    id: String(index),
    title: track.title,
    description: track.artist,
    ...(track.artworkUrl ? { thumbnail_url: track.artworkUrl } : {}),
    input_message_content: {
      message_text: `🎵 <b>${escapeHtml(track.title)}</b>\n${escapeHtml(track.artist)}`,
      parse_mode: "HTML",
      link_preview_options: track.artworkUrl
        ? { url: track.artworkUrl, prefer_large_media: true, show_above_text: true }
        : { is_disabled: true },
    },
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: t.listen,
            url: deezer
              ? `https://www.deezer.com/track/${encodeURIComponent(deezer)}`
              : `https://www.youtube.com/results?search_query=${query}`,
          },
          { text: t.lyrics, url: `https://www.google.com/search?q=${query}%20lyrics` },
        ],
      ],
    },
  };
}
