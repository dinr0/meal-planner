# Meal Planner — standalone re-platform

ReciMe-parity meal planner: weekly plan (breakfast/lunch/dinner/snack), own
recipe collection + cookbooks, grocery list auto-built from planned recipes,
social import (URL/text/photo/video), snap-a-meal photo nutrition, Ask the
Chef AI bot, Premium **$4.99/mo or $29.99/yr** with a 7-day free trial
(**test mode — no payment is processed**; store billing connects at launch
via the RevenueCat webhook stub), free tier = 3 social + 3 photo imports,
and the built-in **World Top 100** cookbook.

This is a faithful re-implementation of the Muse-runtime original
(`~/workspace/ts-spaces/meal-planner/`, read-only reference) as a standard
Node + Postgres web app. Same 31 actions, same request/response shapes,
same UI — only the runtime coupling was replaced (see
`../ARCHITECTURE.md`).

## Stack

- Node 20+, TypeScript, Express 5 — one origin serves the Vite-built client
  + `POST /actions` + `GET /blobs/:key` + `GET /health` +
  `POST /webhooks/revenuecat`
- Postgres via Drizzle (`pg-core` + `pg`); SQL migrations in
  `server/src/migrations/`
- React 19 + Vite + Tailwind 4 client
- Blob storage: local disk (default) or S3-compatible (`BLOB_STORAGE=s3`)
- AI: OpenAI behind `OPENAI_API_KEY`; without a key every AI action returns
  a structured `AI_NOT_CONFIGURED` error and the client shows a graceful
  message — never a crash, never a paid call

## Run locally

```bash
cp .env.example .env        # set DATABASE_URL to your Postgres
npm ci
npm run db:migrate          # applies server/src/migrations/*.sql
npm run db:seed             # World Top 100: 100 recipes / 568 steps / 100 photos (idempotent)
npm run build               # server tsc + client vite build
npm start                   # serves on $PORT (default 3000)
```

Dev (server with tsx + Vite dev server with /actions + /blobs proxied):

```bash
npm run dev                 # terminal 1: API on :3000
npm run dev:client          # terminal 2: Vite on :5173
```

## Verify (§7 checklist)

```bash
npm run typecheck
npm run build
curl localhost:3000/health
# {"ok":true,"db":"ok"}
# Every /actions call needs X-Device-Id (see "Per-device isolation"
# below); without it the server answers 400 DEVICE_ID_REQUIRED.
D=11111111-1111-4111-8111-111111111111   # any UUID per device
curl -s -X POST localhost:3000/actions -H 'content-type: application/json' \
  -H "X-Device-Id: $D" \
  -d '{"action":"listRecipes","args":{}}' | head -c 300
# 100 recipes
curl -s -X POST localhost:3000/actions -H 'content-type: application/json' \
  -H "X-Device-Id: $D" \
  -d '{"action":"chatWithChef","args":{"message":"What can I cook with chicken?"}}'
# without OPENAI_API_KEY: {"error":{"code":"AI_NOT_CONFIGURED", ...}}
npm run db:seed   # second run adds 0
```

## Per-device isolation (Dec 1, 2026 — ARCHITECTURE.md §9)

Every install gets an anonymous device ID (`crypto.randomUUID`,
stored in `localStorage` as `meal-planner-device-id`, sent as the
`X-Device-Id` header on every `/actions` call). The server scopes all
user-owned data by it: subscription/trial, free-import counters (3
social + 3 photo), own recipes, cookbooks, plan entries, grocery items.
Two installs never see each other's data; a reinstall (fresh ID)
starts with a fresh, empty account — there is no sign-in and no
recovery of a previous install's data.

Shared catalog stays shared: the seeded World Top 100 recipes +
cookbook (`device_id NULL`) are visible to every device. Consequences:
a device cannot edit or delete World Top 100 recipes (they belong to
every install); `deleteAccount` deletes only that device's rows and
leaves the catalog intact; the daily `addrecipe` cron sends
`X-Device-Id: system` and writes shared catalog rows. The RevenueCat
webhook applies an event only to the account whose `device_id` matches
the event's `app_user_id` — set `app_user_id` to the device ID when the
RevenueCat SDK is configured, or purchases will not land.

## Env vars

See `.env.example` (names only, no values). Required: `DATABASE_URL`.
Required in production: `SESSION_SECRET`. `OPENAI_API_KEY` enables the AI
features (import, nutrition, snap-a-meal, Ask the Chef, photo generation);
TheMealDB photo fetch works without a key. `REVENUECAT_WEBHOOK_SECRET`
enables `POST /webhooks/revenuecat`; without it the endpoint returns
`BILLING_NOT_CONFIGURED`.

## Store identity

- **Package name (Android):** `com.dinr0.mealplanner` — anchored to
  Dinero's Play developer name "Dinr0", not domain-derived (the
  simmerandstory.com domain is not yet owned). Use this as the Capacitor
  `appId` and the RevenueCat app reference when wrapping / wiring store
  billing. Do not use `com.simmerandstory.*` or any other placeholder.

## Deploy

- Docker: `docker build -t meal-planner .` then run with `DATABASE_URL` set.
  NOTE: the Dockerfile's `CMD` starts the server only — run
  `node dist/server/migrate.js && node dist/server/seed.js` once against
  the target database first (or override the container command), otherwise
  the tables are empty and the 100 recipes/photos are missing.
- Render: `render.yaml` blueprint (web service + Postgres). The
  `startCommand` runs `npm run db:migrate && npm run db:seed && npm start`,
  so migrate + seed happen automatically on every boot — no manual step
  after deploy. The seed is idempotent (a re-run adds 0 recipes) and
  re-stores the 100 dish photos into `BLOB_DIR` on every boot, which is
  what keeps photos working on Render's ephemeral disk.

### Deploy (Render free tier) — `render.free.yaml`

Same blueprint with `plan: free` for the web service and Postgres ($0).
What changed and why:

- **Seed on boot is now in the base `render.yaml` too** (fixed Dec 1 — it
  previously ran only `node dist/server/index.js`, so a fresh Render
  database would have served an empty app with no recipes or photos).
- **One free Postgres per Render workspace.** Deploy this app in its own
  workspace, or share one Postgres instance between the two apps — see
  `~/workspace/apps-launch/free-deploy-runbook.md` §3 (the two apps must
  NOT share a single database as-is: both migrate scripts use a
  `migrations` table and the same `0001_init.sql` filename).
- **Free Postgres expires 30 days after creation** (14-day grace to
  upgrade, then Render deletes it with all data). Free web services sleep
  after 15 min idle (~1 min cold start) and share 750 free instance
  hours/month per workspace. Full limits + verification commands:
  `~/workspace/apps-launch/free-deploy-runbook.md`.

## Notes / known limits

- Seed photos are the real TheMealDB dish photos, recovered from the
  runtime blob store (`server/data/seed/blobs/`, 100 files).
- `backfillRecipePhotos` / `generateRecipePhoto`: TheMealDB fetch works
  without a key; generated illustrations need `OPENAI_API_KEY` and are
  skipped gracefully without one (World Top 100 dishes never get a
  generated stand-in — they wait for a real photo).
- Video import (`readVideoFrames`) needs `ffmpeg`/`ffprobe` on the host;
  without them it returns a clean `FFMPEG_NOT_AVAILABLE` error and the
  client falls back to the screenshot-import guidance.
