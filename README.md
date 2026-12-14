# Harmora

A music recommendation engine that learns each listener's taste from their favorite songs and 1-5 ratings, and can also suggest music by mood.

The engine is platform-agnostic. Telegram, a website or a mobile app are thin adapters on top of the core library.

## Layout

- `packages/core`: recommendation engine (profiles, scoring, feedback)
- `packages/providers`: music data sources behind a common interface (Deezer and MusicBrainz)
- `packages/storage`: storage interface with in-memory and database implementations
- `adapters/telegram`: the Telegram bot

## Development

Requires Node 24+ and pnpm.

```sh
pnpm install
pnpm check   # typecheck + tests
```

## Try it on live data

```sh
pnpm smoke "Googoosh" "Ebi"
```

Without a key it uses MusicBrainz only.

## Telegram bot

Get a token from @BotFather, then:

```sh
TELEGRAM_BOT_TOKEN=... pnpm --filter @harmora/telegram start
```

Without `WEBHOOK_URL` it polls, which suits local use. `DATABASE_URL` (Postgres) keeps data across restarts. `AUTO_PREVIEW=1` plays each song's 30 second preview under its card by itself and removes it when the card moves on or the song is rated; it is off by default because every card looked at costs a preview lookup. All settings are listed in `adapters/telegram/src/main.ts`.

### Deploy

The `Dockerfile` runs on any container host. For Render, create a Blueprint from this repository (`render.yaml`) and enter the two secrets when asked. A free web service sleeps when idle, so the first reply after a pause takes about a minute.

## Workflow

Work on a branch, open a pull request, and merge only when CI is green.

## Inline mode

Type `@HarmoraBot song name` in any chat to share a song card; with nothing typed it lists your liked songs. Turn it on once in @BotFather with `/setinline`.
