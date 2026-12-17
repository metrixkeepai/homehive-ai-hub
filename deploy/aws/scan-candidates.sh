#!/usr/bin/env bash
# Disposable GitHub runner only. No registry login or publish.
set -euo pipefail
cd "$(dirname "$0")"
: "${RUNNER_TEMP:?}" "${GITHUB_SHA:?}"
[[ $(uname -m) == x86_64 && "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ ]]
export DOCKER_DEFAULT_PLATFORM=linux/amd64
scratch=$(mktemp -d "$RUNNER_TEMP/scan.XXXXXXXX")
evidence="$RUNNER_TEMP/mk-evidence"
mkdir -m 700 "$evidence"
trap 'rm -rf "$scratch"' EXIT
pull() {
  docker pull --platform linux/amd64 "$1" >&2
  docker image inspect --format '{{index .RepoDigests 0}}' "$1"
}
nginx=$(pull nginxinc/nginx-unprivileged@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03)
echo "base nginx $nginx"
for proxy in gateway files; do
  file=gateway.conf
  if [[ $proxy == files ]]; then file=storage.conf; fi
  cp "$file" "$scratch/default.conf"
  printf 'FROM %s\nCOPY default.conf /etc/nginx/conf.d/default.conf\n' "$nginx" |
    docker build -t "mk-local/$proxy:check" -f - "$scratch"
  docker run --rm --network none --entrypoint nginx "mk-local/$proxy:check" -t
done
for spec in auth=supabase/gotrue@sha256:85c8323c05854ba911a8b2968c513e7e1b4cf7ebf75a30124ae923e7127cf01f rest=postgrest/postgrest@sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf storage=supabase/storage-api@sha256:4d72e2a446855a8c5e9c91b5772b39a28e9f492ef032bb30f2bb9e9749efca6f; do
  ref=$(pull "${spec#*=}")
  echo "base ${spec%=*} $ref"
  docker tag "$ref" "mk-local/${spec%=*}:check"
done
docker tag mk-local/runtime:check mk-local/web:check
docker tag mk-local/migrator:check mk-local/migrate:check
docker tag mk-local/connector-worker:check mk-local/connector:check
components=(auth connector files gateway mail migrate rest storage tick web)
failed=0
for c in "${components[@]}"; do
  # Apply upstream distribution fixes in candidate layers, preserving the original runtime user.
  src="mk-local/$c:check"
  case "$c" in
    rest)
      # A static binary can produce no package inventory. Preserve version evidence,
      # but never count version output as a complete vulnerability scan.
      docker image inspect --format '{{json .Config.Entrypoint}} {{json .Config.Cmd}}' "$src"
      exe=$(docker image inspect --format '{{index .Config.Cmd 0}}' "$src")
      [[ ${exe##*/} == postgrest ]]
      docker run --rm --network none --entrypoint "$exe" "$src" --version | tee "$evidence/rest-version.txt"
      grep -F '14.18' "$evidence/rest-version.txt" || failed=1
      # Capture artifact-level evidence independently of the language scanner.
      # No software composition clearance from a binary hash alone.
      cid=$(docker create --network none "$src")
      docker export "$cid" | python3 -B rest_inventory.py "$evidence" || failed=1
      docker rm "$cid" >/dev/null
      ;;
    *)
      user=$(docker image inspect --format '{{.Config.User}}' "$src")
      [[ "${user:-0}" =~ ^[A-Za-z0-9_.:-]+$ ]]
      {
        echo "FROM $src"
        echo "USER 0"
        case "$c" in
          files|gateway)
            echo "RUN cp /etc/nginx/nginx.conf /tmp/mk.conf && apk del nginx-module-geoip nginx-module-image-filter nginx-module-njs nginx-module-xslt && apk upgrade --no-cache && apk add --no-cache 'nginx=1.30.9-r0' && mv /tmp/mk.conf /etc/nginx/nginx.conf" ;;
          auth|storage) echo 'RUN apk upgrade --no-cache' ;;
          *) echo 'RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends upgrade && rm -rf /var/lib/apt/lists/*' ;;
        esac
        case "$c" in
          migrate) echo 'CMD ["node","scripts/migrate.mjs"]' ;;
          web) echo 'CMD ["node","server/start.mjs"]' ;;
        esac
        case "$c" in
          migrate|mail|tick|web|connector) echo 'RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /root/.npm' ;;
        esac
        echo "USER ${user:-0}"
      } | docker build --network=default -t "mk-local/$c:patched" -f - "$scratch"
      docker tag "mk-local/$c:patched" "$src"
      if [[ $c == gateway || $c == files ]]; then
        docker run --rm --network none --entrypoint nginx "$src" -t
        if ! docker run --rm --network none --entrypoint sh "$src" -c 'v=$(apk info -v nginx | sed -n "s/^nginx-\\([0-9].*\\)$/\\1/p" | head -1); test -n "$v" && test "$(apk version -t "$v" 1.30.7-r0)" != "<"'; then
          echo "Blocked $c, required nginx package version unavailable"
          failed=1
        fi
      fi
      ;;
  esac
  id=$(docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Id}}' "mk-local/$c:check")
  echo "candidate $c $id" | tee -a "$evidence/images.txt"
  docker image inspect --format '{{json .Config.Entrypoint}} {{json .Config.Cmd}}' "$src" > "$evidence/$c-launch.txt"
  if [[ $c == migrate ]]; then
    docker run --rm --network none --entrypoint node "$src" --check scripts/migrate.mjs
  fi
  [[ $id =~ ^linux/amd64\ sha256:[0-9a-f]{64}$ ]]
done
scanner=$(pull aquasec/trivy@sha256:bcc376de8d77cfe086a917230e818dc9f8528e3c852f7b1aff648949b6258d1c)
echo "scanner $scanner"
mkdir "$scratch/cache"
scan_user=(--user "$(id -u):$(id -g)" -e HOME=/cache)
docker run --rm "${scan_user[@]}" -v "$scratch/cache:/cache" "$scanner" image --cache-dir /cache --download-db-only --no-progress
for c in "${components[@]}"; do
  docker save "mk-local/$c:check" -o "$scratch/image.tar"
  trivy=(docker run --rm "${scan_user[@]}" --network none -v "$scratch/cache:/cache" -v "$scratch/image.tar:/image.tar:ro" "$scanner" image --cache-dir /cache --input /image.tar --skip-db-update --skip-java-db-update --offline-scan --scanners vuln)
  "${trivy[@]}" --format cyclonedx > "$evidence/$c.cdx.json" || failed=1
  if "${trivy[@]}" --list-all-pkgs --format json > "$evidence/$c.json"; then
    python3 - "$c" "$evidence/$c.json" <<'PY' || failed=1
import json,sys
report=json.load(open(sys.argv[2]))
if not report.get('SchemaVersion') or not any(r.get('Packages') for r in report.get('Results') or []):
    sys.exit('Incomplete vulnerability inventory for '+sys.argv[1])
issues=[v for item in report['Results'] for v in item.get('Vulnerabilities',[]) if v['Severity'] in ('HIGH','CRITICAL')]
print('scan',sys.argv[1],{k:sum(v['Severity']==k for v in issues) for k in ('HIGH','CRITICAL')})
for v in sorted(issues,key=lambda x:x['Severity']!='CRITICAL'):
    print('finding',sys.argv[1],v['Severity'],v['VulnerabilityID'],v['PkgName'],v['InstalledVersion'],v.get('FixedVersion','no fix'))
sys.exit(int(bool(issues)))
PY
  else
    echo "incomplete scan $c"
    failed=1
  fi
  rm -f "$scratch/image.tar"
done
exit "$failed"
