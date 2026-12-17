#!/bin/bash
# Run by an existing authorised operator, never by the environment reviewer.
set -euo pipefail
umask 077
base=${1:?base commit}
[[ "$base" =~ ^[0-9a-f]{40}$ ]]
branch=feature/aws-staging-native
test "$(git branch --show-current)" = "$branch"
test "$(git rev-parse HEAD)" = "$base"
test -z "$(git status --porcelain)"
test "$(gh api user --jq .id)" = 96831922
case "$(git remote get-url --push origin)" in
 https://github.com/metrixkeepai/homehive-ai-hub|https://github.com/metrixkeepai/homehive-ai-hub.git|git@github.com:metrixkeepai/homehive-ai-hub.git) ;;
 *) exit 1 ;;
esac
test "$(git ls-remote origin refs/heads/$branch | cut -f1)" = "$base"
dest=deploy/aws-components/release/publication-request.json
test ! -e "$dest" && test ! -L "$dest"
(set -C; printf '%s\n' '{"release":"49964001365","purpose":"publish-exact","record":"7814772a24884fcfeff9bc696e15fbb4521354dead24f98f6e7eb6f67e9a2d92","account":"093466102726","region":"eu-west-2","validated":"50096010164"}' > "$dest")
git add -- "$dest"
git commit -m 'Request 49964001365 exact publication' -- "$dest"
test "$(git diff --name-only "$base" HEAD)" = "$dest"
git push origin "HEAD:refs/heads/$branch"
printf 'Publication request commit %s\n' "$(git rev-parse HEAD)"
echo 'Find the publication run at https://github.com/metrixkeepai/homehive-ai-hub/actions/workflows/aws-exact-publication.yml'
