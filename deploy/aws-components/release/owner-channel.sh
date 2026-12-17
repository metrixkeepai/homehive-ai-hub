#!/bin/bash
# Run only after an existing authorised operator and protected validation request are ready.
set -euo pipefail
umask 077
ulimit -c 0
sha=${1:?pinned revision required}
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$(uname -s)" == Darwin ]]
cd "$HOME/mk-preview"
unset GH_DEBUG
export GH_HOST=github.com GH_PROMPT_DISABLED=1
command -v gh >/dev/null || { echo 'GitHub CLI required'; exit 1; }
gh attestation verify --help | grep 'signer-digest' >/dev/null || { echo 'Update GitHub CLI'; exit 1; }
test "$(gh api user --jq .id)" = 340979120 || { echo 'Expected the designated reviewer'; exit 1; }
repo=repos/metrixkeepai/homehive-ai-hub
branch=feature/aws-staging-native
run=${2:?run ID}
[[ "$run" =~ ^[1-9][0-9]{7,15}$ ]]
git fetch --no-tags origin "$branch"
git merge-base --is-ancestor "$sha" FETCH_HEAD
area=$(mktemp -d "$HOME/mk-channel.XXXXXXXX")
trap 'cd "$HOME/mk-preview"; if [ -e "$area/src/.git" ]; then git worktree remove "$area/src"; fi; rm -rf -- "$area/venv"; rmdir "$area"' EXIT
git -c core.hooksPath=/dev/null worktree add --detach "$area/src" "$sha"
cd "$area/src"
if [[ ${3:-validate} == publish ]]; then
  python3 -IB deploy/aws-components/release/audit_publication.py active "$run" "${4:?UTC window start}" "${5:?staging SSO audit profile}"
fi
python=python3
if ! python3 -IB -c 'import cryptography' >/dev/null 2>&1; then
  python3 -Im venv "$area/venv"
  python="$area/venv/bin/python"
  "$python" -Im pip --isolated install --quiet --disable-pip-version-check --only-binary=:all: --index-url https://pypi.org/simple 'cryptography==50.0.0'
fi
"$python" -IB deploy/aws-components/release/outbound.py "$sha" "$run" "${3:-validate}"
