#!/usr/bin/env bash
#
# Run the production standalone server locally, the same way the container does.
#
#   pnpm build && pnpm start:standalone
#
# `next start` does not work with `output: "standalone"` — Next says so and
# exits. The standalone bundle is `server.js`, but Next does not copy `public/`
# or the static chunks into it, so those are copied here first. The Dockerfile
# performs the identical two copies at image-build time; this script is the
# local equivalent, used by the e2e suite so it exercises the real artifact.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}"

build_dir=".${1:-next}"
standalone="${build_dir}/standalone"

if [[ ! -f "${standalone}/server.js" ]]; then
  echo "No standalone build found at ${standalone}. Run 'pnpm build' first." >&2
  exit 1
fi

rm -rf "${standalone}/public"
cp -r public "${standalone}/public"

mkdir -p "${standalone}/${build_dir}"
rm -rf "${standalone}/${build_dir}/static"
cp -r "${build_dir}/static" "${standalone}/${build_dir}/static"

exec node "${standalone}/server.js"
