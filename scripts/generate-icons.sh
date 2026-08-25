#!/usr/bin/env bash
#
# Render app icons from assets/*.svg into public/icons/.
#
# Run manually after editing an SVG, then commit the PNGs — they are static
# assets, not build output, so the Docker build never needs rsvg-convert.
#
# Requires: rsvg-convert (librsvg). macOS: `brew install librsvg`.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src_dir="${repo_root}/assets"
out_dir="${repo_root}/public/icons"

if ! command -v rsvg-convert >/dev/null 2>&1; then
  echo "rsvg-convert not found. Install librsvg (brew install librsvg)." >&2
  exit 1
fi

mkdir -p "${out_dir}"

render() {
  local src="$1" size="$2" out="$3"
  rsvg-convert -w "${size}" -h "${size}" "${src}" -o "${out}"
  echo "  ${out##*/} (${size}x${size})"
}

echo "Rendering icons into public/icons/ …"
render "${src_dir}/icon.svg" 192 "${out_dir}/icon-192.png"
render "${src_dir}/icon.svg" 512 "${out_dir}/icon-512.png"
render "${src_dir}/icon-maskable.svg" 512 "${out_dir}/icon-maskable-512.png"

# iOS does not honour the manifest icons array the way Chrome does; a plain
# <link rel="apple-touch-icon"> at 180px is still required (PWA.md §1).
render "${src_dir}/icon.svg" 180 "${out_dir}/apple-touch-icon.png"

echo "Done."
