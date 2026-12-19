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

`scripts/backup.sh` archives the media one of two ways. With
`CYCLEFIT_MEDIA_PATH` set to a directory it can read (a bind mount, as on the
VM: `/srv/cyclefit/media`), it runs `tar` on the host. Otherwise the media is in
compose's named volume, `cyclefit_media`, and it streams the archive out of a
one-off `docker compose run --rm --no-deps` container that mounts that volume,
the way `scripts/restore.sh` writes it back. That works whether `web` is running
or stopped.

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

Order of a restore: check the media archive, start Postgres, wait up to a minute
for it (stopping, with nothing changed, if it never accepts connections),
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
— several thousand catalogue rows plus a multi-minute embedding backfill, silently,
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

`scripts/backup-nightly.sh` is what cron runs. In order, it:

1. Runs `scripts/backup.sh`, which writes a dump and a media archive and
   checks that the dump decodes in full. Files are written as `*.partial` and
   renamed only when complete, and the script names the two it wrote. If this
   fails, nothing else runs.
2. Sends exactly those two files to the first restic repository (MinIO on the
   LAN), then forgets old nightly snapshots: 14 daily, 8 weekly, 12 monthly.
3. Does the same for the second repository (Backblaze B2), when
   `CYCLEFIT_OFFSITE2_ENV` names one. A failure of the first does not stop the
   second from being tried.
4. Prunes the local copies, only once that night's copy is in the first
   repository and that repository holds the seed. It keeps every file from the
   last 14 days, then the newest of each month for 12 months. With no first
   env file, or when the first copy fails, nothing local is deleted. The second
   repository never decides this.
5. On Sunday (`CYCLEFIT_SWEEP_WEEKDAY`, ISO weekday, UTC), whatever the copies
   did, runs the ledger sweep (`pnpm sweep:ledger` in `web`) and then
   `restic check` against each repository that took that night's copy. A failed
   sweep does not stop the checks.

A failure in steps 2 to 5 is recorded and the run carries on; at the end the run
exits non-zero if any step failed. Every run, good or failed, rewrites
`${CYCLEFIT_BACKUP_PATH}/.last-nightly` with one line:

```text
2026-12-13T08:31:04Z status=ok step=done dump=cyclefit-20261213T033000.dump offsite=ok prune=ok sweep=skipped offsite2=ok
```

`step` is `done` after a good run, otherwise the first step that failed (or the
one running when the script stopped). Each repository field is `ok`, `failed`
or `skipped`. `prune` is `ok`, `no-seed` or `skipped`; `sweep` is `ok`,
`failed` or `skipped` (not the sweep day).

To read the last run by hand:

```bash
cat /srv/cyclefit/backups/.last-nightly
find /srv/cyclefit/backups/.last-nightly -mmin +1500   # prints the path if stale
```

### Settings

The nightly script reads two optional lines from the repository `.env`. Compose
never passes them to a container. Both are unset on a development machine,
which then behaves as before: a missing first env file only means the backup
stays on that machine.

| Setting                  | What it does                                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CYCLEFIT_HEARTBEAT_URL` | Ping address for the failure alert below. Setting it makes the first repository **expected**: a missing first env file is then a failure, not a skip.                                 |
| `CYCLEFIT_OFFSITE2_ENV`  | Path of the second repository's env file, `~/.config/cyclefit/b2/offsite.env` on the VM. Setting it makes the second repository expected: a missing or incomplete file fails the run. |

An env file that exists but lacks one of its four keys fails that repository's
copy in every case. The run goes on to the other repository and the sweep.

`backup.sh`, `backup-nightly.sh` and `restore.sh` all `source` the `.env` file
as shell. A value with a space, `$`, a quote or a backtick must be quoted, in
single quotes when it holds a `$`: `CYCLEFIT_HEARTBEAT_URL='https://...'`.

### Failure alert (heartbeat)

With `CYCLEFIT_HEARTBEAT_URL` set, a run that gets past the lock and can create
its state directory and log ends by requesting it. A run that cannot even do
that (a full disk, a read-only path) sends nothing, and the missing heartbeat
raises the alert once the grace period runs out. The request is:

- After a good run, in which every expected repository took the night's copy,
  the address itself.
- After a failed run, the address with `/fail` appended, with the status line as
  the request body, so the alert names the step that failed without waiting for
  the grace period.

The address is a secret: anyone who has it can report a good night. The script
passes it to `curl` in a config read from standard input (never as an argument
another account could see in `ps`), never writes it to the log or
`.last-nightly`, and does not export it to restic or `curl`. (`backup.sh` reads
`.env` for itself, so its own Docker commands carry it in their environment,
which only this account and root can read.) The request has a
10-second limit and three retries. Whether it succeeds or not, the run's exit
code stays what it was; a failed ping only logs `WARNING: the heartbeat could
not be sent.`

A run that cannot take the nightly lock exits before any of this and sends
nothing. That is deliberate: the run holding the lock reports for the night. A
night with no run at all (cron stopped, VM down) sends nothing either; the check's
grace period turns that silence into an alert.

Owner setup, once:

1. Create a healthchecks.io account and one check: period 1 day, grace 2
   hours. Add an email or phone notification.
2. Put the check's ping address in the repository `.env` on the VM as
   `CYCLEFIT_HEARTBEAT_URL`.
3. Run the nightly script once by hand and confirm the check shows a ping. Then
   prove the alert: rename the second repository's env file, run once, confirm
   the failure notification arrives, and rename the file back.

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

### First repository: MinIO on the LAN (off the VM, not off-site)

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

**This copy is not off-site.** The MinIO at `192.168.0.199` runs on the same
physical TrueNAS server as the VM. It survives losing the VM, but not losing the
server, its disks or the building. The second repository below is the off-site
copy.

### Second repository: Backblaze B2 (off-site)

A second, independent restic repository at Backblaze B2, with its own password
and its own key. The nightly script backs the same two files up to it after the
first repository. It is a second backup, not a `restic copy` of the first: both
repositories use restic's S3 backend, and restic reads one set of `AWS_*`
credentials per run, so copying between two S3 providers with different keys
would need rclone. Sending two local files twice is simpler.

The env file lives in its own directory, `~/.config/cyclefit/b2/offsite.env`.
The script uses a `ca.pem` found beside whichever env file it is given, so a
private CA added for MinIO later can never be applied to Backblaze.

**Delete protection.** restic's documentation recommends reaching Backblaze B2
through its S3-compatible API rather than restic's native B2 backend, which is
why the repository URL below starts with `s3:`. Through the S3 backend restic
only hides the files it no longer needs (pruned data, its own lock files); B2
keeps each hidden version until a lifecycle rule removes it. restic's own
recommendation is the lifecycle "Keep only the last version of the file", which
removes a hidden version after one day.

This project keeps hidden versions for 30 days instead. The VM is the thing most
likely to be compromised, and it holds the key; the aim is that nothing stored
on the VM can permanently delete the Backblaze copy within 30 days. The cost is
storage for up to 30 days of pruned data, which is small here. Two settings
give that:

- The bucket's lifecycle rule keeps prior (hidden) versions of a file for 30
  days. Through the S3-compatible endpoint, a delete without a version ID does
  not remove data; it hides the file, and the hidden version goes 30 days later.
- The VM's application key cannot delete file versions (no `deleteFiles`
  capability) and cannot change the bucket's settings or lifecycle. Whether
  restic can prune with such a key is not yet known; the restricted-key check
  below settles it.

Owner steps, before any host work:

1. Create a Backblaze account. Confirm the current storage price at sign-up.
   Create a private bucket with a unique name, default encryption on, and a
   lifecycle rule that keeps prior versions for 30 days.
2. Create an application key limited to that bucket that can list, read and
   write files but **cannot delete** them. Note the key ID, the key, and the
   bucket's S3 endpoint (`s3.<region>.backblazeb2.com`).
3. Choose a new restic password for this repository and store it in a password
   manager. It must not be the MinIO repository's password. Without it this copy
   cannot be restored. This step is not optional.
4. Hand the values over through the secret prompt, or type them on the VM
   yourself.

Host steps, on the VM:

1. Write `~/.config/cyclefit/b2/offsite.env`, mode 600, in the same format as
   the MinIO file:

   ```text
   RESTIC_REPOSITORY=s3:https://s3.<region>.backblazeb2.com/<bucket>
   RESTIC_PASSWORD=<the new password from owner step 3>
   AWS_ACCESS_KEY_ID=<key ID>
   AWS_SECRET_ACCESS_KEY=<key>
   ```

   If restic reports a region error, add `AWS_DEFAULT_REGION=<region>` (the
   region in the endpoint name).

2. Initialise and seed it. The one-off modes take the repository from
   `CYCLEFIT_OFFSITE_ENV`, and a value on the command line wins over one in
   `.env`. The seed sends every retained local file once, so run it by hand,
   not inside the nightly window:

   ```bash
   CYCLEFIT_OFFSITE_ENV=~/.config/cyclefit/b2/offsite.env ./scripts/backup-nightly.sh --init-offsite
   CYCLEFIT_OFFSITE_ENV=~/.config/cyclefit/b2/offsite.env ./scripts/backup-nightly.sh --check-offsite
   ```

3. Add `CYCLEFIT_OFFSITE2_ENV=/home/<user>/.config/cyclefit/b2/offsite.env` to
   the repository `.env`, then run the nightly script once by hand as cron
   would. `.last-nightly` should end in `offsite2=ok`.
4. Run the restricted-key check below.

**Restricted-key check (do this during setup).** restic's documentation says
`forget` and `prune` need read, write and delete access to a repository in
general. No documentation confirms whether Backblaze lets a key without
`deleteFiles` hide a file through the S3 API, which is what each of restic's
deletes becomes here, or that a bucket-limited key needs no further capability
for restic's bucket calls. Prove it on the real bucket, with the pinned restic
version, by one `forget --prune` run:

```bash
b2=~/.config/cyclefit/b2/offsite.env
r() {
  docker run --rm --user "$(id -u):$(id -g)" --env-file "$b2" \
    -e RESTIC_CACHE_DIR=/cache -v ~/.cache/cyclefit-restic:/cache \
    -v /srv/cyclefit/backups:/backups:ro restic/restic:0.19.1 "$@"
}
r backup --tag delete-test /backups/.last-nightly
r snapshots --tag delete-test            # note the snapshot ID
r forget <snapshot-id> --prune           # must exit 0
r snapshots --tag delete-test            # must list nothing
r --no-lock list locks                   # must print nothing: restic removed its lock
r check                                  # must report no errors
```

Then, in the Backblaze web console:

- The application key's capabilities must not include `deleteFiles`,
  `writeBuckets` or any bucket-retention or lifecycle capability.
- With hidden files shown, the objects the prune removed must appear as hidden
  versions, not be gone.

If `init`, `backup` or `check` fails with an access error on the bucket itself,
the key may need `listBuckets`; add only that and try again.

**If prune fails with the restricted key**, put a full key for the bucket on
the VM (`deleteFiles` included, still without `writeBuckets` or any lifecycle
capability), keep the 30-day hidden-version lifecycle, and record in "Prod
record" below that this weaker setup is in use. What it still protects against:
deletes made through restic, and any S3 delete call without a version ID, only
hide files, so those files stay recoverable for 30 days. What it does not
protect against: someone who uses the key to delete file versions explicitly.
Those are gone at once, and the lifecycle rule does not stop it.

### Prod record

- **Schedule installed:** 2026-10-21 on `cyclefit-vm`, crontab above.
- **First repository:** the owner's MinIO on the LAN, `s3:http://192.168.0.199:9000/cyclefit-backup`.
  - It runs on the same physical TrueNAS server as the VM, so it is off the VM but not off-site. Where older notes call it the off-host copy, read that as off the VM only.
  - The S3 API has no TLS, so there is no `ca.pem`. restic encrypts the data before it leaves the VM, and S3 request signing never sends the secret key.
  - The console is on port 9002.
  - The bucket key is a MinIO service account described as "cyclefit nightly backups (restic)".
- **Seed:** snapshot of the 76 files on the host, 2026-10-21.
- **First full nightly run:** 2026-10-21 21:42Z, `status=ok offsite=ok prune=ok`. The local prune went from 78 files to 52, and `restic check` found no errors.
- **Restore drill:** 2026-10-21. The latest nightly snapshot was restored from MinIO into a throwaway `pgvector/pgvector:0.8.6-pg17`. It held 60 tables and 39,522 rows, every table's count equal to prod.
- **Second repository (Backblaze B2):** not set up yet. Record the bucket, the seed, the first run with `offsite2=ok`, the restricted-key check and the B2 restore drill here once done.

Re-run the drill after any Postgres image change and at least every few months.

#### Incident: the Sunday sweep failed for seven weeks unnoticed

- **What failed:** the Sunday ledger sweep, on all seven Sundays from 2026-10-25 to 2026-12-06. Each time `pnpm sweep:ledger` stopped with `ERR_MODULE_NOT_FOUND` for `/app/src/server/workouts/ledger-sweep.ts`: the runtime image did not ship `src/server/workouts`.
- **What still worked:** the dump and the copy to MinIO succeeded every night.
- **What it cost:** the nightly script then stopped at the failed sweep, so the weekly `restic check` did not run after 2026-10-21.
- **Why nobody knew:** nothing alerted on a failed run, and each night's `.last-nightly` overwrote the previous one.
- **Found:** 2026-12-12, reading `~/.local/state/cyclefit/nightly.log` on the VM.
- **Fixed:** the sweep in the change that added `src/server/workouts` to the image. The nightly script now sends a failure alert (see "Failure alert (heartbeat)"), and a failed sweep no longer stops the weekly checks.

### Restoring from either repository

From the first repository (MinIO):

```bash
./scripts/backup-nightly.sh --restore-offsite /tmp/cyclefit-offsite
# The latest nightly dump and archive are under /tmp/cyclefit-offsite/backups/.
# Restore them with scripts/restore.sh as in "Restore" above.
```

This uses the same env file, certificate and cache as the nightly run. For an
older snapshot, list them with `--check-offsite` and run restic's
`restore <snapshot-id>` the same way.

From the second repository (Backblaze B2), for example when the TrueNAS server
itself is lost, point `CYCLEFIT_OFFSITE_ENV` at the B2 env file. A value on the
command line wins over one in `.env`:

```bash
CYCLEFIT_OFFSITE_ENV=~/.config/cyclefit/b2/offsite.env ./scripts/backup-nightly.sh --check-offsite
CYCLEFIT_OFFSITE_ENV=~/.config/cyclefit/b2/offsite.env ./scripts/backup-nightly.sh --restore-offsite /tmp/cyclefit-b2
# The latest nightly dump and archive are under /tmp/cyclefit-b2/backups/.
```

On a new machine, recreate the B2 env file first from the password manager (the
restic password) and the Backblaze console (a key that can read the bucket).
Then restore the files with `scripts/restore.sh` as in "Restore" above, or into
a throwaway Postgres as in the restore drill. The B2 restore drill uses the same
override: `--restore-offsite` with `CYCLEFIT_OFFSITE_ENV` pointed at the B2
file, then the drill's row-count comparison.

If a file was pruned or removed in the last 30 days, it is still in the bucket as
a hidden version. Bring it back with Backblaze's own tools before running restic
against the repository; the exact way to unhide a file was not confirmed when
this was written, so check Backblaze's current documentation.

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
