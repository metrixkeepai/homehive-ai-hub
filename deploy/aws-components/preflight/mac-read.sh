#!/bin/bash
# Run from the existing clone. Requires a pinned and reviewed revision.
set -euo pipefail
umask 077
sha=${1:?expected a 40 character review revision}
[[ "$sha" =~ ^[a-f0-9]{40}$ ]]
command -v aws >/dev/null
command -v python3 >/dev/null
case "$(git remote get-url origin)" in
  https://github.com/metrixkeepai/homehive-ai-hub|https://github.com/metrixkeepai/homehive-ai-hub.git|git@github.com:metrixkeepai/homehive-ai-hub.git) ;;
  *) echo 'Stopped. Check expected Git origin.' >&2; exit 1 ;;
esac
git merge-base --is-ancestor "$sha" FETCH_HEAD
folder=$(mktemp -d "$HOME/mk-read.XXXXXXXX")
git worktree add --detach "$folder/source" "$sha"
trap 'git worktree remove "$folder/source" && rmdir "$folder"' EXIT
python3 -IB "$folder/source/deploy/aws-components/preflight/aws_readiness.py" "$sha"
