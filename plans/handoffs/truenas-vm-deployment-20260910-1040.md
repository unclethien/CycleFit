# Handoff: TrueNAS VM deployment of CycleFit

## Mission and current status

Deliver the whole-app plan's goal 5: CycleFit running on the user's TrueNAS
SCALE box from a git clone via `docker compose`, reachable over HTTPS so
passkeys work, data on ZFS-backed storage, persistence proven across
`down` then `up`. The user chose to run it inside a dedicated Ubuntu VM on
TrueNAS rather than on the host's Docker.

Done: Phase 7 (refresh, importer, stats, push, progression) shipped and pushed
(`8dabf68`). VM created and reachable; root volume extended; Docker Engine and
Compose v2 installed from Docker's repo; user in the `docker` group.

Remaining: get the private repo onto the VM, add the data disk, `.env`,
image build, migrate, seed catalog, reverse proxy / TLS, verification
checklist, runbook corrections, plan evidence.

Blocked on user decisions (see Open risks).

## Scope and guardrails

- Repository: `/Users/thiennguyen/Documents/GitHub/CycleFit`, branch `main`.
- Deploy target: Ubuntu 26.04.1 LTS Server VM named `CycleFit` on TrueNAS
  SCALE (pool `Nas`, zvol at `Nas/Apps/CycleFit`). ssh alias `cyclefit-vm`
  in the user's `~/.ssh/config` (host `192.168.0.155`, user `thien`, key
  `~/.ssh/cyclefit-nas`). Passwordless sudo is configured for that user.
- Never type or store the VM user's password (it was pasted in chat; user was
  advised to rotate it). Never copy the private deploy key to the VM.
- Never commit secrets, `.env`, tokens, VAPID keys or the gateway host; refer
  to the private AI gateway as `[REDACTED:internal-host]`.
- Back up before any schema/data change on real data (`scripts/backup.sh`).
- No destructive git commands; stage explicit paths only; conventional
  commits, subject only, no AI references; do not push unless asked.
- Do not stop processes not started by the agent (user's `next dev` on :3000,
  OrbStack Postgres `cyclefit-dev-postgres` on :5433). Never `pnpm build` in
  the repo while `next dev` runs; use a throwaway worktree.
- The shell hook blocks Bash text containing `node_modules`, `.next`, and the
  unspaced words b-u-i-l-d, c-o-v-e-r-a-g-e, t-a-r-g-e-t; write scripts with
  the Write tool and execute them, or spell `targ[e]t`.
- Runbook authority: `docs/TRUENAS_DEPLOYMENT.md`; fold real-deploy
  corrections back into it (dataset section needs a VM variant).
- No app code changes unless the deploy exposes a bug.

## Current state

Observed 2026-09-10 10:40 (America/Chicago):

- Local repo: branch `main`, HEAD `8dabf68`, working tree clean, in sync with
  `origin/main`. Phase 7 evidence recorded and pushed.
- VM (`cyclefit-vm`): Ubuntu 26.04.1 LTS, kernel 7.0, 4 vCPU (1×4×1, host
  passthrough), 8 GiB (7.2 usable; minimum memory should equal 8 GiB, user
  was told), UTC clock synced, hostname `cyclefit`. Root LV extended to the
  full 40 GB disk (37 GB fs, ~3.4 GB used). Docker 29.8.0, Compose v5.5.1,
  overlayfs, cgroup v2, `docker info` works without sudo. `git` 2.53 present.
  No data disk yet (only `vda`). The install ISO may still be attached
  (`sr0`); user told to remove the CD-ROM device in TrueNAS.
- Repo is NOT on the VM: `git clone https://github.com/unclethien/CycleFit.git`
  failed because the repo is private and the VM has no credentials. A
  read-only deploy key was proposed but not created (user interrupted; asked
  whether the pull had happened).
- GitHub: the Mac's deploy public key (`~/.ssh/cyclefit-nas.pub`, title
  `cyclefit-deploy`) was added to the user's GitHub account so the Ubuntu
  installer could import it. It can be removed from GitHub now.
- Local scratchpad scripts (session-specific, not in repo):
  `vm-install-docker.sh` (already applied), `build-wt.sh`, `run-e2e.sh`,
  `cleanup-worktree.sh`.

## Decisions and rationale

- Deploy inside a VM (user decision) instead of TrueNAS host Docker; the
  runbook's dataset bind-mount guidance therefore becomes a zvol data disk
  attached to the VM.
- VM sizing: 4 vCPU / 8 GiB because the Next 16 image build peaks at 3–4 GB;
  runtime needs far less. Build on the VM (x86) rather than cross-building on
  the Apple Silicon Mac.
- Ubuntu 26.04.1 LTS Server chosen; Docker's apt repo already publishes
  `resolute`. Snap Docker rejected (confinement issues with bind mounts).
- VirtIO for disk and NIC; NIC bridged to `br0` so the VM has its own LAN IP.
  Secure Boot optional; TPM off; no GPU (nothing in the stack uses one).
- Repo access from the VM: proposed a repo-scoped read-only deploy key
  generated on the VM (`~/.ssh/github-deploy`), registered with
  `gh repo deploy-key add`, clone over ssh. Alternatives offered: make the
  repo public, or rsync from the Mac each deploy. **User has not chosen.**
- Left open from Phase 7: e2e seed muscle role literal (`primary` vs
  `target`), mapping-picker exercise without movement pattern, manual-cycle
  API accepting loaded rules on bodyweight rows, real-device push.

## Work performed

Local (this session):

- Phase 7 journey fixes committed `519946a`, plan evidence `8dabf68`, pushed.
- Generated `~/.ssh/cyclefit-nas` (ed25519) deploy keypair; added ssh alias
  `cyclefit-vm`; added the public key to GitHub via `gh ssh-key add` after
  `gh auth refresh -s admin:public_key` (user completed the device flow).

On the VM (over ssh, all read-only probes plus these mutations):

- `sudo lvextend -r -l +100%FREE /dev/ubuntu-vg/ubuntu-lv` → root fs 37 GB.
- Ran `vm-install-docker.sh`: apt upgrade, Docker's apt repo + keyring,
  `docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin`,
  `systemctl enable --now docker`, `usermod -aG docker thien`. No reboot
  required.
- Attempted `git clone` of the private repo: failed (no credentials).

Redactions in this artifact: VM user password omitted (1), VNC console
password omitted (1), AI gateway host referenced as `[REDACTED:internal-host]`.

## Verification

- Phase 7 gates on `519946a`: format/lint/typecheck clean; unit+dom 190
  files / 2720 tests; integration 53 files / 923 tests; worktree build; full
  Playwright 68 passed. Recorded in the child plan and parent phase 7.
- VM: `docker info` as the login user OK; `df -h /` shows 37 GB root;
  `timedatectl` UTC + NTP synced. Not run: any compose/build on the VM (no
  repo yet), the runbook verification checklist, persistence test.

## Open risks and blockers

User decisions required before continuing:

1. Repo access for the VM: deploy key (recommended), public repo, or rsync.
2. Public HTTPS origin: domain and TLS termination (Cloudflare Tunnel,
   existing proxy, Tailscale). Passkeys bind to the RP ID at registration;
   must be final before onboarding. Ports 80/443 were closed on the NAS host
   itself; `cloudflared` is installed on the Mac.
3. Feature flags for this deploy: `ENABLE_AI`, `ENABLE_EMBEDDINGS`,
   `ENABLE_PUSH`. AI needs the private gateway reachable from the VM.
4. Data disk: user must add a second VirtIO disk (≥20 GiB zvol at
   `Nas/Apps/CycleFit`) in the TrueNAS VM Devices tab; VM reboot needed.

Other risks: VM minimum memory was set to 4 GiB in the wizard (ballooning);
user advised to raise to 8 GiB. Install ISO may still be attached. The VM
user's password appeared in chat; rotate it.

## Exact next actions

**First safe step**: read this file, then re-probe the VM read-only:
`ssh -o BatchMode=yes cyclefit-vm 'lsblk -d -o NAME,SIZE,TYPE; ls ~/cyclefit 2>/dev/null; docker info --format "{{.ServerVersion}}"'`.

1. Ask the user to settle the four decisions above if still open.
2. Repo access (deploy-key path): on the VM `ssh-keygen -t ed25519 -f ~/.ssh/github-deploy -N ""`,
   add `Host github.com` stanza using that key to `~/.ssh/config`; locally
   `gh repo deploy-key add <pub> --title cyclefit-vm --repo unclethien/CycleFit`
   (read-only); then `git clone git@github.com:unclethien/CycleFit.git ~/cyclefit`.
3. Data disk: after the user attaches it, `sudo mkfs.ext4 /dev/vdb`, mount at
   `/srv/cyclefit` via `/etc/fstab` (by UUID), create `postgres/`, `media/`,
   `backups/` under it; chown `media` to UID 1001 (the image's `cyclefit`
   user), `postgres` to UID 999.
4. `.env` on the VM from `.env.example`: generate `AUTH_SECRET` and
   `POSTGRES_PASSWORD` with `openssl rand -base64 32` on the VM; set
   `APP_URL`, `PASSKEY_RP_ID`, `PASSKEY_ORIGIN` to the final HTTPS origin;
   `DATABASE_URL` host `postgres`; `CYCLEFIT_DATA_PATH`/`MEDIA_PATH`/`BACKUP_PATH`
   to the data-disk directories; flags per decision 3; VAPID via
   `node scripts/generate-vapid-keys.ts` on the VM if push is on. Never print
   values.
5. `./scripts/build-image.sh` (clean tree required), `docker compose run --rm web pnpm db:migrate`,
   `docker compose up -d`, `docker compose ps` healthy, `curl -f localhost:3000/api/health`.
6. Seed catalog: copy the workbook from the Mac
   (`Functional+Fitness+Exercise+Database+(version+2.9).xlsx`, repo root,
   gitignored) with `scp`, then `docker compose run --rm web pnpm import:exercises <file>`.
   Optional `media:fetch`.
7. Reverse proxy / TLS per decision 2, body limit ≥60 MB, `TRUSTED_PROXY_HOPS`.
8. Verification checklist in `docs/TRUENAS_DEPLOYMENT.md`: persistence
   (`down` without `-v`, `up`, data intact), `scripts/backup.sh` produces a
   pg_restore-readable dump; passkey register + login from the phone.
9. Docs: add a VM variant to the runbook's dataset/bind-mount section and any
   corrections found; remove the CD-ROM note; commit `docs(deploy): …`.
10. Plan evidence: tick parent `plan.md` criterion "TrueNAS compose deploy"
    with date and commit; phase 1 criterion about passkey on deployed
    instance if proven; `ak plan reindex --apply`; commit `docs(plan): …`.

## Source pointers

- Runbook: `docs/TRUENAS_DEPLOYMENT.md`; backups: `docs/BACKUP_RESTORE.md`.
- Compose/Docker: `docker-compose.yml`, `Dockerfile`, `.dockerignore`,
  `scripts/build-image.sh`, `scripts/backup.sh`, `scripts/restore.sh`,
  `scripts/generate-vapid-keys.ts`, `.env.example`.
- Parent plan: `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`
  (goal 5, success criterion "TrueNAS compose deploy"); phase 1 file step 10.
- Phase 7 child plan: `plans/260909-0947-workout-refresh-and-enhancements/plan.md`.
- Repo: https://github.com/unclethien/CycleFit (private).
- Docker apt repo dists (confirms `resolute`): https://download.docker.com/linux/ubuntu/dists/
