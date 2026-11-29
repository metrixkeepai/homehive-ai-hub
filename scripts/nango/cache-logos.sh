#!/usr/bin/env bash
# Stage provider-owned marks from a pinned catalogue snapshot. Keep curated marks first.
set -euo pipefail
revision=c22331fbad5add7b06495f97a3fb7fd6019fdf0d
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
dir=packages/webapp/public/images/template-logos
curl --fail --silent --show-error --location --retry 3 "https://codeload.github.com/NangoHQ/nango/tar.gz/$revision" |
  tar -xz -C "$tmp" --strip-components=6 --wildcards "*/$dir/*.svg"
python3 scripts/nango/cache-logos.py "$tmp" public/images/providers/catalogue
