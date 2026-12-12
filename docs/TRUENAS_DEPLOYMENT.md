# TrueNAS SCALE Deployment

> Status: implemented in M0 (Phase 1, 2026-08-24). `Dockerfile`,
> `docker-compose.yml`, `.env.example`, `scripts/backup.sh`, and
> `scripts/restore.sh` all exist. Every command below was executed against a
> real Docker Engine 29.4 / Compose v5.1 stack — build, migrate, health,
> persistence across `down`/`up`, backup, and restore — with the corrections
> from that run folded in.
>
> Deployed for real on 2026-09-13, in a VM on a TrueNAS SCALE box rather than on
> the host's own Docker — see "VM variant" below for what that shape changes.
> Still unverified **on the TrueNAS host itself**: the `/mnt/<pool>` dataset and
> UID guidance remains intended-path until someone runs it there.

## Prerequisites

- TrueNAS SCALE with Docker/Apps support enabled (SCALE ships Docker + the
  `docker compose` CLI under the Apps stack — use shell access, not the Apps
  catalog UI, since CycleFit is a custom compose project).
- `git` available on the TrueNAS shell (or clone elsewhere and rsync the repo).
- Outbound network access: to pull base images (Node, `pgvector/pgvector`) and
  to reach your self-hosted OmniRouter endpoint (LAN or reverse-proxied — see
  OmniRouter section below).
- A pool with free space for Postgres data, media uploads, and backups.

## Dataset layout

Never hardcode a pool name in docs, scripts, or compose files — every TrueNAS
install has a different pool name. Recommended layout, substituting your pool:

```
/mnt/<pool>/apps/cyclefit/postgres/   # Postgres data dir bind mount
/mnt/<pool>/apps/cyclefit/media/      # uploaded media + fetched exercise animations
/mnt/<pool>/apps/cyclefit/backups/    # pg_dump + media archive output
```

Create as TrueNAS datasets (not plain directories) so you get per-dataset ZFS
snapshots. Ownership: match the container's runtime UID, do not `chmod 777`.
The `web` image runs as a non-root user (per ARCHITECTURE.md); the `postgres`
image (`pgvector/pgvector`, Debian-based) runs Postgres as UID 999 by default.
Confirm the actual UID baked into your build/image tag and `chown -R` the
corresponding dataset to it, e.g.:

```bash
chown -R 999:999 /mnt/<pool>/apps/cyclefit/postgres
chown -R 1001:1001 /mnt/<pool>/apps/cyclefit/media
chown -R "$(id -u):$(id -g)" /mnt/<pool>/apps/cyclefit/backups
```

UID 1001 is the `cyclefit` user created by `Dockerfile`. The backup dataset is
host-written by `scripts/backup.sh`, so it belongs to the account that runs that
script rather than to either container.

### VM variant (the verified shape)

Running the stack in a VM on the TrueNAS box, instead of on the host's Docker,
is supported and is what the 2026-09-13 deploy used: Ubuntu 26.04 LTS,
4 vCPU, 8 GiB RAM, a single 80 GB VirtIO disk (root LVM grown to the disk with
`growpart` + `lvextend -r`), Docker Engine 29 and the Compose plugin from
Docker's own apt repo rather than the distribution packages. Give it 8 GiB: the
image build peaks at 3–4 GB and a 4 GiB VM is uncomfortably tight.

With one disk there are no per-app datasets. The bind mounts are ordinary
directories on the root filesystem, with the same ownership rules as above:

```bash
mkdir -p /srv/cyclefit/{postgres,media,backups}
chown -R 999:999 /srv/cyclefit/postgres && chmod 700 /srv/cyclefit/postgres
chown -R 1001:1001 /srv/cyclefit/media
chown -R "$(id -u):$(id -g)" /srv/cyclefit/backups
```

Point `CYCLEFIT_DATA_PATH` / `CYCLEFIT_MEDIA_PATH` / `CYCLEFIT_BACKUP_PATH` at
those three paths. Snapshots then live one level down: TrueNAS snapshots the
zvol backing the VM's disk, so the per-dataset snapshot schedule above does not
apply — snapshot the zvol instead. A zvol snapshot is only crash-consistent for
Postgres, so keep taking application-consistent dumps with `scripts/backup.sh`
and treat the zvol snapshot as the whole-machine restore point.

## First deploy

```bash
git clone <your-fork-or-repo-url> cyclefit
cd cyclefit

cp .env.example .env

# Generate secrets — never reuse example values in production.
openssl rand -base64 32   # -> AUTH_SECRET
openssl rand -hex 24      # -> POSTGRES_PASSWORD (hex: it sits unescaped inside
                          #    DATABASE_URL, where base64's + and / do not)
# Paste both into .env (CHANGE_ME placeholders), then edit the rest of the
# env reference table below (APP_URL, PASSKEY_*, AI_*, CYCLEFIT_*_PATH).

./scripts/build-image.sh
docker compose run --rm web node scripts/db-migrate.ts
docker compose up -d

# Seed the Exercise Knowledge Base from the Excel workbook (spec §11). The
# workbook is gitignored and is in no image layer, so the path has to be a host
# file bind-mounted into the one-off container — a bare filename resolves inside
# the container and is not there.
docker compose run --rm \
  -v "$PWD/Functional+Fitness+Exercise+Database+(version+2.9).xlsx:/app/catalog.xlsx:ro" \
  web pnpm import:exercises /app/catalog.xlsx
# A clean first run reports 3242 rows seen, 3240 created, 2 skipped, 0 failed.

# Optional: fetch the exercise animations onto YOUR machine (see the note below).
docker compose exec web node scripts/fetch-exercise-media.ts
```

Migrations run explicitly, never on container boot (ARCHITECTURE.md
Deployment) — `web` does not auto-migrate at startup.

### Cloning a private repo

A read-only GitHub deploy key is the least-privileged way in. Generate the pair
on the deployment host (`ssh-keygen -t ed25519 -f ~/.ssh/github-deploy`), copy
the public half to a machine that already holds GitHub credentials, and register
it there:

```bash
gh repo deploy-key add github-deploy.pub --title cyclefit-vm --repo <owner>/<repo>
```

If the clone authenticates and then hangs with no transfer progress — port 22
egress is filtered often enough that this is worth trying before debugging the
key — route SSH over 443 in the host's `~/.ssh/config`:

```
Host github.com
  Hostname ssh.github.com
  Port 443
  User git
  IdentityFile ~/.ssh/github-deploy
  IdentitiesOnly yes
```

### Exercise media is fetched, never shipped

The animations are © Gym visual and this repository has no right to
redistribute them (docs/DATA_SOURCES.md). They are in no image layer and no
registry push; the command above downloads them onto your machine, into your
media dataset, for your own use. If you redistribute a CycleFit deployment with
the files inside it, you need a licence from Gym visual first.

Sizing: the 45 exercises that match the dataset today cost about 5 MB. The
whole dataset, if a future catalog import matched all of it, is on the order of
140 MB. Either way it is small beside Postgres — plan the media dataset around
your own workout photos and videos, not around this.

The same dataset holds the inspiration inbox's uploads, under
`inspirations/<entry id>/`, at up to 60 MB per video and 12 MB per image
(docs/INSPIRATION_PIPELINE.md). Deleting an entry deletes its file; nothing
prunes an entry you keep, so that directory grows with how much you save. Those
files are private per account and, unlike the animations, are worth having in
the snapshot and backup schedule.

Skipping it entirely is a supported state: every exercise shows the placeholder
glyph, which is already what 3,195 of the 3,240 do.

## Environment reference

All values are placeholders. Never commit a real `.env`.

| Variable                                                                       | Purpose                                                                                                                                                                                                                                                                                                                                                         | Example / default                                      |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `APP_URL`                                                                      | Public origin the app is served at; also the passkey/session origin.                                                                                                                                                                                                                                                                                            | `https://cyclefit.example.com`                         |
| `CYCLEFIT_PORT`                                                                | Host port mapped to `web`'s container port.                                                                                                                                                                                                                                                                                                                     | `3000`                                                 |
| `CYCLEFIT_BIND_ADDRESS`                                                        | Host interface that port is published on (compose-only). Unset keeps every interface. See "Binding the app port".                                                                                                                                                                                                                                               | `0.0.0.0` (default)                                    |
| `AUTH_SECRET`                                                                  | Session/cookie signing secret.                                                                                                                                                                                                                                                                                                                                  | `CHANGE_ME` (32-byte base64)                           |
| `SETUP_TOKEN`                                                                  | Optional. While the instance has no users, registering the first (administrator) account requires this value, typed into the invite-code field. Unset leaves that registration open. 16-200 characters. Has no effect once any user exists. See "Closing the first-user window".                                                                                | unset                                                  |
| `WORKOUT_PREPARATION_PREVIOUS_KEY`                                             | Rotation overlap for time-budget preparation proofs only. Holds the outgoing `AUTH_SECRET` so a shorter workout already queued on a phone still verifies when it syncs. Unset in normal operation; set only during a rotation and removed after the drain window — see "Rotating `AUTH_SECRET`".                                                                | unset                                                  |
| `PASSKEY_RP_ID`                                                                | WebAuthn Relying Party ID — must be the bare domain, no scheme/port.                                                                                                                                                                                                                                                                                            | `cyclefit.example.com`                                 |
| `PASSKEY_RP_NAME`                                                              | Human-readable name shown in the OS passkey prompt.                                                                                                                                                                                                                                                                                                             | `CycleFit`                                             |
| `PASSKEY_ORIGIN`                                                               | Exact origin passkey ceremonies must match — scheme + domain (+port if non-443).                                                                                                                                                                                                                                                                                | `https://cyclefit.example.com`                         |
| `POSTGRES_USER`                                                                | Postgres role for the app.                                                                                                                                                                                                                                                                                                                                      | `cyclefit`                                             |
| `POSTGRES_PASSWORD`                                                            | Postgres role password.                                                                                                                                                                                                                                                                                                                                         | `CHANGE_ME`                                            |
| `POSTGRES_DB`                                                                  | Database name.                                                                                                                                                                                                                                                                                                                                                  | `cyclefit`                                             |
| `DATABASE_URL`                                                                 | Full connection string; hostname is the compose service name `postgres`, not `localhost`.                                                                                                                                                                                                                                                                       | `postgres://cyclefit:CHANGE_ME@postgres:5432/cyclefit` |
| `DB_STATEMENT_TIMEOUT_MS`                                                      | Optional. Ceiling in ms on any single statement, lock waits included; longer ones are cancelled instead of hanging a request.                                                                                                                                                                                                                                   | `30000` (default)                                      |
| `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS`                                            | Optional. Ceiling in ms on a transaction left open and idle, so an abandoned one cannot hold row locks.                                                                                                                                                                                                                                                         | `60000` (default)                                      |
| `AI_GATEWAY_BASE_URL`                                                          | Your external OmniRouter endpoint (LAN IP, hostname, or reverse-proxied URL — never hardcode a specific IP in compose/code).                                                                                                                                                                                                                                    | `https://omnirouter.internal.example.com`              |
| `AI_GATEWAY_API_KEY`                                                           | OmniRouter API key.                                                                                                                                                                                                                                                                                                                                             | `CHANGE_ME`                                            |
| `AI_PLANNER_MODEL` / `AI_VIDEO_MODEL` / `AI_FAST_MODEL` / `AI_EMBEDDING_MODEL` | Logical model-role names resolved by OmniRouter, never a hardcoded provider model string (spec §5).                                                                                                                                                                                                                                                             | provider-specific                                      |
| `AI_PLANNER_REASONING_EFFORT`                                                  | Optional. `low`, `medium` or `high`, sent to the planner role as `reasoning_effort`; unset leaves the provider default. `low` trims a long plan draft (one Opus run: 105 s default, 90 s low).                                                                                                                                                                  | unset                                                  |
| `ENABLE_AI`                                                                    | `false` routes AiGateway to the Fake implementation and hides AI UI (ARCHITECTURE.md Env & config).                                                                                                                                                                                                                                                             | `true` / `false`                                       |
| `ENABLE_EMBEDDINGS`                                                            | `false` hides semantic exercise search. Independent of `ENABLE_AI` — embeddings are a separate boundary (docs/DECISIONS/0007).                                                                                                                                                                                                                                  | `true` / `false`                                       |
| `AI_EMBEDDING_BASE_URL`                                                        | OpenAI-compatible `/v1` embeddings endpoint. Required when `ENABLE_EMBEDDINGS=true`. Ollama exposes one; it need not be OmniRouter.                                                                                                                                                                                                                             | `http://10.0.0.5:11434/v1`                             |
| `AI_EMBEDDING_FALLBACK_BASE_URL`                                               | Optional second endpoint, tried after a primary transport, non-2xx, or timeout failure. Invalid response contracts fail immediately instead.                                                                                                                                                                                                                    | `https://ollama.example.com/v1`                        |
| `AI_EMBEDDING_API_KEY`                                                         | Optional. A self-hosted endpoint on a trusted network may need no key.                                                                                                                                                                                                                                                                                          | `CHANGE_ME`                                            |
| `AI_EMBEDDING_TIMEOUT_MS`                                                      | Per-endpoint embedding deadline, applied independently to primary and fallback. Caller cancellation stops the whole sequence.                                                                                                                                                                                                                                   | `30000`                                                |
| `ENABLE_PUSH`                                                                  | `false` (the default) hides the notification settings and makes every push route answer 404; the app is whole without it. `true` requires the three VAPID variables below or boot fails.                                                                                                                                                                        | `true` / `false`                                       |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`                                       | The signing pair every push message is sent with. Generate once with `node scripts/generate-vapid-keys.ts` in a checkout with dependencies installed (the web container cannot run it: the image carries no `web-push` package) and keep the private key secret; rotating it invalidates every existing subscription, so browsers must re-enable notifications. | 87/43-char base64url                                   |
| `VAPID_SUBJECT`                                                                | `mailto:` address or https URL a push service can reach a human at when it has a problem with your sends.                                                                                                                                                                                                                                                       | `mailto:admin@example.com`                             |
| `CRON_SECRET`                                                                  | Optional. Bearer token of the workout-reminder scheduler route; unset, the route answers 404 and reminders wait for Today to be opened. At least 32 characters. See "Workout reminder scheduler".                                                                                                                                                               | unset                                                  |
| `DEFAULT_TIMEZONE`                                                             | Default user timezone (spec §7).                                                                                                                                                                                                                                                                                                                                | `America/Chicago`                                      |
| `TRUSTED_PROXY_HOPS`                                                           | How many reverse proxies in front of the app append to `X-Forwarded-For`. Decides which hop the rate limiter trusts, counted from the right. `0` ignores the header entirely. See "Reverse proxy" below.                                                                                                                                                        | `1`                                                    |
| `TRUST_CF_CONNECTING_IP`                                                       | Whether the rate limiter believes `CF-Connecting-IP` as the client address; turn on only when every request comes through Cloudflare. It picks which header to believe and does not stop a direct caller forging another; binding the port does. See "`X-Forwarded-For` and the rate limiter".                                                                  | `false`                                                |
| `ALLOWED_ORIGINS`                                                              | Optional, comma-separated bare origins (`http://192.168.1.20:3000`) that may send writes in addition to `APP_URL`. Leave empty on a public domain. See "Browser checks and headers" below.                                                                                                                                                                      | empty                                                  |
| `AI_USER_HOURLY_LIMIT`                                                         | Most model calls one user may start per hour, counted separately for planning, the coach and inspiration analysis. A ceiling for the bill, not for rationing.                                                                                                                                                                                                   | `120`                                                  |
| `AI_USER_DAILY_LIMIT`                                                          | The same, per 24 hours.                                                                                                                                                                                                                                                                                                                                         | `600`                                                  |
| `MEDIA_STORAGE_PATH`                                                           | In-container path media is written to (fixed app-side path, not a host path).                                                                                                                                                                                                                                                                                   | `/app/data/media`                                      |
| `CYCLEFIT_DATA_PATH`                                                           | Host bind-mount path for Postgres data (compose-file variable, used only by `docker-compose.yml` volume interpolation).                                                                                                                                                                                                                                         | `/mnt/<pool>/apps/cyclefit/postgres`                   |
| `CYCLEFIT_MEDIA_PATH`                                                          | Host bind-mount path for media, mounted into `web` at `MEDIA_STORAGE_PATH`.                                                                                                                                                                                                                                                                                     | `/mnt/<pool>/apps/cyclefit/media`                      |
| `CYCLEFIT_BACKUP_PATH`                                                         | Host bind-mount path for backup output.                                                                                                                                                                                                                                                                                                                         | `/mnt/<pool>/apps/cyclefit/backups`                    |
| `WGER_BASE_URL` / `WGER_API_TOKEN`                                             | Reserved for a future wger import source (spec §4, §26) — unused until that importer ships.                                                                                                                                                                                                                                                                     | unset                                                  |

## Named volumes vs TrueNAS bind mounts

Compose defaults to named (Docker-managed) volumes for `postgres` data, media,
and backups — simplest to set up, portable across hosts, but TrueNAS's
snapshot/replication GUI does not see inside them directly (they live under
Docker's own storage, not a dataset you picked).

On TrueNAS, prefer bind mounts to the datasets from the "Dataset layout"
section above, driven by the `CYCLEFIT_DATA_PATH` / `CYCLEFIT_MEDIA_PATH` /
`CYCLEFIT_BACKUP_PATH` variables in `.env`. Tradeoff: you take on the ownership/
UID setup above, but gain ZFS snapshots, replication, and dataset-level
visibility in the TrueNAS UI. This is the recommended production setup on
TrueNAS; named volumes are fine for a quick local trial.

## Compose architecture

Two services, matching ARCHITECTURE.md's Deployment section:

- **`web`** — multi-stage Dockerfile, Next.js `output: "standalone"` build,
  runs as non-root, exposes `/api/health`, `restart: unless-stopped`. No
  privileged mode, no Docker socket mount, no hardcoded container IPs (use
  compose service DNS names — `postgres`, not an IP literal). Hardened with
  `no-new-privileges`, every Linux capability dropped, and a read-only root
  filesystem; the only writable paths are the media volume and a `/tmp`
  tmpfs (see "Container hardening").
  - **Standalone-output gotcha**: `output: "standalone"` does not copy
    `public/` or `.next/static/` into `.next/standalone/` automatically — the
    Dockerfile build stage must explicitly `cp -r public .next/standalone/`
    and `cp -r .next/static .next/standalone/.next/` before the final image
    copies `.next/standalone/`, or the running app will 404 on static assets.
- **`postgres`** — `pgvector/pgvector` image, pinned to an explicit
  version+major tag, `pgvector/pgvector:0.8.6-pg17` (pg16 is the other
  supported/stable major; never use `:latest`). Confirm the exact OS-suffix
  variant (e.g. `-bookworm`) current on Docker Hub before first build — tag
  suffixes shift over time. Internal-only — do **not** publish its port to the
  host; only `web` reaches it over the compose network. Healthcheck via
  `pg_isready`. Runs with `no-new-privileges` (not `cap_drop`: its entrypoint
  needs a few capabilities to prepare the data directory before it drops root).
- Both services: `restart: unless-stopped`, healthchecks gate `web`'s
  dependency on `postgres`, no hardcoded IPs anywhere in the compose file.

### Binding the app port

By default compose publishes `web` on every interface of the host
(`CYCLEFIT_BIND_ADDRESS` unset means `0.0.0.0`), because a Cloudflare Tunnel or
proxy running on another machine reaches the app at `http://<vm-ip>:3000`. That
default is deliberate: narrowing it silently would cut off an existing tunnel.

The cost is that anything else on the network can also reach the app directly,
skipping the tunnel. Such a caller writes its own `CF-Connecting-IP`,
`X-Forwarded-For` and `X-Real-IP`, and the rate limiter keys on whatever address
the believed header claims, so the caller can take a fresh bucket on every
request. No header setting closes that: `TRUSTED_PROXY_HOPS` and
`TRUST_CF_CONNECTING_IP` choose which header to believe, and a direct caller
forges whichever one that is. What closes it is keeping direct callers off the
port. Narrow the bind in `.env`:

| Where `cloudflared` / the proxy runs | `CYCLEFIT_BIND_ADDRESS`                      |
| ------------------------------------ | -------------------------------------------- |
| On the same host as `web`            | `127.0.0.1` (origin `http://127.0.0.1:3000`) |
| On another machine                   | this host's LAN address, not `0.0.0.0`       |
| Not decided / several consumers      | leave unset (every interface)                |

Changing it recreates `web` on the next `docker compose up -d`; point the tunnel
or proxy at the matching origin first. A firewall that only admits the tunnel
host to port 3000 gives the same protection without touching compose. On the
LAN-address row, any machine that can reach that address can still forge the
headers, so pair it with such a firewall rule.

#### Closing the port behind a Cloudflare Tunnel on the same host

The operator's procedure when `cloudflared` runs on the same host as `web`. Keep
a shell open on that host throughout: a wrong bind address takes the site down
until it is corrected. Steps 2 and 3 are in that order so the tunnel keeps
working at every point.

1. **Look first, change nothing.** Find out how the connector runs: as a host
   service (`systemctl status cloudflared`) or as a container (`docker ps`, and
   `docker inspect` for the network it joins). Find the origin the tunnel's
   public hostname points at: the public hostname settings in the Cloudflare
   dashboard for a remotely managed tunnel, or the `ingress` rules in the
   connector's `config.yml` for a locally managed one.
2. **Move the tunnel origin to the loopback address.** If the origin is the
   host's LAN address (`http://<vm-ip>:3000`), change it to
   `http://127.0.0.1:3000`. The app still answers on every interface at this
   point, so nothing breaks. Load the public address to confirm.
3. **Bind the port.** Set `CYCLEFIT_BIND_ADDRESS=127.0.0.1` in `.env` and run
   `docker compose up -d` to recreate `web`. Confirm the public address loads and
   sign-in works. Then, from another machine on the network,
   `curl -m 5 http://<vm-ip>:3000/api/health` must be refused or time out.
   - If the connector runs in a container, `127.0.0.1` inside it is the
     container itself, not the host. With host networking the steps above work
     unchanged. Otherwise bind `web` to an address that container can reach and
     no other machine can (the host's address on that container's Docker
     network, for example, never the LAN address), use that address in the
     origin in step 2, and record the address and the reason in this document.
   - To undo, remove `CYCLEFIT_BIND_ADDRESS` from `.env`, run
     `docker compose up -d` again, and point the origin back.
4. **Believe Cloudflare's header.** Set `TRUST_CF_CONNECTING_IP=true` in `.env`
   and run `docker compose up -d`. There is no ordering constraint for this
   step: with it off and `TRUSTED_PROXY_HOPS=1`, the limiter uses the address
   Cloudflare appends to `X-Forwarded-For`, which is the same client address.
5. **Close any firewall rule** that opens port 3000 to the network, if one
   exists.
6. **Record the result** in this document: how the connector runs, the origin,
   the bind address, and the date.

### Container hardening

`docker-compose.yml` runs `web` with `security_opt: no-new-privileges`,
`cap_drop: ALL` and `read_only: true`. The app is an unprivileged user (UID 1001) listening on port 3000 and writes only to two places, both declared as
writable: the media volume (`/app/data/media`) and a `/tmp` tmpfs (ffmpeg's frame
scratch space). Nothing in the image can be modified at runtime.

`web` is also capped at `mem_limit: 1536m` and `pids_limit: 256`, so a crafted
upload that makes ffmpeg allocate or fork without bound is killed inside the
container instead of exhausting the VM (the service uses about 115 MiB and a
dozen processes at rest). ffprobe and ffmpeg are additionally bounded in time and
bytes read, and may only open the container formats the inbox accepts.

If a future change needs another writable path, add a `tmpfs:` entry for it
rather than removing `read_only`. The symptom is an `EROFS` or "read-only file
system" error in `docker compose logs web`.

The media volume's own ownership is unchanged: it stays owned by UID 1001 as
described under "Dataset layout".

### Closing the first-user window

While the instance has no users, `/register` makes whoever arrives first the
administrator. On a local install that is what you want; on a freshly published
origin it is a race you could lose. Set `SETUP_TOKEN` in `.env` (for example
`openssl rand -hex 24`) before `docker compose up -d` and that first
registration must present it, typed into the **invite code** field. Until then
the register screen reads as invite-only and `/api/auth/registration-mode`
reports `bootstrap: false`, so an empty instance is indistinguishable from a
populated one.

The token only guards the empty-instance window. Once a user exists it is
inert — it is not an invite and signing in does not involve it — so adding or
removing it on a running instance changes nothing for existing accounts. Leaving
it unset keeps the original behaviour (first registration open), which is the
documented default.

## Reverse proxy (you provide this — this doc does not deploy one)

Passkeys/WebAuthn require a stable HTTPS origin; this is a hard requirement,
not a nice-to-have. If you put CycleFit behind Nginx Proxy Manager, Caddy,
Traefik, or a Cloudflare Tunnel:

- `APP_URL` and `PASSKEY_ORIGIN` must be the **public HTTPS URL**, not
  `http://<lan-ip>:3000`.
- `PASSKEY_RP_ID` must be the bare domain (no `https://`, no port).
- Cookies are issued `Secure` — they will not work served over plain HTTP
  through the proxy; terminate TLS at the proxy and forward to `CYCLEFIT_PORT`.
- Changing the domain after passkeys are registered breaks existing passkeys
  (RP ID is bound at registration) — pick the production domain before onboarding
  real users.
- This repo does not include and will not deploy a proxy config; wire up
  whichever proxy you already run and point it at `http://<truenas-host>:${CYCLEFIT_PORT}`.
- Set `TRUSTED_PROXY_HOPS` to the number of proxies that **append** to
  `X-Forwarded-For` between the internet and the app. See below — the default
  of `1` is correct for a single proxy.
- Raise the proxy's request body limit to at least **61 MB**. The inspiration
  inbox accepts a 60 MB video or a 12 MB image, and the form around the file
  may add up to 64 KiB, so a limit of exactly 60 MB refuses the largest clips.
  A proxy default below that refuses the upload before it reaches the app:
  nginx and Nginx Proxy Manager default to 1 MB (`client_max_body_size 61m;`),
  Traefik and Caddy do not cap it. Without this, an uploaded clip fails with the
  proxy's own 413 and the screen can only report what it was told.

### Cloudflare Tunnel variant (no inbound port)

The 2026-09-13 deploy uses a Cloudflare Tunnel: a public hostname routed to the
origin `http://<vm-ip>:3000`. `cloudflared` runs wherever you already keep it —
it does not have to run on the app host — and nothing inbound is opened on the
router or the host, so this is the shortest path to the HTTPS origin passkeys
require when you do not want a port forward.

- `APP_URL` and `PASSKEY_ORIGIN` are `https://<your-hostname>`;
  `PASSKEY_RP_ID` is the bare `<your-hostname>`. The tunnel terminates TLS, so
  the origin itself stays plain HTTP on the LAN — that is fine, the browser
  never sees it.
- `TRUSTED_PROXY_HOPS=1`. Cloudflare is the single hop appending to
  `X-Forwarded-For`; use `2` only if you also run your own proxy behind the
  tunnel.
- When `cloudflared` runs on the app host, use the origin
  `http://127.0.0.1:3000` and bind the port to loopback, then set
  `TRUST_CF_CONNECTING_IP=true`. "Closing the port behind a Cloudflare Tunnel on
  the same host" above is the procedure. Until the port is closed, any machine
  that reaches `<vm-ip>:3000` can forge the address the rate limiter sees.
- The 61 MB body-limit note above applies to any proxy you add behind the
  tunnel; the tunnel itself does not need that setting.

### `X-Forwarded-For` and the rate limiter

The auth rate limiter (20 requests per 60s on the sign-in, registration, passkey
and re-authentication endpoints) keys on the client address. Behind a proxy the
socket address is the proxy's, so the address has to come from
`X-Forwarded-For` — and that header is partly written by the caller.

An appending proxy — nginx's `proxy_add_x_forwarded_for`, which is the default
in Nginx Proxy Manager, Traefik and Caddy — sets the header to
`<whatever the caller sent>, <the address it saw>`. So the trustworthy entry is
at the **right-hand end**: a caller can prepend as many fake hops as they like
but cannot append any.

`TRUSTED_PROXY_HOPS` says how many entries to count back from the right:

| Topology                          | Value         |
| --------------------------------- | ------------- |
| One proxy in front of the app     | `1` (default) |
| Two, e.g. Cloudflare → your proxy | `2`           |
| No proxy; app directly exposed    | `0`           |

Two failure modes worth knowing, because neither is loud:

- **Too high**, or a proxy that _overwrites_ rather than appends: the limiter
  reads a caller-supplied value, and rotating it mints a fresh window per
  request. The limit stops existing.
- **Too low**: the limiter reads a proxy's own address, so every visitor shares
  one bucket and a single busy client can lock everyone out.

When `TRUSTED_PROXY_HOPS` is above `0`, the limiter reads the client address
from, in order: `CF-Connecting-IP`, only when `TRUST_CF_CONNECTING_IP=true`; then
the `X-Forwarded-For` hop above; then `X-Real-IP`. Cloudflare sets
`CF-Connecting-IP` itself, overwriting anything the caller sent, so behind a
Cloudflare Tunnel it is the real client. With the setting off (the default) and
`TRUSTED_PROXY_HOPS=1`, the limiter uses the address Cloudflare appended to
`X-Forwarded-For` instead, which behind the tunnel is the same client.

`TRUST_CF_CONNECTING_IP` chooses which header to believe. It does not, on its
own, stop a caller who reaches `<vm-ip>:3000` directly: that caller can forge
`X-Forwarded-For` or `X-Real-IP` instead and take a fresh bucket on every
request. Binding the port so that only the tunnel or proxy can reach it is what
stops them; see "Binding the app port". Until then, the per-account sign-in
delay does not hold against such a caller: it is keyed by account and client
bucket, so each forged address starts with no delay. What holds is the
instance-wide ceiling on failed sign-ins and the password-hash gate. The ceiling
is checked before the password is verified, so while a flood keeps it full every
sign-in is refused, the owner's correct password included.

A caller with no usable address shares one bucket whose budget is five times the
ordinary one, so a missing header never locks out the one real user.

An IPv6 client is keyed by its /64 prefix rather than the full address (a subscriber
holds at least that many), and an IPv4-mapped IPv6 address is keyed as the IPv4 one.

A request whose chain is shorter than the configured hop count, or whose
selected hop does not parse as an IP address, is not guessed at — it falls into
the shared `unknown` bucket. If a proxy sets `X-Real-IP` instead of appending,
that is used when `X-Forwarded-For` is absent.

### Browser checks and headers

Every write (POST, PUT, PATCH, DELETE) must say it came from the app. The server
refuses a `Sec-Fetch-Site` of cross-site or same-site, an `Origin` that is not
`APP_URL`'s origin or listed in `ALLOWED_ORIGINS`, and a body that is not JSON or
multipart (415). Nothing to configure on a public domain.

If you also open the app by its LAN address (`http://<vm-ip>:3000`) while
`APP_URL` is the public hostname, writes from that page are refused with a 403
("This request did not come from CycleFit."), because their `Origin` is the LAN
address. Add the exact origin to `ALLOWED_ORIGINS` (scheme, host and port, no
path) and restart; reads still work without it. Passkeys need the public HTTPS
origin anyway, so this is only for a password sign-in on the LAN.

Responses carry a static `Content-Security-Policy` (same-origin only; inline
scripts and styles are allowed because the offline shells are prerendered and
cached, so no per-request nonce can exist), `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, a
`Permissions-Policy` that turns off camera, microphone and geolocation, and
`Strict-Transport-Security: max-age=15552000` (180 days, no `includeSubDomains`,
no `preload`). The app sends HSTS itself so a bare-origin deployment is covered;
if Cloudflare already adds HSTS for the zone, the two do not conflict. Add
`includeSubDomains` or preload at Cloudflare, where the choice about the whole
domain belongs. The app loads nothing from a third party, so there is no origin
to allow-list; a screen that suddenly goes blank after an update is the first
place to look at the browser console for a "Content Security Policy" line.

Rate limits are loose per-address windows that a single user never meets: 20 a
minute on sign-in and passkey ceremonies, 120 a minute on writes, 240 a minute
on the unauthenticated reads and the offline snapshot, 1200 a minute on the
workout sync drain, plus 300 a minute of password sign-ins across all addresses.
Failed password sign-ins slow down per username and client (five free, then
5 s doubling to 15 minutes). A 429 carries `Retry-After`, and the sync engine
retries it.

Sessions last 75 days by design. Settings, Sign-in and security lists the signed-in
devices and can sign out every other one; adding a password or a passkey asks
for a fresh password or passkey first.

## OmniRouter (external, not deployed by this repo)

OmniRouter is a separate, already-running service you operate (spec §5).
Never hardcode its address in compose or code — always go through
`AI_GATEWAY_BASE_URL`. It may be on your LAN, on the same TrueNAS box, or
behind its own reverse proxy; whichever it is, only the env var should encode
that. If it's unreachable, set `ENABLE_AI=false` — the app stays fully usable
without AI (spec §1).

## Update workflow

Before a deploy, cold-launch the installed app on the iPhone in airplane mode and finish one set: the CI smoke test runs in Chromium and cannot cover iOS Safari's service worker or storage.

```bash
git pull
./scripts/build-image.sh
docker compose stop web
docker compose run --rm web node scripts/db-migrate.ts
docker compose up -d
```

Back up before every migration against real data — see
`docs/BACKUP_RESTORE.md`.
Stop the existing web container before migrating so an older writer cannot run
against newly contracted columns while an expand/contract migration is being
applied. `docker compose up -d` then starts only the newly built compatible
writer.

**Installed apps need one full close after a service-worker change.** A new
service worker waits behind the running one instead of taking over mid-workout
(docs/PWA.md "Updating a running app"). A phone still running the build from
before that behaviour shipped cannot ask the waiting worker to take over, so the
update row never appears there. After a deploy that changes the service worker,
fully close and reopen the installed app once on each device (swipe it away; a
resume from the background is not enough). Later deploys offer **Update** on
Today instead. Until then such a phone keeps running the previous build, which
is safe but can show a stale Today.

### Assisted exercises and external-load volume rollout

Migration `0034_assisted-exercises` flags the band- and machine-assisted catalog
moves, repairs sets that recorded the assistance as a load, and adds the
`least_assistance` record category. It cannot write that record itself: the
migrator runs every pending migration in one transaction and PostgreSQL refuses
to use an enum value in the transaction that added it. So the release ships a
one-off SQL script that runs after the migration, with psql, because the
production image of that release did not carry the modules
`scripts/backfill-records.ts` needs. Later images do, but the SQL repair stays
the documented path for this migration and for restores.

```bash
git pull
./scripts/build-image.sh
# 1. Audit with the app still up: read-only, it lists the sets the migration
#    will repair. Expect the "Superband Assisted ..." moves and the sets typed
#    into Load on them; anything else deserves a look before continuing.
docker compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  < scripts/audit-assisted-sets.sql
# 2. Back up: see docs/BACKUP_RESTORE.md.
./scripts/backup.sh
# 3. Stop web and migrate.
docker compose stop web
docker compose run --rm web node scripts/db-migrate.ts
# 4. Write the least-assistance records while web is still stopped. No -1: the
#    script holds its own transaction. It prints the rows it inserted.
docker compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  < scripts/repair-assisted-records.sql
# 5. Start.
docker compose up -d
```

`./scripts/restore.sh` runs this repair itself after migrating a restored dump,
so a restore needs no separate step.

The repair script is idempotent: it inserts a record only where the person has
none for that exercise, so a second run prints nothing and changes nothing, and
it takes the same per-person records lock a finishing workout takes. Run it
before starting web: it never replaces an existing record, so a workout finished
between the start and the script would write a record from that session alone,
and the script would keep it even if an older set had less assistance.

What people will notice, and what to tell them:

- **Volume drops.** Volume now counts external load only: (load + added load) ×
  reps. Plain bodyweight reps, and assisted reps, add nothing, and a weighted
  pull-up adds its plate. The Overview tile, the weekly body-region bars and the
  post-workout summary all use that one rule, so the tile falls by the volume
  that bodyweight weighting and mis-logged assistance used to add. It is a
  redefinition, not lost progress.
- **Assisted lifts change their records.** The bogus heaviest-set and
  estimated-1RM records that came from assistance typed as a load are deleted,
  and the lift's record is now "Least assistance", for example "−80 lb × 10".
- **Reopen the app on every phone.** A phone still on the previous build can
  send a load for a flagged exercise; the server refuses it and the operation is
  parked as a failed change rather than corrected. Fully close and reopen the
  installed app once so it loads the new build, then enter any refused set again
  in the Assist field.

### Rotating `AUTH_SECRET`

`AUTH_SECRET` hashes session tokens and invite tokens and signs workout
recovery tokens, so changing it signs every user out and voids outstanding
invites and in-flight recovery tokens — deliberate, and the reason rotation is
a planned operation rather than a routine one.

It also signs the time-budget preparation proof a phone carries when it accepts
a shorter workout offline. That proof may be presented days later, so the
rotation carries the outgoing key alongside the new one until every device has
synced:

```bash
# 1. In .env: copy the CURRENT AUTH_SECRET into the overlap variable,
#    then set AUTH_SECRET to a new value.
#      WORKOUT_PREPARATION_PREVIOUS_KEY=<the outgoing AUTH_SECRET>
#      AUTH_SECRET=$(openssl rand -base64 32)

# 2. Redeploy so both values reach the container.
docker compose up -d web

# 3. Drain window: every device must come online once — sign in again, let
#    the queue drain, and let the plan refresh so new proofs are signed with
#    the new key. Confirm no queued starts remain before continuing.

# 4. Remove the overlap: blank WORKOUT_PREPARATION_PREVIOUS_KEY in .env
#    (an empty value reads as unset) and redeploy.
docker compose up -d web
```

Do not start a second rotation before step 4: only one previous key is kept, so
a proof signed with the key before it can no longer be verified and the workout
it belongs to is refused at sync.

### One-time user-source uniqueness rollout

Migration `0009_preserve-single-user-source` must run only after every old
select-then-insert custom-exercise writer is gone. Its replacement writer is
compatible with the pre-index schema, so deploy that writer first. This
sequence assumes migrations through `0008` are already applied; deploy the
preceding release first if they are not.

```bash
git pull
./scripts/build-image.sh
docker compose up -d web
# Verify every app instance now runs the new image, then stop all writers.
docker compose stop web
# Back up here: see docs/BACKUP_RESTORE.md.
docker compose run --rm web node scripts/db-migrate.ts
docker compose up -d
```

The maintenance migration locks `exercise_sources` and all three current owner
tables, repoints `exercises`, `exercise_media`, and `external_references` to one
survivor, and then creates the partial unique index. It aborts on conflicting
external references instead of deleting provenance.

Before rolling back to the old writer, remove only the index while the web
container is stopped:

```bash
docker compose stop web
docker compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  < scripts/rollback-user-source-uniqueness.sql
docker compose up -d
```

Before returning to the current writer, stop the old image and reconsolidate
any duplicates created during the rollback window:

```bash
docker compose stop web
docker compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  < scripts/recontract-user-source-uniqueness.sql
docker compose up -d
```

If an application rollback crosses the history-snapshot writer change, keep the
captured data and relax only its constraints before starting the old image:

```bash
docker compose stop web
docker compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  < scripts/rollback-history-snapshot-constraints.sql
docker compose up -d
```

Compatibility triggers keep old start/substitution writers canonical during
this window. Never drop the snapshot columns or clear captured values. Before
returning to the current application image, stop the old writer and re-contract
the columns with a fresh null audit:

```bash
docker compose stop web
docker compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  < scripts/recontract-history-snapshot-constraints.sql
docker compose up -d
```

### Regenerate exercise embeddings

Regeneration is a maintenance window because mixed old/new vectors must not be
served as one semantic corpus. The executable owner is
`scripts/backfill-embeddings.ts`; use its full-refresh and dry-run modes rather
than deleting rows manually.

The commands below run inside the `web` image. It ships the backfill script and
the modules it imports as raw source; `tests/unit/runtime-image-tracing.test.ts`
fails if that script, or any of the other one-off scripts an operator may run
in the container (migrate, exercise import, media fetch, password reset,
records backfill, knowledge publish, ledger sweep), reaches a module the image
leaves out. Images built before that guard covered the backfill could not start
it.

```bash
./scripts/backup.sh
docker compose stop web

# Keep semantic search disabled in every one-off process and do a full refresh.
docker compose run --rm -e ENABLE_EMBEDDINGS=false web \
  pnpm backfill:embeddings --all

# This must report every exercise current, zero needing work, and full coverage.
docker compose run --rm -e ENABLE_EMBEDDINGS=false web \
  pnpm backfill:embeddings --dry-run

# Restore the intended ENABLE_EMBEDDINGS setting only after both commands pass,
# then start the application writer.
docker compose up -d web
```

The backfill rejects a provider model mismatch or a vector width incompatible
with the schema before writing that batch. Keep `web` stopped and leave
`ENABLE_EMBEDDINGS=false` if either command fails; the batch commits are
resumable after the provider or configuration is repaired.

## Workout reminder scheduler

Without it, a workout reminder is sent only when someone opens Today. With it, a
crontab line on the host runs `scripts/push-reminders.sh` every five minutes.
The script asks the web container to call `POST /api/internal/push/reminders` on
itself (`docker compose exec -T web node -e ...` against `127.0.0.1:3000`), and a
reminder arrives within about five minutes of its set time with the app closed.
What it does not promise is listed in docs/PWA.md "Web Push".

The route answers 404 unless `CRON_SECRET` is set and `ENABLE_PUSH=true`, and
404 to any request that came through Cloudflare (it carries `CF-Connecting-IP`)
whatever token that request presents. Otherwise it needs the secret as a bearer
token. The host script never reads the secret: the one-liner it runs inside the
container takes it from the container's own environment, so it is on no command
line and in no log. Nothing depends on how port 3000 is published.

The script is silent on success. On anything else it exits non-zero and appends
one line to `~/.local/state/cyclefit/reminders.log`: a refusal, an answer that
says someone's reminder could not be evaluated, or an earlier run that still
holds the lock (only one runs at a time). After each success it
requests `CYCLEFIT_REMINDER_HEARTBEAT_URL` when that is set in `.env`, passing
the address to `curl` on standard input; a heartbeat that cannot be sent is
logged there too and does not fail the run.

To turn it on, on the host in the repository directory (the VM's is
`/home/thien/cyclefit`):

1. Generate the secret straight into `.env`, so it is never printed. The first
   line removes the blank `CRON_SECRET=` copied from `.env.example`, leaving
   exactly one. The second ends the file with a newline when it has none, so
   the new line cannot be joined onto the one before it:

   ```bash
   sed -i '/^CRON_SECRET=/d' .env
   [ -z "$(tail -c1 .env)" ] || echo >> .env
   printf 'CRON_SECRET=%s\n' "$(openssl rand -hex 32)" >> .env
   ```

2. Recreate the web container so it sees the new variable. A plain
   `docker compose restart` keeps the old environment; `up -d` replaces the
   container when its configuration changed:

   ```bash
   docker compose up -d web
   ```

3. Create a second healthchecks.io check for the scheduler: period 5 minutes,
   grace 30 minutes, with the same notification as the nightly check. Put its
   ping address in `.env` as `CYCLEFIT_REMINDER_HEARTBEAT_URL`, with an editor
   rather than on a command line.

4. Run the script once by hand. It should print nothing, exit 0 and show as a
   ping on the new check:

   ```bash
   ./scripts/push-reminders.sh; echo "exit $?"
   ```

5. Install the crontab line (`crontab -e`). Failures are already in
   `reminders.log`, so the output is discarded rather than mailed:

   ```cron
   */5 * * * * cd /home/thien/cyclefit && ./scripts/push-reminders.sh > /dev/null 2>&1
   ```

6. Watch one cycle. After the next five-minute mark the check shows another
   ping, `~/.local/state/cyclefit/reminders.log` has no new line, and
   `docker compose logs --tail=50 web` has no reminder errors. Then set a
   reminder a few minutes ahead on the phone, close the app and wait for it;
   opening Today afterwards must not send a second one. Finally confirm the
   public address refuses the route, without and with the token (the second
   command hands the token from `.env` to curl on standard input, so it is on
   no command line):

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://cyclefit.example.com/api/internal/push/reminders
   sed -n 's/^CRON_SECRET=/Authorization: Bearer /p' .env \
     | curl -s -o /dev/null -w '%{http_code}\n' -X POST -H @- https://cyclefit.example.com/api/internal/push/reminders
   ```

   Both must print `404`.

To turn it off, remove the crontab line and pause the check; blanking
`CRON_SECRET` and running `docker compose up -d web` closes the route again.

## Health checks and logs

```bash
docker compose ps
docker compose logs --tail=100 web
docker compose logs --tail=100 postgres
curl -f http://localhost:${CYCLEFIT_PORT}/api/health
```

`/api/health` answers `200 {"status":"ok"}` or `503 {"status":"degraded"}` and
nothing else. It is degraded when Postgres cannot be reached and also when the
database has fewer applied migrations than the image ships (the count of
`drizzle.__drizzle_migrations` against `drizzle/meta/_journal.json`), so a new
image started before `db:migrate` ran reports unhealthy instead of serving pages
that query missing columns. A database with _more_ migrations than the image
(an older image after a rollback) stays healthy, because migrations stay
compatible with the release before them. A passing migration check is cached for
30 seconds; a failing one is re-read every call, so the status turns healthy as
soon as the migration lands. If `drizzle/meta/_journal.json` is missing from the
image the migration comparison stands down with a warning in the logs and the
check is the database ping alone.

## Break-glass recovery: locked out

An account signs in with a username and password, and optionally with a
passkey. Recovery is therefore setting a new password from the server console,
which works whether the passkey was lost, the password was forgotten, or both.

```bash
# 1. Find the username. This prints no secrets.
docker compose exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
  "SELECT username, display_name, is_admin FROM users ORDER BY created_at;"

# 2. Set a new password. -T keeps stdin attached so the prompt can read it;
#    the password is typed at the prompt and never appears in argv or history.
docker compose run --rm -T web node scripts/set-password.ts <username>
```

The script asks twice with the echo suppressed, refuses anything under twelve
characters, and revokes every session that account had. Revocation is the point
as much as the new password: if the reason for running this is that someone
else got in, their cookie is what has to stop working.

Sign in at the public origin with that username and password. A phone can add
its passkey back from Settings → Security afterwards.

**Passkeys only, no password yet** — an account created before passwords
existed has a generated placeholder username (`user-` plus eight hex
characters). The query above shows it; the script sets a password on it like
any other account.

**Removing a passkey that no longer exists** (a lost phone) is done from
Settings once you are signed in. The last passkey can be removed because a
password is set. Back up first (`./scripts/backup.sh`) if you instead delete
credential rows by hand:

```bash
docker compose exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
  "DELETE FROM user_credentials WHERE user_id = '<user-uuid>';"
```

Note for anyone writing recovery SQL: `users.id` has **no database default**.
UUIDv7 ids are generated by the application (DATA_MODEL.md "Conventions"), so a
manual `INSERT` must supply one — `gen_random_uuid()` works for a recovery row.

## Troubleshooting

| Symptom                                                                                                                              | Likely cause                                                                                                                                                | Fix                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docker compose up` fails: port already in use                                                                                       | Something else bound to `CYCLEFIT_PORT` (or a stale CycleFit container from a prior run).                                                                   | `docker compose ps -a` / `lsof -i :${CYCLEFIT_PORT}`; stop the stale owner rather than picking a new port.                                                                                                                                                                            |
| `web` exits at boot: `Invalid environment configuration`                                                                             | A required variable is missing or empty in `.env`. This is deliberate fail-fast, not a crash.                                                               | Read the listed variable names (values are never echoed) and fix `.env`. Note that variables left blank are treated as unset.                                                                                                                                                         |
| Passkey prompt fails with `<host> is an invalid domain`                                                                              | `PASSKEY_RP_ID` is an IP address. WebAuthn requires a registrable domain; a bare IP is rejected outright.                                                   | Use a real domain (or `localhost` for local testing) — never `192.168.x.x` or `127.0.0.1`.                                                                                                                                                                                            |
| `next start` warns it "does not work with output: standalone"                                                                        | `next start` is not the production entrypoint for this build.                                                                                               | The image runs `node server.js` from the standalone output. Locally, use `pnpm start:standalone`.                                                                                                                                                                                     |
| A direct image build stops because `GIT_SHA` is empty or `dev`                                                                       | The service-worker shell revision would not identify the checkout being deployed.                                                                           | Run `./scripts/build-image.sh`; it requires a clean tree and supplies the full current commit SHA.                                                                                                                                                                                    |
| `web` unhealthy; logs show `password authentication failed for user "cyclefit"`; browser shows an opaque `Minified React error #441` | `web` is talking to the **wrong** Postgres. React 441 just means "a Server Component render threw" — the real error is always in `docker compose logs web`. | Both compose files now declare explicit project names (`cyclefit` / `cyclefit-dev`) so they can never collide. Confirm with `docker network inspect cyclefit_default` that only `cyclefit-postgres-1` and `cyclefit-web-1` are attached. Never remove those `name:` keys — see below. |
| `pnpm db:migrate` or `pnpm import:exercises` fails in the container with `ERR_MODULE_NOT_FOUND`                                      | The maintenance scripts reach modules the request path never imports, so a file or package outside the traced set is absent from the runtime image.         | The tracing include list in `next.config.ts` has drifted from what those scripts import. Add the missing path or package there and rebuild the image; `tests/unit/runtime-image-tracing.test.ts` pins the expected set and names the missing file when it fails.                      |

> **Why the compose files declare `name:`.** Compose derives a project name from
> the directory, and both `docker-compose.yml` and `docker-compose.dev.yml`
> define a service called `postgres`. Without explicit project names they
> resolve to the same project and the same service, so starting the dev
> database _replaces_ the production container, joins its network, and takes
> over the `postgres` DNS name — pointing production at a throwaway database
> whose password is a fixed public value. The loud version is the error above;
> the dangerous version is silent. Guarded by
> `tests/unit/compose-project-isolation.test.ts`.
> | Passkey registration/login fails with an origin error | `PASSKEY_RP_ID` / `PASSKEY_ORIGIN` / `APP_URL` don't match the domain actually used in the browser, or you're on plain HTTP. | Align all three to the exact HTTPS origin end users hit; re-check after any domain/proxy change. |
> | `docker compose run --rm web node scripts/db-migrate.ts` fails partway | Bad migration SQL, or schema drift from a manual change. | Do not force `up -d` on a half-migrated DB. Restore the pre-migration dump per `docs/BACKUP_RESTORE.md`, then fix and re-run migrate. |
> | `web` healthy but 502/504 through the proxy | Proxy pointed at the wrong port, or `web` not actually listening on `CYCLEFIT_PORT` inside the container. | Confirm the compose port mapping and proxy upstream match; check `docker compose logs web`. |
> | Media uploads 500 | `MEDIA_STORAGE_PATH` bind mount missing or wrong ownership. | Verify `CYCLEFIT_MEDIA_PATH` dataset exists and is owned by the `web` container's UID. |

## Verification checklist

Run after first deploy and after any compose/Dockerfile change:

```bash
docker compose config          # validates compose file + env interpolation
./scripts/build-image.sh       # clean-tree image with a deploy-specific SW revision
docker compose up -d
docker compose ps              # both services healthy
docker compose logs --tail=100 web
docker compose logs --tail=100 postgres
```

Persistence test — proves data survives a restart without relying on volume
recreation:

```bash
docker compose down            # NOT `down -v` — must preserve volumes/binds
docker compose up -d
# confirm previously created data (a logged set, an imported exercise) is
# still present after this cycle
```
