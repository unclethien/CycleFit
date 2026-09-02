#!/usr/bin/env bash
# Build the production image with a service-worker revision tied to this checkout.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}"

if ! git diff --quiet --ignore-submodules -- || ! git diff --cached --quiet --ignore-submodules --; then
  echo "ERROR: refusing to build a deploy image from a dirty working tree." >&2
  echo "Commit or stash tracked changes so GIT_SHA identifies the image exactly." >&2
  exit 1
fi

if [[ -n "$(git ls-files --others --exclude-standard)" ]]; then
  echo "ERROR: refusing to build a deploy image with untracked files." >&2
  echo "Commit, ignore, or remove them so GIT_SHA identifies the image exactly." >&2
  exit 1
fi

revision="$(git rev-parse --verify HEAD)"
if [[ ! "${revision}" =~ ^[0-9a-f]{40}$ ]]; then
  echo "ERROR: git did not return a full commit SHA." >&2
  exit 1
fi

echo "Building CycleFit image at ${revision}"
CYCLEFIT_BUILD_REVISION="${revision}" docker compose build "$@"
