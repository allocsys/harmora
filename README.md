# Harmora

A music recommendation engine that learns each listener's taste from their favorite songs and 1-5 ratings, and can also suggest music by mood.

The engine is platform-agnostic. Telegram, a website or a mobile app are thin adapters on top of the core library.

## Layout

- `packages/core`: recommendation engine (profiles, scoring, feedback)
- `packages/providers`: music data sources behind a common interface (Last.fm and MusicBrainz)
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
LASTFM_API_KEY=your-key pnpm smoke "Googoosh" "Ebi"
```

Without a key it uses MusicBrainz only.

## Telegram bot

Get a token from @BotFather, then:

```sh
TELEGRAM_BOT_TOKEN=... LASTFM_API_KEY=... pnpm --filter @harmora/telegram start
```

Without `WEBHOOK_URL` it polls, which suits local use. `DATABASE_URL` (Postgres) keeps data across restarts. All settings are listed in `adapters/telegram/src/main.ts`.

### Deploy

The `Dockerfile` runs on any container host. For Render, create a Blueprint from this repository (`render.yaml`) and enter the two secrets when asked. A free web service sleeps when idle, so the first reply after a pause takes about a minute.

## Workflow

Work on a branch, open a pull request, and merge only when CI is green.
