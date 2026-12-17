#!/bin/bash
# Run only after an existing authorised operator and TCP route are ready.
set -euo pipefail
umask 077
ulimit -c 0
sha=${1:?pinned revision required}
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$(uname -s)" == Darwin ]]
cd "$HOME/mk-preview"
export GH_HOST=github.com GH_PROMPT_DISABLED=1
command -v gh >/dev/null || { echo 'GitHub CLI required'; exit 1; }
gh attestation verify --help | grep 'signer-digest' >/dev/null || { echo 'Update GitHub CLI'; exit 1; }
test "$(gh api user --jq .id)" = 340979120 || { echo 'Expected the designated reviewer'; exit 1; }
repo=repos/metrixkeepai/homehive-ai-hub
branch=feature/aws-staging-native
test "$(gh api "$repo/commits/$branch" --jq .sha)" = "$sha" || { echo 'Branch moved. Stop before the request.'; exit 1; }
for key in MK_RELAY_IP MK_RELAY_PORT; do
  gh api "$repo/environments/matrixkeep-aws-staging/variables/$key" --silent || { echo 'Existing approved transport settings required'; exit 1; }
done
git fetch --no-tags origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$sha"
area=$(mktemp -d "$HOME/mk-channel.XXXXXXXX")
trap 'cd "$HOME/mk-preview"; if [ -e "$area/src/.git" ]; then git worktree remove "$area/src"; fi; rm -rf -- "$area/venv"; rmdir "$area"' EXIT
git -c core.hooksPath=/dev/null worktree add --detach "$area/src" "$sha"
cd "$area/src"
python=python3
if ! python3 -IB -c 'import cryptography' >/dev/null 2>&1; then
  python3 -Im venv "$area/venv"
  python="$area/venv/bin/python"
  "$python" -Im pip --isolated install --quiet --disable-pip-version-check --only-binary=:all: --index-url https://pypi.org/simple 'cryptography==50.0.0'
fi
"$python" -IB deploy/aws-components/release/mac_channel.py "$sha"
