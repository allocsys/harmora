/**
 * Friends: an invite link, a match score and a way to blend two tastes. Nothing about one person
 * reaches another until the invited one says yes, and either can take it back.
 */
import { randomBytes } from "node:crypto";
import type { RecommendationEngine, UserStore } from "@harmora/core";
import type { Button, TelegramApi, TelegramUser } from "./api.ts";
import { TEXT } from "./text.ts";
import type { Lang } from "./text.ts";

const FRIENDS = "friends";
const INVITE = "friend-invite";
const INVITE_MS = 7 * 24 * 60 * 60 * 1000;
/** What a gift is made from, as the sender sees it. */
export type GiftKind = "mine" | "theirs" | "mixed";
/** When each friend was last sent a gift, so nobody is flooded. */
const GIFTS = "gifts-sent";
const GIFT_EVERY_MS = 24 * 60 * 60 * 1000;
export const MAX_FRIENDS = 10;

export interface Friend {
  readonly userId: string;
  readonly name: string;
  readonly chatId: number;
  readonly lang: Lang;
}

interface Invite {
  readonly token: string;
  readonly chatId: number;
  readonly name: string;
  readonly lang: Lang;
  readonly expires: number;
}

export interface FriendsOptions {
  readonly api: TelegramApi;
  readonly engine: RecommendationEngine;
  readonly store: UserStore;
  readonly send: (chatId: number, text: string, buttons?: Button[][]) => Promise<unknown>;
  readonly langOf: (user: TelegramUser) => Lang;
  readonly log: (message: string) => void;
}

const nameOf = (user: TelegramUser) => user.first_name?.trim().slice(0, 30) || "?";

export function createFriends({ api, engine, store, send, langOf, log }: FriendsOptions) {
  let botName: string | undefined;

  async function list(userId: string): Promise<readonly Friend[]> {
    const saved = await store.getSession(userId, FRIENDS);
    return Array.isArray(saved) ? (saved as Friend[]) : [];
  }

  async function remove(userId: string, otherId: string): Promise<void> {
    const rest = (await list(userId)).filter((f) => f.userId !== otherId);
    await store.saveSession(userId, FRIENDS, rest);
  }

  async function add(userId: string, friend: Friend): Promise<void> {
    const rest = (await list(userId)).filter((f) => f.userId !== friend.userId);
    await store.saveSession(userId, FRIENDS, [...rest, friend]);
  }

  /** The invite a link carries, if it is still good. */
  async function invitation(userId: string, token: string): Promise<Invite | undefined> {
    if ((await store.getProfile(userId)) === undefined) return undefined;
    const invite = (await store.getSession(userId, INVITE)) as Invite | undefined;
    return invite && invite.token === token && invite.expires > Date.now() ? invite : undefined;
  }

  async function username(): Promise<string> {
    if (botName === undefined) {
      try {
        botName = ((await api("getMe", {})) as { username?: string } | undefined)?.username;
      } catch (error) {
        log(`getMe: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return botName ?? "HarmoraBot";
  }

  return {
    list,

    async home(chatId: number, user: TelegramUser, userId: string): Promise<void> {
      const t = TEXT[langOf(user)];
      const friends = await list(userId);
      await send(chatId, friends.length === 0 ? t.friendsNone : t.friendsHome, [
        ...friends.map((f) => [
          { text: `🎧 ${t.blendWith} ${f.name}`, callback_data: `bl:${f.userId}` },
          { text: "🎁", callback_data: `gs:${f.userId}` },
          { text: t.stopSharing, callback_data: `fx:${f.userId}` },
        ]),
        [{ text: t.invite, callback_data: "fi" }],
      ]);
    },

    /** Asks what the gift should be made from. */
    async giftChoice(chatId: number, user: TelegramUser, userId: string, otherId: string): Promise<void> {
      const t = TEXT[langOf(user)];
      const friend = (await list(userId)).find((f) => f.userId === otherId);
      if (!friend) return void (await send(chatId, t.inviteGone));
      await send(chatId, t.giftChoose.replace("{name}", friend.name), [
        [{ text: t.giftMine, callback_data: `gg:${otherId}` }],
        [{ text: t.giftTheirs, callback_data: `gt:${otherId}` }],
        [{ text: t.giftMixed, callback_data: `gm:${otherId}` }],
      ]);
    },

    /**
     * Tells a friend there is a gift; the songs are only picked when they open it. A mixed
     * gift opens as a blend of both tastes, seen from their side.
     */
    async gift(chatId: number, user: TelegramUser, userId: string, otherId: string, kind: GiftKind): Promise<void> {
      const t = TEXT[langOf(user)];
      const friend = (await list(userId)).find((f) => f.userId === otherId);
      if (!friend) return void (await send(chatId, t.inviteGone));
      const saved = ((await store.getSession(userId, GIFTS)) ?? {}) as Record<string, number>;
      if (Date.now() - (saved[otherId] ?? 0) < GIFT_EVERY_MS) {
        return void (await send(chatId, t.giftToday.replace("{name}", friend.name)));
      }
      const theirs = TEXT[friend.lang];
      const words = { mine: theirs.giftFromMine, theirs: theirs.giftFrom, mixed: theirs.giftFromMixed }[kind];
      const opens = { mine: "gv", theirs: "gf", mixed: "bl" }[kind];
      try {
        await send(friend.chatId, words.replace("{name}", nameOf(user)), [
          [{ text: theirs.giftOpen, callback_data: `${opens}:${userId}` }],
        ]);
      } catch (error) {
        log(`gift: ${error instanceof Error ? error.message : String(error)}`);
        return void (await send(chatId, t.giftFailed.replace("{name}", friend.name)));
      }
      await store.saveSession(userId, GIFTS, { ...saved, [otherId]: Date.now() });
      await send(chatId, t.giftSent.replace("{name}", friend.name));
    },

    async invite(chatId: number, user: TelegramUser, userId: string): Promise<void> {
      const lang = langOf(user);
      const saved = (await store.getSession(userId, INVITE)) as Invite | undefined;
      const token = saved && saved.expires > Date.now() ? saved.token : randomBytes(5).toString("hex");
      const invite: Invite = { token, chatId, name: nameOf(user), lang, expires: Date.now() + INVITE_MS };
      await store.saveSession(userId, INVITE, invite);
      await send(chatId, `${TEXT[lang].inviteText}\nhttps://t.me/${await username()}?start=f_${userId}_${token}`);
    },

    /** The invite link was opened: ask before anything is shared. */
    async opened(chatId: number, user: TelegramUser, userId: string, fromId: string, token: string): Promise<void> {
      const t = TEXT[langOf(user)];
      const invite = await invitation(fromId, token);
      if (!invite) return void (await send(chatId, t.inviteGone));
      if (fromId === userId) return void (await send(chatId, t.inviteSelf));
      await send(chatId, t.inviteAsk.replace("{name}", invite.name), [
        [
          { text: t.agree, callback_data: `fy:${fromId}:${token}`, style: "success" },
          { text: t.decline, callback_data: "fn" },
        ],
      ]);
    },

    /** The invited one said yes: pair both and show each the match. */
    async accept(chatId: number, user: TelegramUser, userId: string, fromId: string, token: string): Promise<void> {
      const lang = langOf(user);
      const t = TEXT[lang];
      const invite = await invitation(fromId, token);
      if (!invite || fromId === userId) return void (await send(chatId, t.inviteGone));
      const full = async (who: string, other: string) => {
        const friends = await list(who);
        return friends.length >= MAX_FRIENDS && !friends.some((f) => f.userId === other);
      };
      if ((await full(userId, fromId)) || (await full(fromId, userId))) return void (await send(chatId, t.friendsFull));
      const name = nameOf(user);
      await add(userId, { userId: fromId, name: invite.name, chatId: invite.chatId, lang: invite.lang });
      await add(fromId, { userId, name, chatId, lang });
      const match = await engine.compatibility(userId, fromId);
      const tell = async (to: number, toLang: Lang, other: string, otherId: string) => {
        const words = TEXT[toLang];
        const lines = match
          ? [
              words.matchTitle.replace("{name}", other).replace("{score}", String(match.score)),
              ...(match.artists.length > 0 ? [`${words.sharedArtists} ${match.artists.join(", ")}`] : []),
              ...(match.tags.length > 0 ? [`${words.sharedStyles} ${match.tags.join(", ")}`] : []),
            ]
          : [words.matchUnknown.replace("{name}", other)];
        await send(to, lines.join("\n"), [
          [{ text: `🎧 ${words.blendWith} ${other}`, callback_data: `bl:${otherId}` }],
          [{ text: words.stopSharing, callback_data: `fx:${otherId}` }],
        ]);
      };
      await tell(chatId, lang, invite.name, fromId);
      // They may have blocked the bot since sending the link.
      await tell(invite.chatId, invite.lang, name, userId).catch((error: unknown) =>
        log(`friend notice: ${error instanceof Error ? error.message : String(error)}`),
      );
    },

    /** Ends a pairing for both, and retires the link so it can't be used to come back. */
    async stop(chatId: number, user: TelegramUser, userId: string, otherId: string): Promise<void> {
      // An old button may name someone who has since erased their data.
      if ((await list(userId)).some((f) => f.userId === otherId)) {
        await remove(userId, otherId);
        await remove(otherId, userId);
      }
      await store.deleteSession(userId, INVITE);
      await send(chatId, TEXT[langOf(user)].stopped);
    },

    /** Before someone's data is erased: take them off their friends' lists. */
    async forget(userId: string): Promise<void> {
      for (const friend of await list(userId)) await remove(friend.userId, userId);
    },
  };
}
