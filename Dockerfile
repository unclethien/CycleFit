# CycleFit web image (docs/TRUENAS_DEPLOYMENT.md "Compose architecture").
#
# Multi-stage: dependencies → build → runtime. The runtime stage carries only
# Next's traced standalone output and runs as a non-root user.
#
# No secrets are needed to build, and none are baked in: src/server/env.ts
# substitutes placeholders during `next build` and validates for real at boot.

# ---------------------------------------------------------------------------
# Base — Node 24 (Active LTS) with pnpm 11 via corepack.
# ---------------------------------------------------------------------------
FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"

# Corepack downloads the pinned pnpm on first use and caches it under $HOME.
# The runtime stage runs as a non-root user with no writable home, so that
# download would fail there — and it would also mean the deployed image
# reaching out to the network just to run a migration. Fetching it once here,
# into a world-readable location, makes every later `pnpm` call offline and
# user-agnostic.
ENV COREPACK_HOME=/opt/corepack
RUN mkdir -p "$COREPACK_HOME" \
    && corepack enable \
    && corepack prepare pnpm@11.9.0 --activate \
    && chmod -R a+rX "$COREPACK_HOME"

WORKDIR /app

# ---------------------------------------------------------------------------
# Dependencies — cached independently of source changes.
# ---------------------------------------------------------------------------
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# SheetJS is installed from a vendored tarball rather than the registry (npm's
# `xlsx` is frozen at 0.18.5 — docs/EXERCISE_IMPORT.md), so the lockfile points
# at a path inside the build context. Without this copy the install resolves
# nothing and the build fails.
COPY third-party ./third-party
# --frozen-lockfile: a lockfile that disagrees with package.json should fail
# the build rather than silently resolve to different versions than were tested.
RUN pnpm install --frozen-lockfile

# ---------------------------------------------------------------------------
# Build — Next standalone output + the Serwist service worker.
# ---------------------------------------------------------------------------
FROM base AS builder

# The deploy's git SHA. Becomes the service worker's precache revision
# (PWA.md §2) so each deploy invalidates the cached app shell atomically.
ARG GIT_SHA
ENV GIT_SHA=${GIT_SHA}

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# The route-shell cache key has to identify this exact checkout. The supported
# deploy entry point (`scripts/build-image.sh`) supplies it and refuses a dirty
# tree; failing here keeps a direct `docker compose build` from silently
# producing every release with the same revision.
RUN test -n "$GIT_SHA" && test "$GIT_SHA" != "dev"

# `next build` then `serwist build` — the service worker is built in Serwist's
# configurator mode, as a step after Next, because @serwist/next's webpack
# plugin cannot run under Next 16's default Turbopack build.
RUN pnpm build

# `output: "standalone"` traces dependencies but does NOT copy public/ or
# .next/static/ into the standalone directory. Without these two copies the
# running app 404s on every static asset and on the icons.
RUN cp -r public .next/standalone/public \
    && mkdir -p .next/standalone/.next \
    && cp -r .next/static .next/standalone/.next/static

# ---------------------------------------------------------------------------
# Runtime — minimal, non-root.
# ---------------------------------------------------------------------------
FROM base AS runner

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

# ffmpeg and ffprobe, invoked through execFile to read an uploaded clip's
# duration and sample frames for the vision model (docs/INSPIRATION_PIPELINE.md).
# In this image rather than a sidecar: a second service needs a documented
# requirement (PRODUCT_SPEC §6) and one image the app can shell into is the
# smaller answer. Without it, video inspirations fail with `ffmpeg_unavailable`
# and only images can be analysed.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# pnpm 11 checks that node_modules matches the lockfile before running a script
# and will try to `pnpm install` if it disagrees. This image intentionally ships
# Next's traced output instead of a full node_modules, so that check would fail
# — and an image that reinstalls dependencies at deploy time is not the goal
# anyway. `pnpm db:migrate` should run the script and nothing else.
# (pnpm 11 reads this setting from pnpm-workspace.yaml, not .npmrc.)
RUN printf 'verifyDepsBeforeRun: false\n' > /app/pnpm-workspace.yaml

ARG GIT_SHA
ENV GIT_SHA=${GIT_SHA}

# Dedicated unprivileged user. The UID is fixed and documented because
# TRUENAS_DEPLOYMENT.md tells the operator to chown the media dataset to it.
RUN groupadd --system --gid 1001 cyclefit \
    && useradd --system --uid 1001 --gid cyclefit --create-home cyclefit

COPY --from=builder --chown=cyclefit:cyclefit /app/.next/standalone ./
COPY --from=builder --chown=cyclefit:cyclefit /app/public ./public

# Migrations run explicitly via `docker compose run --rm web pnpm db:migrate`,
# never on boot — so the runtime image needs the migration SQL and the runner
# script. The runner is plain TypeScript executed by Node 24's native type
# stripping, so no tsx or build step is involved; the modules it imports are
# pulled into the traced output by `outputFileTracingIncludes` in next.config.
# (package.json is not copied here — Next's standalone output already contains
# the project's own, scripts included, so `pnpm db:migrate` resolves inside the
# image. Copying it again would risk overwriting Next's version.)
COPY --from=builder --chown=cyclefit:cyclefit /app/drizzle ./drizzle
COPY --from=builder --chown=cyclefit:cyclefit /app/scripts ./scripts

# Media lives on a mounted volume; create it so a first boot without a bind
# mount still has a writable path (MEDIA_STORAGE_PATH).
RUN mkdir -p /app/data/media && chown -R cyclefit:cyclefit /app/data

USER cyclefit
EXPOSE 3000

# server.js is the standalone entrypoint emitted by `output: "standalone"`.
CMD ["node", "server.js"]
