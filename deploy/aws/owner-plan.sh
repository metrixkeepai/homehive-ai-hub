#!/bin/bash
# Run from the Mac checkout. No persistent installation or AWS write.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
sha=${1:?Reviewed SHA required}
[[ "$(git rev-parse HEAD)" == "$sha" && -z "$(git status --porcelain -- .)" ]] || { echo 'Stop: unreviewed deployment checkout' >&2; exit 1; }
status="$HOME/mk-bootstrap-status.json"
python3 -B pilot_checks.py "$status" >/dev/null
case "$(uname -sm)" in
  'Darwin arm64') cpu=arm64; hash=1ca02f336ff4f993d6441806d38a0bcc0bbca0e3c877b84c9c2dc80cfcd0dc8b ;;
  'Darwin x86_64') cpu=amd64; hash=c65aa74bed1dbb1c48ba4bbab11f08e7f7eeb54a422146561490275340468f19 ;;
  *) echo 'Use first_plan.py with pinned Terraform 1.12.2 on this platform.' >&2; exit 1 ;;
esac
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl --proto '=https' -fsS "https://releases.hashicorp.com/terraform/1.12.2/terraform_1.12.2_darwin_${cpu}.zip" -o "$tmp/terraform.zip"
printf '%s  %s\n' "$hash" "$tmp/terraform.zip" | shasum -a 256 -c -
unzip -q "$tmp/terraform.zip" terraform -d "$tmp"
PATH="$tmp:$PATH" python3 -B first_plan.py "$status" "$sha" > "$tmp/report.json"
cp "$tmp/report.json" "$HOME/mk-registry-review-$sha.json"
cat "$tmp/report.json"
