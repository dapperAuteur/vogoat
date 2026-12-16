# VO GOAT (repo: vogoat)

**The daily voiceover game.** Stylized VO GOAT in all user-facing surfaces (BAM, 2026-09-01);
code, package, and repo stay `vogoat`. One shared voice recipe a day: everyone gets the same recipe,
the same mundane micro-script, the same cartoon creature. Record your take (audio only), submit
your best, collect the creature, share the card. VO = voiceover. GOAT = greatest of all time.
The mascot is a goat.

- **Status:** live in production at [vogoat.witus.online](https://vogoat.witus.online); the daily loop works end to end. What is left: [`ROADMAP.md`](ROADMAP.md).
- **PRD (read first):** [`docs/01-prd.md`](docs/01-prd.md), decisions locked 2026-08-30.
- **Design:** [`docs/02-design-directions.md`](docs/02-design-directions.md); direction B
  "Field Guide" chosen 2026-08-31. Tokens live in `src/app/globals.css` behind
  `<html data-direction>` so other directions can be A/B tested later.
- **Seed data:** [`data/voice-recipes.csv`](data/voice-recipes.csv) (all 11,664 voice recipes),
  [`data/literary-devices.csv`](data/literary-devices.csv) (251 devices for the admin Workshop).
- **Domain:** `vogoat.witus.online`, a WitUS ecosystem product; sign-in via
  `accounts.witus.online`.

The voice-parameter method adapts Rudolf Laban's effort taxonomy as popularized for voice work
by Darren McStay (Improve Your Voice); VoGoat's scripts and materials are original.

## Local development

Zero setup: with no `DATABASE_URL`, the app runs on an embedded Postgres (PGlite) stored in
`./.data/pglite` and applies its own migrations on first use.

```
pnpm install
cp .env.example .env.local   # optional; everything has a dev default
pnpm dev                     # http://localhost:3050
```

| Script | What it does |
|---|---|
| `pnpm dev` / `pnpm build` / `pnpm start` | Next.js on port 3050 |
| `pnpm check` | typecheck + lint + unit tests |
| `pnpm test:e2e` | Playwright: the critical flows (landing, sign-in, record to submit, archive, admin gating) plus an axe accessibility sweep. Needs `pnpm exec playwright install chromium` once |
| `pnpm test` | Vitest: recipe id mapping against the CSV, schema invariants on an in-memory Postgres |
| `pnpm db:generate` | Drizzle migration from `src/db/schema/*` into `src/db/migrations/` |
| `pnpm db:seed` | Idempotent seed: 251 literary devices + script batch 01 as `candidate` (safe on Neon) |
| `pnpm db:seed:dev` | Local only: marks candidates `backlog` on the embedded database so dailies can be assembled before triage; refuses to run against Neon |
| `pnpm db:migrate` | Apply migrations to the Neon URL in `.env.local` (PGlite migrates itself) |
| `pnpm db:migrate:prod:file` / `pnpm db:migrate:prod` | Same against `.env.prod` (node parses the file) / against the shell's `DATABASE_URL`; production runs on merge, see [docs/03-operations.md](docs/03-operations.md) |

`GET /api/health` reports `{ ok, data: { db: "pglite" | "neon" } }`.

**The voice promise:** a bold banner pinned under the founder price promo in the sticky header, plus a full notice directly above the footer on every page, states that no AI listens to, analyzes, or trains on recordings and that every recording is deleted after 30 days on every plan, linking to `/voice-data`. An end-to-end assertion keeps it from disappearing again.

**Guild:** `/guild` (signed in; `/menagerie` permanently redirects there) shows every plate you have performed with playback of each past recording while its audio lives, silhouettes for missed days, current and best runs, and Goat milestones at 7/30/100; free-plan audio expires at 30 days via a daily cron but plates and runs are forever.

**Archive:** `/archive` lists every past specimen and `/day/<date>` is its own public, indexable page (creature plate, the eight-wheel recipe, the line everyone read, per-day OG image). Today's daily is never in the archive, so the surprise holds.

**Paid tiers:** `/upgrade` sells lifetime, monthly, and annual; `/practice` is the paid practice room, any of the 11,664 recipes on demand with nothing counted against the daily.

**Sharing:** after submitting, copy the spoiler-free text card or mint an unguessable, revocable audio link; `/s/[slug]` (noindex) plays the take with the script as its transcript, keeps the card alive after audio expiry, and carries a report form on every page.

**Help:** `/how-to` is a guide per thing a player can do (play today, sign in, takes, share, Guild, archive, practice, upgrade, privacy), each with numbered steps and a slot for a walkthrough video; paste a YouTube id into `src/lib/how-to/guides.ts` to fill one.

**Announcements:** players opt in from the Guild; `/admin/campaigns` writes and sends them through Mailgun, every message carries a one-click `/unsubscribe/<token>` link, and a campaign can only be sent once.

**Failures:** 500s show a branded screen with a reference code, a Try again, and a way back to today; every server and client error lands in `/admin/errors` with that same reference. 

**Admin:** the `ADMIN_EMAIL` account sees an Admin link in the header to the console hub: `/admin/dailies` (runway, extend the queue, approve/reroll/swap; the daily cron emails when approved days drop below 7), `/admin/scripts` is the §8 triage ritual in-app `/admin/workshop` is the daily literary-device writing practice (shuffled no-repeat cycle through the seeded devices, entries private and saved forever, a flag sends an entry to script triage), `/admin/creatures` vets the placeholder animal art (use / backlog / never; animals stay live unless marked never so the daily cannot go dark), `/admin/cashapp` verifies Cash App lifetime claims, `/admin/analytics` answers what players use versus avoid (the PRD funnel, habit, streaks), `/admin/billing` shows whether the money plumbing is connected, `/admin/errors` shows how and why things failed, and `/admin/roadmap` renders this repo's ROADMAP.md. Every admin route 404s for everyone else.

**Sign-in:** production is Sign in with WitUS only (`accounts.witus.online`); the button
appears once `WITUS_OIDC_CLIENT_ID` is set. In development, `/sign-in` also offers a magic
link whose URL prints to the dev server console (development never sends real email, even
with Mailgun configured). The account matching `ADMIN_EMAIL` becomes admin at first sign-in.

**Continue as \<name\>:** `/sign-in` renders immediately and, in parallel, asks the IdP
whether this browser already has a WitUS session. If it answers, the button relabels itself
"Continue as \<name\>"; the click still runs the full OIDC flow, so the name is display copy
and never a credential. A blocked, failed or timed-out check is completely invisible — which
is the normal outcome in Safari and Firefox, where the IdP's cookie is third-party.

**Sign out vs. sign out of WitUS everywhere** (BAM, 2026-10-29): **Sign out** ends only the
VO GOAT session and lands on `/goodbye`; the WitUS session and other WitUS apps stay signed in.
**Sign out of WitUS everywhere** (shown under the header when SSO is configured) destroys the
VO GOAT session first, then ends the shared session at `accounts.witus.online`, which returns
you to the VO GOAT home page. Other WitUS apps stay signed in until you sign out of them; the
help text next to the control says so. Without `WITUS_OIDC_CLIENT_ID` "Continue as" and the
"everywhere" control stay dark and only the local Sign out appears.

Environment variables are documented in [`.env.example`](.env.example). Deploy, Neon, the
WitUS OIDC client, Blob, Stripe, Mailgun, Turnstile and PostHog are operator steps in
`plans/user-tasks/01-provision-infrastructure.md` (local, gitignored queue).

`/upgrade` sells lifetime ($103.29, or $100 via Cash App Pay), monthly ($10.60), and annual ($103.29, unlocked after 100 founders); Stripe webhooks keep `user.plan` true. Paid plans and admin get the `/practice` room, take downloads any time (free plans can download within 24 hours of recording), and the founder badge; audio (practice takes included) is deleted after 30 days on every plan. Browsers cannot record MP3, so kept takes and saved practice takes are converted to MP3 (44.1 kHz mono, 128 kbps) on the device before their one upload (`src/lib/audio/`, `@breezystack/lamejs`, loaded only at Keep); a browser that cannot convert uploads its original recording instead, and downloads are named by the stored type. `/voice-data` states the voice-data promise in plain language and `/about` credits the method (Laban; popularized by Darren McStay). Checkout accepts Stripe promotion codes; public pages carry canonical URLs, OG/Twitter cards, and landing JSON-LD. Report submissions are rate-limited and Turnstile-guarded once keys exist; Analytics follow the ecosystem PostHog standard (`src/lib/analytics/`): one shared US project with every event tagged `app: vogoat`, memory-only persistence (no cookies, so no consent banner), no autocapture or session recording, a first-party `/ingest` proxy, typed funnel events in the browser (`events.ts`), and profile-free server events for sign-in, sign-up, checkout, purchase, and downloads (`server.ts`). Vercel Web Analytics counts page views alongside it. Both stay inert until `NEXT_PUBLIC_POSTHOG_KEY` is set and the app is rebuilt.

Every page carries the WitUS ecosystem footer (sibling products, the Rise Wellness callout
verbatim per `gemini/witus/public/brand/footer-recipe.md`, terms/privacy/contact).

## Contributing / working in this repo

Process rules live in [`CLAUDE.md`](CLAUDE.md) (identity, invariants, and the shared WitUS
rules block). Branch hygiene: work happens on `feat/…` branches, BAM merges to `main`.
Activate the guard hook once per clone:

```
git config core.hooksPath .githooks
```
