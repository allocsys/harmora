/** The monthly summary as a picture that can be forwarded: an SVG drawn to PNG. */
import { createRequire } from "node:module";
import type { MonthlySummary } from "@harmora/core";
import { renderAsync } from "@resvg/resvg-js";
import type { Lang } from "./text.ts";

const WIDTH = 1080;
const HEIGHT = 1350;
const MARGIN = 72;
const MAX_COVER_BYTES = 600_000;
const COVER_TIMEOUT_MS = 5000;

// Servers have no fonts of their own; this one covers Persian and Latin.
const require = createRequire(import.meta.url);
const FONTS = ["Regular", "Bold"].map((weight) => require.resolve(`vazirmatn/fonts/ttf/Vazirmatn-${weight}.ttf`));

const LABELS = {
  en: { title: "My month in music", period: "Last 30 days", rated: "songs rated", liked: "liked", fresh: "new artists", artists: "Top artists", styles: "Top styles" },
  fa: { title: "ماه من با موسیقی", period: "\u200f۳۰ روز گذشته", rated: "آهنگ امتیازدهی‌شده", liked: "پسندیده", fresh: "خوانندهٔ تازه", artists: "خواننده‌های برتر", styles: "سبک‌های برتر" },
} as const;

const ENTITIES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

/** Shortened to fit, and safe to put inside SVG. */
function clean(text: string, max: number): string {
  const chars = [...text.replace(/[\u0000-\u001f\u007f￾￿]/g, " ").replace(/\p{Surrogate}/gu, "")];
  const short = chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
  return short.replace(/[&<>"]/g, (c) => ENTITIES[c]!);
}

/** The covers of the month's songs as data URIs; any that can't be had are left out. */
export async function loadCovers(summary: MonthlySummary, doFetch: typeof fetch): Promise<string[]> {
  const urls = [...new Set(summary.songs.flatMap((song) => song.artworkUrl ?? []))];
  const covers = await Promise.all(
    urls.map(async (url) => {
      try {
        // Only the data source's image host: stored links must not make the server fetch anything else.
        const { protocol, hostname } = new URL(url);
        if (protocol !== "https:" || !hostname.endsWith(".dzcdn.net")) return undefined;
        const response = await doFetch(url, { signal: AbortSignal.timeout(COVER_TIMEOUT_MS), redirect: "error" });
        const type = response.headers.get("content-type")?.split(";")[0];
        if (!response.ok || (type !== "image/jpeg" && type !== "image/png")) return undefined;
        const bytes = Buffer.from(await response.arrayBuffer());
        return bytes.length > MAX_COVER_BYTES ? undefined : `data:${type};base64,${bytes.toString("base64")}`;
      } catch {
        return undefined;
      }
    }),
  );
  return covers.filter((cover) => cover !== undefined);
}

export async function renderWrapped(summary: MonthlySummary, lang: Lang, covers: readonly string[]): Promise<Buffer> {
  const t = LABELS[lang];
  const rtl = lang === "fa";
  const number = (n: number) => n.toLocaleString(rtl ? "fa-IR" : "en-US");
  // Persian reads from the right, so the whole layout is mirrored.
  const x = (from: number) => (rtl ? WIDTH - from : from);
  const start = rtl ? "end" : "start";
  const text = (value: string, at: number, y: number, size: number, { fill = "#ffffff", bold = false, anchor = start } = {}) =>
    `<text x="${at}" y="${y}" font-family="Vazirmatn" font-size="${size}" font-weight="${bold ? 700 : 400}" fill="${fill}" text-anchor="${anchor}">${value}</text>`;
  const soft = "#c9bdf0";
  const accent = "#ffb86b";
  const parts: string[] = [
    text(t.title, x(MARGIN), 130, 68, { bold: true }),
    text(t.period, x(MARGIN), 190, 34, { fill: soft }),
  ];

  const size = (WIDTH - 2 * MARGIN - 3 * 20) / 4;
  for (let i = 0; i < 4; i++) {
    const left = MARGIN + i * (size + 20);
    const place = rtl ? WIDTH - left - size : left;
    const cover = covers[i];
    parts.push(
      `<clipPath id="c${i}"><rect x="${place}" y="236" width="${size}" height="${size}" rx="24"/></clipPath>`,
      `<rect x="${place}" y="236" width="${size}" height="${size}" rx="24" fill="#ffffff" fill-opacity="0.08"/>`,
      cover ? `<image x="${place}" y="236" width="${size}" height="${size}" clip-path="url(#c${i})" preserveAspectRatio="xMidYMid slice" href="${cover}"/>` : "",
    );
  }

  const third = (WIDTH - 2 * MARGIN) / 3;
  [[summary.rated, t.rated], [summary.liked, t.liked], [summary.newArtists, t.fresh]].forEach(([value, label], i) => {
    const middle = x(MARGIN + third * (i + 0.5));
    parts.push(
      text(number(value as number), middle, 580, 88, { fill: accent, bold: true, anchor: "middle" }),
      text(label as string, middle, 634, 30, { fill: soft, anchor: "middle" }),
    );
  });

  if (summary.artists.length > 0) parts.push(text(t.artists, x(MARGIN), 750, 40, { fill: accent, bold: true }));
  summary.artists.forEach((artist, i) => {
    const y = 825 + i * 66;
    parts.push(
      text(number(i + 1), x(MARGIN + 20), y, 36, { fill: soft, anchor: "middle" }),
      text(clean(artist.name, 34), x(MARGIN + 70), y, 44, { bold: i === 0 }),
    );
  });

  if (summary.styles.length > 0) {
    parts.push(
      text(t.styles, x(MARGIN), 1180, 40, { fill: accent, bold: true }),
      text(clean(summary.styles.join(rtl ? "، " : " · "), 48), x(MARGIN), 1240, 40),
    );
  }
  parts.push(text("@HarmoraBot", WIDTH / 2, HEIGHT - 44, 30, { fill: soft, anchor: "middle" }));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a1b5e"/><stop offset="1" stop-color="#0e0a1f"/></linearGradient></defs>
<rect width="${WIDTH}" height="${HEIGHT}" fill="url(#bg)"/>
${parts.join("\n")}
</svg>`;
  const image = await renderAsync(svg, { font: { fontFiles: FONTS, loadSystemFonts: false, defaultFontFamily: "Vazirmatn" } });
  return image.asPng();
}
