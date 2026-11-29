#!/usr/bin/env bash
# Stage provider-owned marks from a pinned catalogue snapshot. Keep curated marks first.
set -euo pipefail
revision=c22331fbad5add7b06495f97a3fb7fd6019fdf0d
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "$tmp" init -q
git -C "$tmp" remote add origin https://github.com/NangoHQ/nango.git
git -C "$tmp" fetch -q --depth=1 --filter=blob:none origin "$revision"
dir=packages/webapp/public/images/template-logos
git -C "$tmp" checkout FETCH_HEAD -- "$dir"
python3 scripts/nango/cache-logos.py "$tmp/$dir" public/images/providers/catalogue
