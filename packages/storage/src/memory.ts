import type { RatingFilter, ReleaseAlerts, StoredRating, StoredSong, UserId, UserProfile, UserStore } from "@harmora/core";

interface UserRecord {
  readonly profile: UserProfile;
  readonly songs: Map<string, StoredSong>;
  /** When each song was last shown, in ms. */
  readonly seenAt: Map<string, number>;
  readonly ratings: Map<string, StoredRating>;
  readonly sessions: Map<string, unknown>;
  releaseAlerts?: ReleaseAlerts;
}

/** Keeps everything in process memory: for tests and development. Lost on restart. */
/** Unrated songs kept per person, newest first. */
const MAX_UNRATED_SONGS = 2000;

export class InMemoryUserStore implements UserStore {
  readonly #users = new Map<UserId, UserRecord>();
  readonly #accounts = new Map<string, UserId>();
  readonly #now: () => number;

  constructor({ now = Date.now }: { readonly now?: () => number } = {}) {
    this.#now = now;
  }

  async createUser(profile: UserProfile): Promise<void> {
    if (this.#users.has(profile.userId)) throw new Error(`User already exists: ${profile.userId}`);
    this.#users.set(profile.userId, { profile: structuredClone(profile), songs: new Map(), seenAt: new Map(), ratings: new Map(), sessions: new Map() });
  }

  async getProfile(userId: UserId): Promise<UserProfile | undefined> {
    const record = this.#users.get(userId);
    return record && structuredClone(record.profile);
  }

  async updateProfile(profile: UserProfile): Promise<void> {
    const record = this.#require(profile.userId);
    this.#users.set(profile.userId, { ...record, profile: structuredClone(profile) });
  }

  async saveSongs(userId: UserId, songs: readonly StoredSong[]): Promise<void> {
    const record = this.#require(userId);
    for (const song of songs) {
      // Delete first so a song shown again counts as the newest.
      record.songs.delete(song.songId);
      record.songs.set(song.songId, structuredClone(song));
      record.seenAt.set(song.songId, this.#now());
    }
    // Songs shown but never rated only matter while their card can still be tapped.
    const unrated = [...record.songs.keys()].filter((id) => !record.ratings.has(id));
    for (const id of unrated.slice(0, Math.max(0, unrated.length - MAX_UNRATED_SONGS))) {
      record.songs.delete(id);
      record.seenAt.delete(id);
    }
  }

  async getSong(userId: UserId, songId: string): Promise<StoredSong | undefined> {
    return structuredClone(this.#users.get(userId)?.songs.get(songId));
  }

  async listSeenSongs(userId: UserId, since: number): Promise<readonly StoredSong[]> {
    const record = this.#users.get(userId);
    if (!record) return [];
    return structuredClone([...record.songs.values()].filter((song) => (record.seenAt.get(song.songId) ?? 0) >= since));
  }

  async saveRating(userId: UserId, rating: StoredRating): Promise<void> {
    this.#require(userId).ratings.set(rating.songId, structuredClone(rating));
  }

  async listRatings(userId: UserId, { group, after }: RatingFilter = {}): Promise<readonly StoredRating[]> {
    const all = [...(this.#users.get(userId)?.ratings.values() ?? [])];
    return structuredClone(
      all.filter((r) => (group === undefined || r.group === group) && (after === undefined || r.ratedAt > after)),
    );
  }

  async saveSession(userId: UserId, key: string, value: unknown): Promise<void> {
    this.#require(userId).sessions.set(key, structuredClone(value));
  }

  async getSession(userId: UserId, key: string): Promise<unknown> {
    return structuredClone(this.#users.get(userId)?.sessions.get(key));
  }

  async deleteSession(userId: UserId, key: string): Promise<void> {
    this.#users.get(userId)?.sessions.delete(key);
  }

  async startReleaseAlerts(userId: UserId, since: number): Promise<void> {
    this.#require(userId).releaseAlerts ??= { since, checkedAt: 0, announced: [] };
  }

  async stopReleaseAlerts(userId: UserId): Promise<void> {
    delete this.#users.get(userId)?.releaseAlerts;
  }

  async getReleaseAlerts(userId: UserId): Promise<ReleaseAlerts | undefined> {
    return structuredClone(this.#users.get(userId)?.releaseAlerts);
  }

  async updateReleaseAlerts(userId: UserId, changes: { readonly checkedAt?: number; readonly announced?: readonly string[] }): Promise<void> {
    const record = this.#users.get(userId);
    if (record?.releaseAlerts) record.releaseAlerts = { ...record.releaseAlerts, ...structuredClone(changes) };
  }

  async listDueReleaseAlerts(checkedBefore: number, limit: number): Promise<readonly UserId[]> {
    return [...this.#users]
      .flatMap(([userId, { releaseAlerts }]) =>
        releaseAlerts && releaseAlerts.checkedAt < checkedBefore ? [{ userId, checkedAt: releaseAlerts.checkedAt }] : [],
      )
      .sort((a, b) => a.checkedAt - b.checkedAt || a.userId.localeCompare(b.userId))
      .slice(0, limit)
      .map((due) => due.userId);
  }

  async deleteUser(userId: UserId): Promise<void> {
    this.#users.delete(userId);
    for (const [account, owner] of this.#accounts) {
      if (owner === userId) this.#accounts.delete(account);
    }
  }

  async linkAccount(userId: UserId, platform: string, accountId: string): Promise<void> {
    this.#require(userId);
    const key = JSON.stringify([platform, accountId]);
    const owner = this.#accounts.get(key);
    if (owner !== undefined && owner !== userId) throw new Error(`Account already linked: ${platform}`);
    this.#accounts.set(key, userId);
  }

  async findUserByAccount(platform: string, accountId: string): Promise<UserId | undefined> {
    return this.#accounts.get(JSON.stringify([platform, accountId]));
  }

  async findAccount(userId: UserId, platform: string): Promise<string | undefined> {
    for (const [key, owner] of this.#accounts) {
      if (owner !== userId) continue;
      const [linkedPlatform, accountId] = JSON.parse(key) as [string, string];
      if (linkedPlatform === platform) return accountId;
    }
    return undefined;
  }

  #require(userId: UserId): UserRecord {
    const record = this.#users.get(userId);
    if (record === undefined) throw new Error(`Unknown user: ${userId}`);
    return record;
  }
}
