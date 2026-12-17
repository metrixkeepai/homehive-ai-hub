#!/bin/bash
# Read-only local evidence review. Run from trusted checkout root.
set -euo pipefail
umask 077
key="$HOME/.matrixkeep-release-20261217/unwrap.pem"
test -f "$key" && test ! -L "$key" || { echo 'Private key missing or unsafe' >&2; exit 1; }
record="deploy/aws-components/security/retained-$1.json"
[[ "$1" =~ ^[0-9]+$ && -f "$record" ]]
area=$(mktemp -d "$HOME/mk-verify.XXXXXXXX")
trap 'rm -rf "$area"' EXIT
python=python3
if ! python3 -IB -c 'import cryptography' 2>/dev/null; then
  python3 -Im venv "$area/venv"
  python="$area/venv/bin/python"
  "$python" -Im pip --isolated install --quiet --disable-pip-version-check --only-binary=:all: --index-url https://pypi.org/simple 'cryptography==50.0.0'
fi
"$python" -IB deploy/aws-components/release/owner_verify.py "$2" "$record"
