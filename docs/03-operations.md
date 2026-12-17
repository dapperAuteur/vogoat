# Operations runbook

Commands BAM runs from the repository root. Nothing here prints a secret; values come from the
dashboards named, and this file never holds one.

## Production migrations

**Automatic (the usual way).** `.github/workflows/migrate-production.yml` runs `pnpm db:migrate:prod`
(`scripts/migrate.ts`, Drizzle's migrator over `@neondatabase/serverless`) on every push to `main` that
changes `src/db/migrations/**`, `scripts/migrate.ts` or `drizzle.config.ts`, and on demand: GitHub →
Actions → **Migrate production database** → **Run workflow** (branch `main`). It reads one repository
secret, `NEON_DIRECT_URL`, and passes it to the script as `DATABASE_URL_UNPOOLED`, the first name the
script reads. Two runs never overlap (`concurrency: migrate-production`), a missing secret fails the job
with an `::error::` line naming it, and the job summary shows the trigger, the migrate step's result, the
number of rows in `drizzle.__drizzle_migrations` before and after, the migration files in the repo and
the rows in that table. A second run applies nothing: the migrator skips every migration already
recorded there.

Vercel deploys the same push in parallel, so keep migrations additive (new tables, new nullable
columns): the old code keeps working while the job runs, and pages that need a brand-new column answer
500 only until it finishes (about a minute). Seeds stay manual: `pnpm db:seed` is not a post-deploy step.

**Set the secret once** (no value is pasted or printed). The Neon project is the one in the repository
variable `NEON_PROJECT_ID`: `proud-water-34564219`. Use the branch production reads
(`neon branches list --project-id proud-water-34564219` lists them; the production branch's compute host,
`ep-...`, is the host in Vercel's production database variable). If that branch is not called `main`, put
its name in place of `main` below.

```bash
neon connection-string main --project-id proud-water-34564219 \
  | gh secret set NEON_DIRECT_URL --repo dapperAuteur/vogoat
```

`neon connection-string` prints the direct (unpooled) string unless `--pooled` is passed; its host has
no `-pooler` in it. Add `--database-name <name> --role-name <role>` if the project has more than one. If
the CLI says its stored session was rejected, sign in again with the command it prints.

**Manual fallback** (from the repo, Neon CLI signed in; nothing written to a file):

```bash
cd /Users/bam/Code_NOiCloud/ai-builds/claude/vogoat
git checkout main && git pull --ff-only
export DATABASE_URL_UNPOOLED="$(neon connection-string main --project-id proud-water-34564219)"
pnpm db:migrate:prod
unset DATABASE_URL_UNPOOLED
```

`pnpm db:migrate:prod` reads only the shell, and `DATABASE_URL_UNPOOLED` is the first name the script
reads, so the export decides which database is migrated. Expected output: `Using DATABASE_URL_UNPOOLED
(host …<the host's domain, ending in neon.tech>)`, then `Applying migrations from ./src/db/migrations`,
then `Migrations applied.`, exit 0. With no database variable set it prints `No database URL in the
shell.` and exits 1 before connecting.

The second fallback, when the production string is already in a gitignored `.env.prod` (node parses the
file itself; never `source` it, the `&` in Neon strings breaks the shell): `pnpm db:migrate:prod:file`,
same expected output.

**Check by query** (read-only), the migrations Neon has recorded:

```bash
psql "$(neon connection-string main --project-id proud-water-34564219)" -X -A -t \
  -c "select id, created_at from drizzle.__drizzle_migrations order by id"
```

The `created_at` of the last row equals the last entry's `when` in
`src/db/migrations/meta/_journal.json`.
