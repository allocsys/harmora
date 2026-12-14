/** New-release alerts: tells listeners who turned them on about new albums, singles and EPs by artists they like. */
import type { RecommendationEngine, Release, UserStore } from "@harmora/core";
import type { Button, TelegramApi } from "./api.ts";
import type { Lang } from "./text.ts";

const PLATFORM = "telegram";
/** Where a listener's language is kept, since a background message has no Telegram user to read it from. */
export const ALERT_LANG_SESSION = "release-alert-lang";
/** How often the schedule looks for listeners who are due. A listener is checked about once a day. */
const TICK_MS = 10 * 60 * 1000;
/** Listeners checked per tick, one after another, so lookups stay well inside the sources' quotas. */
const USERS_PER_TICK = 5;
const PAUSE_BETWEEN_USERS_MS = 2000;
/** More than this at once would flood the chat; the rest wait for the next check. */
const MAX_PER_ALERT = 5;
/** Telegram's answers when the person can no longer be reached. */
const UNREACHABLE = /blocked|deactivated|chat not found|bot was kicked/i;

const TEXT = {
  en: {
    album: "Album",
    single: "Single",
    ep: "EP",
    released: "Released",
    listen: "▶️ Listen on Deezer",
    explicit: "🅴",
  },
  fa: {
    album: "آلبوم",
    single: "تک‌آهنگ",
    ep: "ای‌پی",
    released: "تاریخ انتشار",
    listen: "▶️ گوش دادن در Deezer",
    explicit: "🅴",
  },
} as const satisfies Record<Lang, Record<string, string>>;

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The release's page on Deezer, if it has a Deezer id. */
export function deezerLink(release: Release): string | undefined {
  const id = release.externalIds.deezer;
  return id !== undefined && /^\d+$/.test(id) ? `https://www.deezer.com/album/${id}` : undefined;
}

/** The caption and buttons of one alert. */
export function alertMessage(release: Release, lang: Lang): { caption: string; buttons: Button[][] } {
  const t = TEXT[lang];
  const kind = release.kind === undefined ? "" : ` (${t[release.kind]})`;
  const mark = release.explicit === true ? ` ${t.explicit}` : "";
  const caption = [
    `🆕 <b>${escapeHtml(release.artist)}</b>`,
    `${escapeHtml(release.title)}${kind}${mark}`,
    `${t.released}: ${release.releasedOn}`,
  ].join("\n");
  const link = deezerLink(release);
  return { caption, buttons: link === undefined ? [] : [[{ text: t.listen, url: link }]] };
}

export interface ReleaseAlertsOptions {
  readonly api: TelegramApi;
  readonly engine: RecommendationEngine;
  readonly store: UserStore;
  readonly log?: (message: string) => void;
  /** Injectable for tests. */
  readonly pause?: (ms: number) => Promise<void>;
}

export function createReleaseAlerts({ api, engine, store, log = () => {}, pause = (ms) => new Promise((done) => setTimeout(done, ms)) }: ReleaseAlertsOptions) {
  let running = false;

  async function langOf(userId: string): Promise<Lang> {
    return (await store.getSession(userId, ALERT_LANG_SESSION)) === "fa" ? "fa" : "en";
  }

  /** Sends one release: with its cover when there is one and Telegram can load it, otherwise as text. */
  async function sendRelease(chatId: number, release: Release, lang: Lang): Promise<void> {
    const { caption, buttons } = alertMessage(release, lang);
    const reply_markup = buttons.length > 0 ? { reply_markup: { inline_keyboard: buttons } } : {};
    if (release.artworkUrl !== undefined) {
      try {
        await api("sendPhoto", { chat_id: chatId, photo: release.artworkUrl, caption, parse_mode: "HTML", ...reply_markup });
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Only a refusal from Telegram falls back: after a timeout the photo may have arrived.
        if (UNREACHABLE.test(message) || !message.startsWith("Telegram ")) throw error;
        // The cover could not be loaded: the alert still goes out, as text.
      }
    }
    await api("sendMessage", { chat_id: chatId, text: caption, parse_mode: "HTML", ...reply_markup });
  }

  /** Checks one listener and tells them what is new. Returns how many alerts reached them. */
  async function checkOne(userId: string): Promise<number> {
    const account = await store.findAccount(userId, PLATFORM);
    const chatId = Number(account);
    if (account === undefined || !Number.isSafeInteger(chatId)) {
      // Nowhere to send to. The check is noted, so this listener comes round again only tomorrow.
      await engine.checkReleaseAlerts(userId);
      return 0;
    }
    const found = (await engine.checkReleaseAlerts(userId)).slice(0, MAX_PER_ALERT);
    if (found.length === 0) return 0;
    const lang = await langOf(userId);
    const reached: Release[] = [];
    try {
      // Oldest first, so the newest release is the last message in the chat.
      for (const release of [...found].reverse()) {
        await sendRelease(chatId, release, lang);
        reached.push(release);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (UNREACHABLE.test(message)) {
        // They blocked the bot or left: stop looking for them.
        await engine.setReleaseAlerts(userId, false);
        log("release alerts: stopped for an unreachable listener");
        return 0;
      }
      log(`release alerts: ${message}`);
    }
    // Only what arrived is marked, so a failed send comes back with the next check.
    await engine.markAnnounced(userId, reached);
    return reached.length;
  }

  /** One round: the listeners who are due, one after another. */
  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const due = await engine.dueReleaseAlerts(USERS_PER_TICK);
      for (const [i, userId] of due.entries()) {
        if (i > 0) await pause(PAUSE_BETWEEN_USERS_MS);
        try {
          await checkOne(userId);
        } catch (error) {
          log(`release alerts: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch (error) {
      log(`release alerts: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      running = false;
    }
  }

  return {
    tick,
    /** Starts the schedule; the returned function stops it. */
    start(): () => void {
      const timer = setInterval(() => void tick(), TICK_MS);
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}
