# Backup and Restore

> Status: implemented in M0 (Phase 1, 2026-08-24). `scripts/backup.sh` and
> `scripts/restore.sh` exist and were exercised end to end against a live
> stack: back up → delete all rows → restore → confirm the rows returned.
>
> Two details the scripts add beyond the commands below:
>
> - `backup.sh` verifies each dump with `pg_restore --list` before reporting
>   success, so a corrupt dump fails loudly instead of looking fine.
> - `backup.sh` runs under `umask 077`, so every dump and media archive it
>   writes is readable by the account that ran it and nobody else, and each run
>   also tightens older `cyclefit-*.dump` / `media-*.tar.gz` files in the same
>   directory to `0600`. See "Backup file permissions".
> - `restore.sh` is confirmation-gated against a non-empty database. For
>   scripted disaster recovery and restore drills, set `CYCLEFIT_RESTORE_YES=1`
>   to skip the prompt.
> - `restore.sh` validates both supplied archives before mutation and resets the
>   application schemas before loading the dump, applies newer migrations while
>   application writers remain stopped, then restores media and starts the
>   stack. Objects introduced after an older backup cannot survive and collide
>   with migration replay.
>
> Note: `docker compose exec -T` consumes stdin even when the command needs
> none. Any script that mixes it with an interactive `read` must redirect those
> calls from `/dev/null`, or the prompt silently hits EOF — this bit
> `restore.sh` during its first drill.

## What to back up

1. **Postgres** — the actual data: users, workouts, cycles, Exercise Knowledge
   Base, `ai_runs`, everything. Only this is worth restoring from a
   database-aware dump (crash-consistency caveat below).
2. **Media** — files under `MEDIA_STORAGE_PATH` (workout/inspiration media).
   Not in Postgres; back up separately.
3. **`.env`** — secrets (`AUTH_SECRET`, `POSTGRES_PASSWORD`, `AI_GATEWAY_API_KEY`).
   Store encrypted or offline, never alongside plaintext DB/media backups, and
   never committed to git. Keep the copy taken before a secret rotation until
   the rotation has fully landed: restoring an older dump against a newer
   `AUTH_SECRET` still signs everyone out, and the overlap key a rotation needs
   is the value in the previous copy. The procedure is
   `docs/TRUENAS_DEPLOYMENT.md` "Rotating `AUTH_SECRET`".

## Database backup — pg_dump (custom format)

Custom format (`-Fc`) is required, not plain SQL: it's compressed, supports
selective/parallel restore, and is what `pg_restore --list` inspects for
verification.

```bash
docker compose exec -T postgres pg_dump \
  -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc \
  > "${CYCLEFIT_BACKUP_PATH}/cyclefit-$(date +%Y%m%dT%H%M%S).dump"
```

`-T` (no pseudo-tty) is required when piping `docker compose exec` output to a
file — without it the dump can get corrupted with terminal control bytes.

### Backup file permissions

A dump holds every user's data; the media archive holds their uploads. Neither
should be readable by other accounts on the host.

`scripts/backup.sh` sets `umask 077` and, after a successful run, runs
`chmod 600` on every `cyclefit-*.dump` and `media-*.tar.gz` in the backup
directory, so dumps written before this behaviour existed are fixed by the next
backup without a separate step. A file the running account does not own cannot
be changed by it; the script then prints a warning (the new backup is still
complete) and the owner must run `chmod 600` on it once. The restore scripts
read the files as the same account, so nothing else needs access. Keep the
backup directory itself owned by the account that runs the script
(TRUENAS_DEPLOYMENT.md "Dataset layout"), and do not widen it to the Postgres
container's UID: nothing in the scripts writes to it from inside a container.

If you copy backups off the host, preserve the mode (`rsync -a`, not `cp`
through a world-readable share).

## Media backup

```bash
tar -C "${CYCLEFIT_MEDIA_PATH}" -czf \
  "${CYCLEFIT_BACKUP_PATH}/media-$(date +%Y%m%dT%H%M%S).tar.gz" .
```

`rsync` to a second dataset/host is an acceptable alternative to `tar` for
large media sets (incremental, resumable):

```bash
rsync -a --delete "${CYCLEFIT_MEDIA_PATH}/" /mnt/<pool>/backups/cyclefit-media/
```

## scripts/backup.sh / scripts/restore.sh (M0 deliverable)

Implemented wrappers around the commands above so operators don't hand-type flags:

- `scripts/backup.sh` — runs the `pg_dump` and media `tar` commands, names
  output with a timestamp, writes into `CYCLEFIT_BACKUP_PATH`, and exits
  non-zero on any step failure (fail loud, don't leave a silent partial backup).
- `scripts/restore.sh` — takes a dump path (and optionally a media archive
  path), validates both, and restores them against a target Postgres. It has a
  confirmation gate before replacing a non-empty application schema.

Run `scripts/backup.sh` before **every** migration against real data — a
failed or bad migration is much cheaper to recover from with a same-day dump
than from a nightly cron backup.

## Restore

### Fresh volume (disaster recovery / new host)

```bash
./scripts/restore.sh \
  /path/to/cyclefit-<timestamp>.dump \
  /path/to/media-<timestamp>.tar.gz
```

The script replaces the `public` and `drizzle` schemas before restoring, then
applies migrations newer than the dump before starting any application writer.
This is intentionally destructive and is what makes an older backup exact:
`pg_restore --clean` alone only removes objects named in that archive, allowing
objects from newer or failed migrations to survive. Confirm the target database
name at the prompt.

### Restore drill (do this periodically, not just when something breaks)

A backup you've never restored is unverified. Drill on a throwaway
volume/dataset, not production:

```bash
# spin up an isolated postgres against a scratch data dir/volume
docker compose -f docker-compose.yml run --rm \
  -v /tmp/cyclefit-restore-drill:/var/lib/postgresql/data \
  postgres &  # or a separate compose project name to avoid touching prod volumes

# restore the latest dump into it, then sanity-check row counts / a few
# known records, then tear the scratch instance down
```

The exact throwaway-instance mechanics depend on the final compose setup from
M0 — the invariant that must hold is: restore into something that is not the
production volume/dataset, verify data, then discard.

## Never `TRUNCATE ... CASCADE` on this schema

`TRUNCATE` does **not** honour `ON DELETE SET NULL`. It empties every table with
a foreign key into the target, transitively. Because `exercises.created_by`
references `users`, this:

```sql
-- DON'T
TRUNCATE users CASCADE;
```

also empties `exercises`, `exercise_embeddings`, and every exercise join table
— roughly 3,240 catalogue rows plus a multi-minute embedding backfill, silently,
from a command that reads like "clear the accounts". Postgres does say so, in a
`NOTICE` that is easy to miss:

```
NOTICE:  truncate cascades to table "exercise_embeddings"
```

Use `DELETE` instead. It honours the foreign-key action and merely nulls
`created_by`:

```sql
-- DO
DELETE FROM sessions;
DELETE FROM auth_challenges;
DELETE FROM user_credentials;
DELETE FROM user_invites;
DELETE FROM user_profiles;
DELETE FROM users;
```

`e2e/support/reset-database.ts` does exactly this, and is worth copying for any
ad-hoc reset. And take a backup first (`./scripts/backup.sh`) — that is the
actual safety net, not the choice of statement.

## Backup verification

Don't wait for a real restore to find out a dump is bad — inspect it:

```bash
pg_restore --list /path/to/cyclefit-<timestamp>.dump
```

A healthy dump lists every expected table/sequence/index. An empty or
truncated listing (or a non-zero exit code) means the backup is bad — treat it
as no backup and re-run immediately.

## Retention (suggestion, not enforced by tooling)

- Daily dumps kept 7 days, weekly kept 4-8 weeks, monthly kept longer — adjust
  to your actual change rate and storage budget.
- Always keep the last dump taken immediately before any schema migration,
  regardless of the rotation above, until the migration has been running
  cleanly for a few days.

## TrueNAS ZFS snapshots — supplement, not a replacement

ZFS snapshots on the `postgres` dataset are cheap and useful as a second
safety net (fast rollback of the whole dataset), but they are **crash-
consistent, not transaction-consistent**: a snapshot taken mid-write can
capture Postgres in the same state as a hard power-loss, which Postgres's WAL
replay generally handles, but which you cannot selectively restore (single
table, cross-version) or verify with `pg_restore --list`. Always keep
`pg_dump` backups as the primary, application-aware backup; use ZFS snapshots
as an additional layer (e.g. before risky ops), not the only one.
