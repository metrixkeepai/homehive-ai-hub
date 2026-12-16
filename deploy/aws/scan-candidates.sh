#!/usr/bin/env bash
# Disposable GitHub runner only. No registry login or publish.
set -euo pipefail
cd "$(dirname "$0")"
: "${RUNNER_TEMP:?}" "${GITHUB_SHA:?}"
[[ $(uname -m) == x86_64 && "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ ]]
export DOCKER_DEFAULT_PLATFORM=linux/amd64
scratch=$(mktemp -d "$RUNNER_TEMP/scan.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT
pull() {
  docker pull --platform linux/amd64 "$1" >&2
  docker image inspect --format '{{index .RepoDigests 0}}' "$1"
}
nginx=$(pull nginxinc/nginx-unprivileged:stable-alpine)
echo "base nginx $nginx"
for proxy in gateway files; do
  file=gateway.conf
  if [[ $proxy == files ]]; then file=storage.conf; fi
  cp "$file" "$scratch/default.conf"
  printf 'FROM %s\nCOPY default.conf /etc/nginx/conf.d/default.conf\n' "$nginx" |
    docker build -t "mk-local/$proxy:check" -f - "$scratch"
  docker run --rm --network none --entrypoint nginx "mk-local/$proxy:check" -t
done
for spec in auth=supabase/gotrue:v2.199.0 rest=postgrest/postgrest:v14.18 storage=supabase/storage-api:v1.98.7; do
  ref=$(pull "${spec#*=}")
  echo "base ${spec%=*} $ref"
  docker tag "$ref" "mk-local/${spec%=*}:check"
done
docker tag mk-local/runtime:check mk-local/web:check
docker tag mk-local/migrator:check mk-local/migrate:check
docker tag mk-local/connector-worker:check mk-local/connector:check
components=(auth connector files gateway mail migrate rest storage tick web)
for c in "${components[@]}"; do
  id=$(docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Id}}' "mk-local/$c:check")
  echo "candidate $c $id"
  [[ $id =~ ^linux/amd64\ sha256:[0-9a-f]{64}$ ]]
done
scanner=$(pull aquasec/trivy:0.69.3)
echo "scanner $scanner"
mkdir "$scratch/cache"
docker run --rm -v "$scratch/cache:/cache" "$scanner" image --cache-dir /cache --download-db-only --no-progress
failed=0
for c in "${components[@]}"; do
  docker save "mk-local/$c:check" -o "$scratch/image.tar"
  if docker run --rm --network none -v "$scratch/cache:/cache" -v "$scratch/image.tar:/image.tar:ro" "$scanner" image --cache-dir /cache --input /image.tar --skip-db-update --skip-java-db-update --offline-scan --scanners vuln --severity HIGH,CRITICAL --format json > "$scratch/report.json"; then
    python3 - "$c" "$scratch/report.json" <<'PY' || failed=1
import json,sys
report=json.load(open(sys.argv[2]))
assert report.get('SchemaVersion') and report.get('Results'), 'Missing results'
issues=[v for item in report['Results'] for v in item.get('Vulnerabilities',[])]
print('scan',sys.argv[1],{k:sum(v['Severity']==k for v in issues) for k in ('HIGH','CRITICAL')})
for v in issues[:30]:
    print('finding',sys.argv[1],v['VulnerabilityID'],v['PkgName'],v['InstalledVersion'],v.get('FixedVersion','no fix'))
sys.exit(int(bool(issues)))
PY
  else
    echo "incomplete scan $c"
    failed=1
  fi
  rm -f "$scratch/image.tar"
done
exit "$failed"
