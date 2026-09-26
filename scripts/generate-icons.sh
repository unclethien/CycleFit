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

# A launch image is portrait, not square.
render_portrait() {
  local src="$1" width="$2" height="$3" out="$4"
  rsvg-convert -w "${width}" -h "${height}" "${src}" -o "${out}"
  echo "  ${out##*/} (${width}x${height})"
}

echo "Rendering icons into public/icons/ …"
render "${src_dir}/icon.svg" 192 "${out_dir}/icon-192.png"
render "${src_dir}/icon.svg" 512 "${out_dir}/icon-512.png"
render "${src_dir}/icon-maskable.svg" 512 "${out_dir}/icon-maskable-512.png"

# iOS does not honour the manifest icons array the way Chrome does; a plain
# <link rel="apple-touch-icon"> at 180px is still required (PWA.md §1). It is
# drawn from the full-bleed maskable art: iOS rounds the corners itself, and a
# pre-rounded icon would show the black it fills transparent corners with.
render "${src_dir}/icon-maskable.svg" 180 "${out_dir}/apple-touch-icon.png"

# iOS launch image for the iPhone 16 and 15 portrait (393x852 points at 3x);
# layout.tsx names it with the matching media query.
render_portrait "${src_dir}/splash.svg" 1179 2556 "${out_dir}/apple-splash-1179x2556.png"

echo "Done."
