#!/usr/bin/env bash
# Bind the actual post-APK image to both cold-cache builds and the reviewed executable.
set -euo pipefail
[[ ${RUNNER_ENVIRONMENT:-} == github-hosted && ${GITHUB_REPOSITORY:-} == metrixkeepai/homehive-ai-hub && ${GITHUB_REF:-} == refs/heads/feature/aws-staging-native ]]
out=$1
test -e "$out/reproduced"
image=mk-local/auth:check
id=$(docker image inspect --format '{{.Id}}' "$image")
[[ $id =~ ^sha256:[a-f0-9]{64}$ ]]
[[ $(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$id") == linux/amd64 ]]
[[ $(docker image inspect --format '{{json .Config.Cmd}}' "$id") == '["auth"]' ]]
[[ $(docker image inspect --format '{{json .Config.Entrypoint}}' "$id") == null ]]
docker inspect --format '{{.Id}} {{.Architecture}} {{.Config.Cmd}} {{.Config.Entrypoint}}' "$id" | tee "$out/image.txt"
docker run --rm --network none --entrypoint sh "$id" -ec 'test "$(command -v auth)" = /usr/local/bin/auth'
tmp=$(mktemp -d "$RUNNER_TEMP/auth-extract.XXXXXXXX")
cid=''
cleanup() {
  if [[ -n "$cid" ]]; then docker rm "$cid" >/dev/null || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
cid=$(docker create --network none "$id")
docker cp "$cid:/usr/local/bin/auth" "$tmp/auth"
[[ -f "$tmp/auth" && ! -L "$tmp/auth" ]]
hash=$(sha256sum "$tmp/auth" | cut -d' ' -f1)
printf '%s  /usr/local/bin/auth\n' "$hash" | tee "$out/auth-binary.sha256"
[[ $hash == "$(cat "$out/expected")" ]]
[[ $hash == 097296f00038c5c48e3e8b38f59cec3680c28fdf5f6dab359d8d96992938791e ]] || {
  echo 'Auth executable changed since run 49950632021. Reassess backport evidence before release.' >&2
  exit 1
}
