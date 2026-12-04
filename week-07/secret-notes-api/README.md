# Secret Notes API (week 7)

Registration and login with `Bun.password` (Argon2id) and JWTs (`jose`); `GET /api/notes` only for authenticated users; a WebSocket (`/ws`, opened with a one-time ticket) shows who is online.

**Lecture notes:** [week-07/README.md](../README.md) explains every concept in this project step by step.

## Run it

```bash
docker compose up -d        # in the repository root: PostgreSQL
bun install
cp .env.example .env        # or `bun run setup:env` in the repository root
bun run db:setup
bun run dev
```

Runs at http://localhost:8000.

This is one half of a full-stack app; start the other half too: [`secret-notes-client`](../secret-notes-client).

## Scripts

| Command | What it does |
| ------- | ------------ |
| `bun run dev` | Start the API, restarting on every save |
| `bun run start` | Start the API without watching |
| `bun run db:setup` | Create the database tables from `sql/` |
| `bun run typecheck` | Type-check with `tsc` (Bun runs TypeScript but never checks it) |
| `bun run test` | Run the tests (`bun test`) – 18 tests |
| `bun run test:attack` | Crack a stolen users table four ways: plain text, encrypted, SHA-256, Argon2id (about a minute, no database needed) |
| `bun run test:attack:jwt` | Guess a weak `JWT_SECRET` from one token and sign a token for another user; a random 32-byte secret survives the same guesses (no database needed) |

## Configuration

Bun loads `.env` automatically. `.env.example` contains working values for local development:

| Variable | Purpose |
| -------- | ------- |
| `DATABASE_URL` | PostgreSQL connection string; the default points at this week's database in the Docker container |
| `JWT_SECRET` | Key that signs the JWTs: long and random, never the placeholder (`bun run setup:env` generates one) |

`.env` is git-ignored: never commit real secrets.

## Notes

- Types shared with the other half of the app live in [`week-07/shared/`](../shared) and are imported as `@shared/…` (a path alias in `tsconfig.json`). When copying this project elsewhere, copy `shared/` next to it.
