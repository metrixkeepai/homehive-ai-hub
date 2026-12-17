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
test "$(gh api user --jq .id)" != 340979120
case "$(git remote get-url --push origin)" in
 https://github.com/metrixkeepai/homehive-ai-hub|https://github.com/metrixkeepai/homehive-ai-hub.git|git@github.com:metrixkeepai/homehive-ai-hub.git) ;;
 *) exit 1 ;;
esac
test "$(git ls-remote origin refs/heads/$branch | cut -f1)" = "$base"
dest=deploy/aws-components/release/validation-request.json
test ! -e "$dest" && test ! -L "$dest"
read -r -p 'Paste public certificate JSON only: ' challenge </dev/tty
printf '%s' "$challenge" | python3 -IB -c '
import json,re,sys
value=json.load(sys.stdin)
if list(value)!=["certificate"] or not re.fullmatch("[0-9a-f]{64}",value["certificate"]): raise SystemExit(1)
with open(sys.argv[1],"x") as f: print(json.dumps(value,sort_keys=True),file=f)
' "$dest"
git add -- "$dest"
git commit -m 'Request 49964001365 validation only' -- "$dest"
test "$(git diff --name-only "$base" HEAD)" = "$dest"
git push origin "HEAD:refs/heads/$branch"
