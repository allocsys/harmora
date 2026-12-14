import type { ArtistInfo, ArtistInfoStore, RatingFilter, RecommendationGroup, ReleaseAlerts, StoredRating, StoredSong, UserId, UserProfile, UserStore } from "@harmora/core";

/**
 * The part of a Postgres client this store needs. A `pg` Pool or Client fits
 * as is, so this package depends on no particular driver or host.
 */
export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS harmora_users (
     user_id text PRIMARY KEY,
     profile jsonb NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS harmora_songs (
     user_id text NOT NULL REFERENCES harmora_users ON DELETE CASCADE,
     song_id text NOT NULL,
     track jsonb NOT NULL,
     PRIMARY KEY (user_id, song_id)
   )`,
  `CREATE TABLE IF NOT EXISTS harmora_ratings (
     user_id text NOT NULL REFERENCES harmora_users ON DELETE CASCADE,
     song_id text NOT NULL,
     track jsonb NOT NULL,
     value smallint NOT NULL CHECK (value BETWEEN 1 AND 5),
     rated_at bigint NOT NULL,
     PRIMARY KEY (user_id, song_id)
   )`,
  // Public facts about artists, not linked to any user.
  `CREATE TABLE IF NOT EXISTS harmora_artist_info (
     key text PRIMARY KEY,
     info jsonb,
     fetched_at bigint NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS harmora_sessions (
     user_id text NOT NULL REFERENCES harmora_users ON DELETE CASCADE,
     key text NOT NULL,
     value jsonb NOT NULL,
     PRIMARY KEY (user_id, key)
   )`,
  `CREATE TABLE IF NOT EXISTS harmora_accounts (
     platform text NOT NULL,
     account_id text NOT NULL,
     user_id text NOT NULL REFERENCES harmora_users ON DELETE CASCADE,
     PRIMARY KEY (platform, account_id)
   )`,
  // A row only for listeners who asked for new-release alerts.
  `CREATE TABLE IF NOT EXISTS harmora_release_alerts (
     user_id text PRIMARY KEY REFERENCES harmora_users ON DELETE CASCADE,
     since bigint NOT NULL,
     checked_at bigint NOT NULL DEFAULT 0,
     announced jsonb NOT NULL DEFAULT '[]'
   )`,
  // Added later, so existing databases get them too.
  `ALTER TABLE harmora_songs ADD COLUMN IF NOT EXISTS kind text`,
  `ALTER TABLE harmora_songs ADD COLUMN IF NOT EXISTS seen_at timestamptz NOT NULL DEFAULT now()`,
  `ALTER TABLE harmora_ratings ADD COLUMN IF NOT EXISTS kind text`,
  `ALTER TABLE harmora_ratings ADD COLUMN IF NOT EXISTS only_song boolean NOT NULL DEFAULT false`,
  `ALTER TABLE harmora_ratings ADD COLUMN IF NOT EXISTS guilty boolean NOT NULL DEFAULT false`,
];

/** Unrated songs kept per person, newest first. */
const MAX_UNRATED_SONGS = 2000;

const FOREIGN_KEY_VIOLATION = "23503";

type Row = Record<string, unknown>;

/** The stored group, if it is one we know; older rows have none. */
function groupOf(kind: unknown): { group?: RecommendationGroup } {
  return kind === "favorite" || kind === "proxy" || kind === "wildcard" ? { group: kind } : {};
}

/** Persistent `UserStore` on Postgres. Call `migrate` once before first use. */
export class PostgresUserStore implements UserStore {
  readonly #db: Queryable;

  constructor(db: Queryable) {
    this.#db = db;
  }

  /** Creates missing tables. Safe to run on every start. */
  async migrate(): Promise<void> {
    for (const statement of SCHEMA) await this.#db.query(statement);
  }

  async createUser(profile: UserProfile): Promise<void> {
    const rows = await this.#rows(
      `INSERT INTO harmora_users (user_id, profile) VALUES ($1, $2)
       ON CONFLICT DO NOTHING RETURNING user_id`,
      [profile.userId, JSON.stringify(profile)],
    );
    if (rows.length === 0) throw new Error(`User already exists: ${profile.userId}`);
  }

  async getProfile(userId: UserId): Promise<UserProfile | undefined> {
    const [row] = await this.#rows(`SELECT profile FROM harmora_users WHERE user_id = $1`, [userId]);
    return row?.profile as UserProfile | undefined;
  }

  async updateProfile(profile: UserProfile): Promise<void> {
    const rows = await this.#rows(`UPDATE harmora_users SET profile = $2 WHERE user_id = $1 RETURNING user_id`, [
      profile.userId,
      JSON.stringify(profile),
    ]);
    if (rows.length === 0) throw new Error(`Unknown user: ${profile.userId}`);
  }

  async saveSongs(userId: UserId, songs: readonly StoredSong[]): Promise<void> {
    if (songs.length === 0) return;
    // One statement, so a batch is saved whole or not at all. Later entries win.
    const unique = [...new Map(songs.map((s) => [s.songId, s])).values()];
    await this.#forUser(
      userId,
      `INSERT INTO harmora_songs (user_id, song_id, track, kind)
       SELECT $1, item->>'songId', item->'track', item->>'group' FROM jsonb_array_elements($2::jsonb) AS item
       ON CONFLICT (user_id, song_id) DO UPDATE SET track = EXCLUDED.track, kind = EXCLUDED.kind, seen_at = now()`,
      [userId, JSON.stringify(unique)],
    );
    // Songs shown but never rated only matter while their card can still be tapped.
    await this.#forUser(
      userId,
      `DELETE FROM harmora_songs s
       WHERE s.user_id = $1
         AND NOT EXISTS (SELECT 1 FROM harmora_ratings r WHERE r.user_id = s.user_id AND r.song_id = s.song_id)
         AND (s.seen_at < now() - interval '30 days'
              OR s.song_id IN (SELECT q.song_id FROM harmora_songs q
                               WHERE q.user_id = $1
                                 AND NOT EXISTS (SELECT 1 FROM harmora_ratings r WHERE r.user_id = q.user_id AND r.song_id = q.song_id)
                               ORDER BY q.seen_at DESC, q.song_id OFFSET ${MAX_UNRATED_SONGS}))`,
      [userId],
    );
  }

  async listSeenSongs(userId: UserId, since: number): Promise<readonly StoredSong[]> {
    const rows = await this.#rows(
      `SELECT song_id, track, kind FROM harmora_songs
       WHERE user_id = $1 AND seen_at >= to_timestamp($2::double precision / 1000)`,
      [userId, Math.max(0, since)],
    );
    return rows.map((row) => ({ songId: row.song_id as string, track: row.track as StoredSong["track"], ...groupOf(row.kind) }));
  }

  async getSong(userId: UserId, songId: string): Promise<StoredSong | undefined> {
    const [row] = await this.#rows(`SELECT track, kind FROM harmora_songs WHERE user_id = $1 AND song_id = $2`, [
      userId,
      songId,
    ]);
    return row && { songId, track: row.track as StoredSong["track"], ...groupOf(row.kind) };
  }

  async saveRating(userId: UserId, rating: StoredRating): Promise<void> {
    await this.#forUser(
      userId,
      `INSERT INTO harmora_ratings (user_id, song_id, track, value, rated_at, kind, only_song, guilty) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (user_id, song_id)
       DO UPDATE SET track = EXCLUDED.track, value = EXCLUDED.value, rated_at = EXCLUDED.rated_at, kind = EXCLUDED.kind, only_song = EXCLUDED.only_song, guilty = EXCLUDED.guilty`,
      [userId, rating.songId, JSON.stringify(rating.track), rating.value, rating.ratedAt, rating.group ?? null, rating.onlySong ?? false, rating.guilty ?? false],
    );
  }

  async listRatings(userId: UserId, { group, after }: RatingFilter = {}): Promise<readonly StoredRating[]> {
    const rows = await this.#rows(
      `SELECT song_id, track, value, rated_at, kind, only_song, guilty FROM harmora_ratings
       WHERE user_id = $1 AND ($2::text IS NULL OR kind = $2) AND ($3::bigint IS NULL OR rated_at > $3)
       ORDER BY rated_at, song_id`,
      [userId, group ?? null, after !== undefined && Number.isFinite(after) ? after : null],
    );
    return rows.map((row) => ({
      songId: row.song_id as string,
      track: row.track as StoredRating["track"],
      value: Number(row.value) as StoredRating["value"],
      // Drivers return bigint as a string to avoid losing precision.
      ratedAt: Number(row.rated_at),
      ...groupOf(row.kind),
      ...(row.only_song === true ? { onlySong: true } : {}),
      ...(row.guilty === true ? { guilty: true } : {}),
    }));
  }

  async saveSession(userId: UserId, key: string, value: unknown): Promise<void> {
    await this.#forUser(
      userId,
      `INSERT INTO harmora_sessions (user_id, key, value) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value`,
      [userId, key, JSON.stringify(value)],
    );
  }

  async getSession(userId: UserId, key: string): Promise<unknown> {
    const [row] = await this.#rows(`SELECT value FROM harmora_sessions WHERE user_id = $1 AND key = $2`, [
      userId,
      key,
    ]);
    return row?.value;
  }

  async deleteSession(userId: UserId, key: string): Promise<void> {
    await this.#db.query(`DELETE FROM harmora_sessions WHERE user_id = $1 AND key = $2`, [userId, key]);
  }

  async startReleaseAlerts(userId: UserId, since: number): Promise<void> {
    await this.#forUser(
      userId,
      `INSERT INTO harmora_release_alerts (user_id, since) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [userId, since],
    );
  }

  async stopReleaseAlerts(userId: UserId): Promise<void> {
    await this.#db.query(`DELETE FROM harmora_release_alerts WHERE user_id = $1`, [userId]);
  }

  async getReleaseAlerts(userId: UserId): Promise<ReleaseAlerts | undefined> {
    const [row] = await this.#rows(`SELECT since, checked_at, announced FROM harmora_release_alerts WHERE user_id = $1`, [userId]);
    return row && { since: Number(row.since), checkedAt: Number(row.checked_at), announced: row.announced as string[] };
  }

  async updateReleaseAlerts(userId: UserId, changes: { readonly checkedAt?: number; readonly announced?: readonly string[] }): Promise<void> {
    await this.#db.query(
      `UPDATE harmora_release_alerts
       SET checked_at = COALESCE($2::bigint, checked_at), announced = COALESCE($3::jsonb, announced)
       WHERE user_id = $1`,
      [userId, changes.checkedAt ?? null, changes.announced ? JSON.stringify(changes.announced) : null],
    );
  }

  async listDueReleaseAlerts(checkedBefore: number, limit: number): Promise<readonly UserId[]> {
    const rows = await this.#rows(
      `SELECT user_id FROM harmora_release_alerts WHERE checked_at < $1 ORDER BY checked_at, user_id LIMIT $2`,
      [checkedBefore, limit],
    );
    return rows.map((row) => row.user_id as string);
  }

  async deleteUser(userId: UserId): Promise<void> {
    // Songs, ratings, sessions, accounts and alerts go with it through ON DELETE CASCADE.
    await this.#db.query(`DELETE FROM harmora_users WHERE user_id = $1`, [userId]);
  }

  async linkAccount(userId: UserId, platform: string, accountId: string): Promise<void> {
    await this.#forUser(
      userId,
      `INSERT INTO harmora_accounts (platform, account_id, user_id) VALUES ($2, $3, $1)
       ON CONFLICT DO NOTHING`,
      [userId, platform, accountId],
    );
    if ((await this.findUserByAccount(platform, accountId)) !== userId) {
      throw new Error(`Account already linked: ${platform}`);
    }
  }

  async findUserByAccount(platform: string, accountId: string): Promise<UserId | undefined> {
    const [row] = await this.#rows(
      `SELECT user_id FROM harmora_accounts WHERE platform = $1 AND account_id = $2`,
      [platform, accountId],
    );
    return row?.user_id as string | undefined;
  }

  async findAccount(userId: UserId, platform: string): Promise<string | undefined> {
    const [row] = await this.#rows(
      `SELECT account_id FROM harmora_accounts WHERE user_id = $1 AND platform = $2 ORDER BY account_id LIMIT 1`,
      [userId, platform],
    );
    return row?.account_id as string | undefined;
  }

  async #rows(text: string, values: unknown[]): Promise<Row[]> {
    return (await this.#db.query(text, values)).rows as Row[];
  }

  /** Runs a write that references a user, naming the user if they don't exist. */
  async #forUser(userId: UserId, text: string, values: unknown[]): Promise<void> {
    try {
      await this.#db.query(text, values);
    } catch (error) {
      if ((error as { code?: unknown }).code === FOREIGN_KEY_VIOLATION) {
        throw new Error(`Unknown user: ${userId}`, { cause: error });
      }
      throw error;
    }
  }
}

/** Persistent `ArtistInfoStore`. Its table is created by `PostgresUserStore.migrate`. */
export class PostgresArtistInfoStore implements ArtistInfoStore {
  readonly #db: Queryable;

  constructor(db: Queryable) {
    this.#db = db;
  }

  async get(key: string) {
    const { rows } = await this.#db.query(`SELECT info, fetched_at FROM harmora_artist_info WHERE key = $1`, [key]);
    const row = rows[0] as Row | undefined;
    return row && { info: row.info as ArtistInfo | null, fetchedAt: Number(row.fetched_at) };
  }

  async set(key: string, info: ArtistInfo | null, fetchedAt: number): Promise<void> {
    await this.#db.query(
      `INSERT INTO harmora_artist_info (key, info, fetched_at) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET info = EXCLUDED.info, fetched_at = EXCLUDED.fetched_at`,
      [key, info === null ? null : JSON.stringify(info), fetchedAt],
    );
  }
}
