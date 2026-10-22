# Backup and Restore

> Status: implemented in M0 (Phase 1, 2026-08-24). `scripts/backup.sh` and
> `scripts/restore.sh` exist and were exercised end to end against a live
> stack: back up → delete all rows → restore → confirm the rows returned.
>
> Two details the scripts add beyond the commands below:
>
> - `backup.sh` reads each dump back in full with `pg_restore` before reporting
>   success, so a corrupt or truncated dump fails loudly instead of looking
>   fine. See "Backup verification" for why `--list` is not that check.
> - `backup.sh` runs under `umask 077`, so every dump and media archive it
>   writes is readable by the account that ran it and nobody else, and each run
>   also tightens older `cyclefit-*.dump` / `media-*.tar.gz` files in the same
>   directory to `0600`. See "Backup file permissions".
> - `restore.sh` is confirmation-gated against a non-empty database. For
>   scripted disaster recovery and restore drills, set `CYCLEFIT_RESTORE_YES=1`
>   to skip the prompt.
> - `restore.sh` validates both supplied archives before mutation (the database
>   dump is fully decoded, not just listed). Against a non-empty database it then
>   stops web and writes a verified safety copy of the current data, resets the
>   application schemas, loads the dump, applies newer migrations while
>   application writers remain stopped, runs the assisted-records repair, then
>   restores media and starts the stack. Objects introduced after an older
>   backup cannot survive and collide with migration replay.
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
selective/parallel restore, and is what `pg_restore` can read back to verify
the dump.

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

### The dump and the media archive are not one moment

`scripts/backup.sh` dumps the database first and archives the media volume
afterwards, with the app still running, so the archive is taken minutes after
the dump (longer as the volume grows). The two files are each internally
consistent and do not describe the same instant.

Two columns hold a path into the media volume, relative to its root:
`exercise_media.storage_path` (nullable; a row that only links to a third-party
video has none) and `inspiration_media.storage_path` (never null). A restore can
therefore bring back a row whose file is not in the archive; the media route
answers that file with a 404, so one exercise still or one inspiration card shows
as broken. The opposite, a file with no row, is unused disk and harms nothing.

What opens the gap in today's order (dump, then archive): deleting an
inspiration removes its rows first and its directory second
(`deleteInspiration`), so a delete that lands between the two steps leaves a row
in the dump and no file in the archive. It is a window of minutes at 03:30 local
time, so it is rare.

Taking the archive first does not cure it, it moves the hole. An upload, a
URL-resolved file and `pnpm media:fetch` all write the file before the row
(`stageMedia` then `attachStaged`; "files first, rows second" in the fetch), so
with the archive first a file written after the archive started whose row is
committed before the dump leaves a row without its file. A gap-free pair needs
writes stopped or a single volume snapshot of the database and the media, which
this setup does not do; the cost is a handful of broken images, and the restore
drill below counts them so a large number is noticed.

To repair a missing file after a restore: an inspiration is deleted and added
again; exercise images come back by running `pnpm media:fetch`, which skips files
already on the volume and downloads only the absent ones.

## scripts/backup.sh / scripts/restore.sh (M0 deliverable)

Implemented wrappers around the commands above so operators don't hand-type flags:

- `scripts/backup.sh` — runs the `pg_dump` and media `tar` commands, names
  output with a timestamp, writes into `CYCLEFIT_BACKUP_PATH`, and exits
  non-zero on any step failure (fail loud, don't leave a silent partial backup).
- `scripts/restore.sh` — takes a dump path (and optionally a media archive
  path), validates both, and restores them against a target Postgres. It has a
  confirmation gate before replacing a non-empty application schema, and keeps a
  safety copy of what it replaces.

Run `scripts/backup.sh` before **every** migration against real data — a
failed or bad migration is much cheaper to recover from with a same-day dump
than from a nightly cron backup. The schedule itself is under "Nightly schedule" below.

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

Order of a restore: check the media archive, start Postgres, wait for it,
decode the whole dump, count the tables, confirm (non-empty target only), stop
web, write the safety copy, replace the schemas, load the dump, migrate, repair,
restore media, start the stack.

The dump is loaded with `--no-owner --no-privileges`, so a backup taken under one
`POSTGRES_USER` restores into a server set up with another (a new machine, a
renamed role). The app uses a single role, so nothing is lost by this. A drill on
2026-10-21 found the restore failing on every `ALTER ... OWNER` without it.

Run a restore under `tmux` or `screen` on TrueNAS, so a dropped shell does not
interrupt it. If it is interrupted anyway (Ctrl-C, hang-up, `kill`), the script
prints the same put-back message as for a failure.

**Safety copy.** When the target database is not empty, the script writes
`cyclefit-pre-restore-<timestamp>.dump` (mode `0600`) into
`CYCLEFIT_BACKUP_PATH` (default `./backups`) and reads it back in full before
dropping anything. If that copy cannot be written or read, nothing has been
changed: the script starts web again (if it was running) and exits non-zero. An
empty target gets no copy. The final output prints the copy's path; delete it once the restore is
verified, since it holds every user's data.

**If the restore stops after the schemas may have been replaced** (a failure or
a signal during the drop, load, migrate, repair or media step), the script exits
non-zero with web stopped. It prints which step stopped and how to get the
previous data back. For an ordinary restore:

```text
ERROR: the restore stopped during the 'migrate' step (exit 1); the application schemas may have been replaced.
The web service is stopped.
The database is incomplete.
The previous database was saved to: <backups>/cyclefit-pre-restore-<timestamp>.dump
Put it back with:
  CYCLEFIT_RESTORE_YES=1 <repo>/scripts/restore.sh "<backups>/cyclefit-pre-restore-<timestamp>.dump"
```

If the step was repair or media, the dump was loaded and migrated, so the message
says so and asks you to finish that step and run `docker compose up -d` before
rolling anything back; the put-back command is then offered only as the
alternative. Against an empty target it says there was nothing to put back; fix
the cause and run the restore again.

A put-back is itself a restore of a non-empty database, so it takes a new safety
copy first. If a put-back (a dump named `cyclefit-pre-restore-*.dump`) fails, the
message names the dump you were putting back as the unchanged one to retry:

```text
The dump you were putting back is unchanged: <that dump>. Fix the cause and run the same command again:
  CYCLEFIT_RESTORE_YES=1 <repo>/scripts/restore.sh "<that dump>"
A copy of the state before this attempt was saved to: <backups>/cyclefit-pre-restore-<timestamp>.dump
```

The new copy holds the half-restored database, not your old data. Delete it once
the put-back has succeeded.

If the safety copy cannot be written or read back, nothing has been changed: the
script says "Nothing was changed", starts web again only if it was running before
the restore began (otherwise it says web stays stopped), and exits non-zero. A
failed put-back names the dump you were putting back in that case too.

**Assisted-records repair.** After migrating, the script runs
`scripts/repair-assisted-records.sql`. A dump taken before the
assisted-exercises migration needs it, because the migration cannot write the
least-assistance records itself (`docs/TRUENAS_DEPLOYMENT.md`). The script is
idempotent and inserts only where a record is missing, so on a newer dump it
changes nothing.

### Restore drill (do this periodically, not just when something breaks)

A backup you've never restored is unverified. Drill on a throwaway
volume/dataset, not production:

```bash
cd ~/cyclefit
drill=$(mktemp -d /tmp/cyclefit-drill.XXXXXX)
./scripts/backup-nightly.sh --restore-offsite "$drill"     # or copy a local dump
dump=$(ls -1 "$drill"/backups/cyclefit-2*.dump | sed -n 1p)

# A throwaway postgres from the prod image, with no network and no prod volume.
image=$(docker compose config --images | grep -iE 'postgres|pgvector' | sed -n 1p)
docker run -d --name cyclefit-drill --network none \
  -e POSTGRES_PASSWORD="$(openssl rand -hex 16)" "$image"
docker exec cyclefit-drill createdb -U postgres drill   # once pg_isready passes
docker exec -i cyclefit-drill pg_restore -U postgres -d drill \
  --no-owner --no-acl --exit-on-error < "$dump"

# Exact row counts per table; run the same query against prod and diff the two.
q="select table_schema||'.'||table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_schema not in ('pg_catalog','information_schema') and table_type='BASE TABLE' order by 1"
docker exec cyclefit-drill psql -U postgres -d drill -At -c "$q" > "$drill/drill.txt"
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "$1"' sh "$q" > "$drill/prod.txt"
diff "$drill/prod.txt" "$drill/drill.txt" && echo "row counts match"

# Media rows whose file is not in the restored archive (see "The dump and the
# media archive are not one moment"). Unpack the archive beside the drill, list
# every stored path from the restored database, and count the ones with no file.
media=$(ls -1 "$drill"/backups/media-2*.tar.gz | sed -n 1p)
mkdir "$drill/media" && tar -C "$drill/media" -xzf "$media"
docker exec cyclefit-drill psql -U postgres -d drill -At -c \
  "select storage_path from exercise_media where storage_path is not null
   union all select storage_path from inspiration_media" > "$drill/media-paths.txt"
total=0; missing=0
while IFS= read -r path; do
  total=$((total + 1))
  [ -f "$drill/media/$path" ] || { missing=$((missing + 1)); echo "missing: $path"; }
done < "$drill/media-paths.txt"
echo "$missing of $total media rows have no file"

docker rm -f cyclefit-drill && rm -rf -- "$drill"
```

The invariant: restore into something that is not the production volume or
dataset, verify the data, then discard it. Prod rows written after the dump
show up as small differences; compare against a fresh dump if that matters.

The missing-file count is expected to be 0 or a handful: a delete that landed
between the dump and the archive leaves one row behind. A count that is large,
or that grows from drill to drill, means the media archive is incomplete or its
paths no longer match the database (a changed `MEDIA_STORAGE_PATH` layout), and
the backup is not safe to rely on. Rows with no file are broken images, not lost
data; the repair is under "The dump and the media archive are not one moment".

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

Don't wait for a real restore to find out a dump is bad — decode it in full.
`backup.sh` and `restore.sh` both do this with the pinned Postgres container's
`pg_restore`; to check a file by hand:

```bash
docker compose exec -T postgres pg_restore --file=/dev/null \
  < /path/to/cyclefit-<timestamp>.dump
```

Exit code 0 means every block of the archive was read. A non-zero exit means the
backup is bad — treat it as no backup and re-run immediately.

`pg_restore --list` is not a sufficient check. It reads only the archive's table
of contents, which sits at the start of the file, so a dump cut off partway
through its data still lists cleanly and exits 0. Only a full decode reads the
data blocks and fails on the missing end of file.

## Nightly schedule

`scripts/backup-nightly.sh` is what cron runs. In order, stopping at the first
failure, it:

1. Runs `scripts/backup.sh`, which writes a dump and a media archive and
   checks that the dump decodes in full. Files are written as `*.partial` and
   renamed only when complete, and the script names the two it wrote.
2. Sends exactly those two files to the off-host restic repository, then
   forgets old nightly snapshots: 14 daily, 8 weekly, 12 monthly.
3. Prunes the local copies, only once that night's copy is off the host. It
   keeps every file from the last 14 days, then the newest of each month for
   12 months. With no off-host env file, or when the copy fails, nothing local
   is deleted.
4. On Sunday (`CYCLEFIT_SWEEP_WEEKDAY`, ISO weekday, UTC), runs the ledger
   sweep (`pnpm sweep:ledger` in `web`) and then `restic check`.

Every run, good or failed, rewrites `${CYCLEFIT_BACKUP_PATH}/.last-nightly`
with `status=ok|failed` and the step it stopped at, and a failed step exits
non-zero. Nothing alerts on a failure. To check that the schedule is alive,
look for `status=ok` in a line newer than a day:

```bash
cat /srv/cyclefit/backups/.last-nightly
find /srv/cyclefit/backups/.last-nightly -mmin +1500   # prints the path if stale
```

`backup.sh` and `restore.sh` share a lock (`~/.local/state/cyclefit/backup.lock`),
so a deploy's manual backup, the nightly run and a restore never touch the
database at once. A second one waits up to 15 minutes.

### Crontab (the VM runs in UTC)

```cron
# 08:30 UTC is 03:30 CDT / 02:30 CST.
30 8 * * * cd /home/thien/cyclefit && ./scripts/backup-nightly.sh >> /home/thien/.local/state/cyclefit/nightly.log 2>&1
```

Create the log directory once with `mkdir -p ~/.local/state/cyclefit`. To see
how the last run went, read `.last-nightly` and the end of that log.

### Off-host copy (restic to S3, MinIO here)

restic runs from its pinned Docker image (`CYCLEFIT_RESTIC_IMAGE`, default
`restic/restic:0.19.1`), so nothing is installed on the host. It encrypts
everything with the repository password and stores repeated data only once.

1. Create a bucket. Create an access key whose policy allows only that bucket.
   restic needs to list, read, write and delete in it:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": ["s3:GetBucketLocation", "s3:ListBucket"],
         "Resource": ["arn:aws:s3:::<bucket>"]
       },
       {
         "Effect": "Allow",
         "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
         "Resource": ["arn:aws:s3:::<bucket>/*"]
       }
     ]
   }
   ```

   The MinIO community console only browses objects; it has no key or policy
   screens. Use `mc` instead: `mc alias set <alias> <url>` (it prompts for the
   admin user and password), `mc mb --ignore-existing <alias>/<bucket>`, then
   `mc admin user svcacct add <alias> <admin user> --policy policy.json --json`.
   MinIO no longer ships `mc` images or binaries, so build it once with
   `go install github.com/minio/mc@latest` in a `golang` container and delete
   it afterwards. Write the key from the JSON output straight into the env file
   in step 3 rather than printing it.

2. Generate the restic password and **save it in a password manager first**.
   Without it the repository cannot be read. A copy that exists only on the VM
   is lost with the VM.
3. Write `~/.config/cyclefit/offsite.env`, mode 600. Use Docker env-file
   format: `KEY=value`, no quotes, no `export`.

   ```text
   RESTIC_REPOSITORY=s3:https://<host>:<port>/<bucket>
   RESTIC_PASSWORD=<the password from step 2>
   AWS_ACCESS_KEY_ID=<access key>
   AWS_SECRET_ACCESS_KEY=<secret key>
   ```

   If the endpoint uses a self-signed certificate, put its CA as
   `~/.config/cyclefit/ca.pem`. The script hands that file to restic. If the
   MinIO region is not `us-east-1`, add `AWS_DEFAULT_REGION=<region>`.

4. Run `./scripts/backup-nightly.sh --init-offsite` once. It creates the
   repository and sends every file already on the host as a snapshot tagged
   `seed`. The first nightly prune can then delete old local files without
   losing them, and the nightly retention never forgets the seed. Until a seed
   snapshot exists, the nightly run prunes nothing and records `prune=no-seed`.
   If the seed upload fails part-way, run `--init-offsite` again: it reuses the
   repository the first attempt created.
5. Run `./scripts/backup-nightly.sh --check-offsite` to list the snapshots and
   verify the repository.

The secrets reach restic only through `--env-file`, never as command
arguments. Keep `offsite.env` out of every backup and every repository.

If MinIO runs on the same TrueNAS box as the VM, this copy survives losing the
VM but not losing the box. A TrueNAS Cloud Sync task or MinIO replication to
another site covers that.

### Prod record

- **Schedule installed:** 2026-10-21 on `cyclefit-vm`, crontab above.
- **Off-host repository:** the owner's MinIO on the LAN, `s3:http://192.168.0.199:9000/cyclefit-backup`.
  - The S3 API has no TLS, so there is no `ca.pem`. restic encrypts the data before it leaves the VM, and S3 request signing never sends the secret key.
  - The console is on port 9002.
  - The bucket key is a MinIO service account described as "cyclefit nightly backups (restic)".
- **Seed:** snapshot of the 76 files on the host, 2026-10-21.
- **First full nightly run:** 2026-10-21 21:42Z, `status=ok offsite=ok prune=ok`. The local prune went from 78 files to 52, and `restic check` found no errors.
- **Restore drill:** 2026-10-21. The latest nightly snapshot was restored from MinIO into a throwaway `pgvector/pgvector:0.8.6-pg17`. It held 60 tables and 39,522 rows, every table's count equal to prod.

Re-run the drill after any Postgres image change and at least every few months.

### Restoring from the off-host copy

```bash
./scripts/backup-nightly.sh --restore-offsite /tmp/cyclefit-offsite
# The latest nightly dump and archive are under /tmp/cyclefit-offsite/backups/.
# Restore them with scripts/restore.sh as in "Restore" above.
```

This uses the same env file, certificate and cache as the nightly run. For an
older snapshot, list them with `--check-offsite` and run restic's
`restore <snapshot-id>` the same way.

### Retention outside the schedule

- Always keep the last dump taken immediately before any schema migration until
  the migration has run cleanly for a few days. A pre-migration dump older than
  14 days survives the local prune only as its month's newest file, so copy it
  aside if it matters.
- `restore.sh` writes its safety copies as `cyclefit-pre-restore-*.dump` in the
  same directory as the regular backups. A prune glob of `cyclefit-*.dump` also
  matches them, and "latest by name" (`ls cyclefit-*.dump | tail -1`) picks one,
  because `p` sorts after the digits of `cyclefit-2…`. The nightly script prunes with `cyclefit-2*.dump` and sends only the files `backup.sh` reports writing, so a safety copy is neither deleted by the rotation nor sent as the night's backup. Delete safety copies by hand once a
  restore is verified.

## TrueNAS ZFS snapshots — supplement, not a replacement

ZFS snapshots on the `postgres` dataset are cheap and useful as a second
safety net (fast rollback of the whole dataset), but they are **crash-
consistent, not transaction-consistent**: a snapshot taken mid-write can
capture Postgres in the same state as a hard power-loss, which Postgres's WAL
replay generally handles, but which you cannot selectively restore (single
table, cross-version) or verify with a `pg_restore` decode. Always keep
`pg_dump` backups as the primary, application-aware backup; use ZFS snapshots
as an additional layer (e.g. before risky ops), not the only one.
