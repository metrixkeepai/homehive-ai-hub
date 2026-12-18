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
for spec in auth=supabase/gotrue@sha256:85c8323c05854ba911a8b2968c513e7e1b4cf7ebf75a30124ae923e7127cf01f storage=supabase/storage-api@sha256:a312c1b1b0b241fe9bdddcd53f006056d9660db1c9e2e2bcca2180db0e0a77e8; do
  ref=$(pull "${spec#*=}")
  echo "base ${spec%=*} $ref"
  docker tag "$ref" "mk-local/${spec%=*}:check"
done
# Preserve Storage's runtime tree. Only patch two dependency-free packages.
for item in systeminformation:5.33.16:R+Lh69IJXfJj6bfyH1In5cIR9FTr4hBS39YvlZHZjsK1p9cuELPq7hplZZIb56ZESMMb+DzdKqqE6Iomi01Mvg== ws:8.23.0:wCkmX8QMOrKjgO8HW2WyDbTSGeqkocxgDzS9iR79rEAexty6/2qzilx3Ag8Tqf9ykop3irLKle0MtVn5qjVnoQ==; do
  IFS=: read -r pkg ver hash <<<"$item"
  curl -fsSL "https://registry.npmjs.org/$pkg/-/$pkg-$ver.tgz" -o "$scratch/pkg.tgz"
  [[ $(openssl dgst -sha512 -binary "$scratch/pkg.tgz" | openssl base64 -A) == "$hash" ]]
  mkdir "$scratch/$pkg"
  tar xzf "$scratch/pkg.tgz" --strip-components=1 -C "$scratch/$pkg"
done
docker tag mk-local/rest:review mk-local/rest:check
cp -r ../../proof "$evidence/rest-runtime"
bash auth-rebuild.sh "$evidence"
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
      test "$(docker image inspect --format '{{.Id}}' "$src")" = "$(cat "$evidence/rest-runtime/rest-id.txt")"
      docker run --rm --network none "$src" --version | tee "$evidence/rest-version.txt"
      grep -F '14.18' "$evidence/rest-version.txt" || failed=1
      cid=$(docker create --network none "$src")
      docker export "$cid" | python3 -B rest_inventory.py "$evidence" || failed=1
      docker cp "$cid:/bin/postgrest" "$scratch/postgrest"
      echo "48ad171a84e1b63cd5e85534128e5bd26604be355808ff932f4d106c8f01fcf4  $scratch/postgrest" | sha256sum -c -
      docker rm "$cid" >/dev/null
      python3 -B ../aws-components/rest/graph_gate.py "$evidence/rest-runtime" || failed=1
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
          auth|storage|connector|web|mail|migrate|tick) echo 'RUN apk upgrade --no-cache' ;;
          *) exit 1 ;;
        esac
        case "$c" in
          storage)
            echo 'RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /app/node_modules/ws /app/node_modules/systeminformation'
            echo 'COPY ws /app/node_modules/ws'
            echo 'COPY systeminformation /app/node_modules/systeminformation'
            ;;
          migrate) echo 'CMD ["node","scripts/migrate.mjs"]' ;;
          web) echo 'CMD ["node","server/start.mjs"]' ;;
        esac
        case "$c" in
          migrate|mail|tick|web|connector) echo 'RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /root/.npm' ;;
        esac
        echo "USER ${user:-0}"
      } | docker build --no-cache --network=default -t "mk-local/$c:patched" -f - "$scratch"
      docker tag "mk-local/$c:patched" "$src"
      # All three APK splits must contain the BusyBox vendor fixes. Preserve the runtime user.
      docker run --rm --network none --entrypoint /bin/sh "$src" -ec '
        case "$(cat /etc/alpine-release)" in
          3.24.*) floor=1.37.0-r35 ;;
          3.25.*) floor=1.38.0-r13 ;;
          *) echo "Unexpected Alpine branch" >&2; exit 1 ;;
        esac
        for pkg in busybox busybox-binsh ssl_client; do
          ver=$(grep -A1 "^P:${pkg}$" /lib/apk/db/installed | sed -n "s/^V://p")
          test -n "$ver"
          case "$(apk version -t "$ver" "$floor")" in
            "="|">") printf "%s %s minimum %s\\n" "$pkg" "$ver" "$floor" ;;
            *) echo "Blocked $pkg $ver requires $floor" >&2; exit 1 ;;
          esac
        done
      ' | tee "$evidence/$c-busybox.txt"
      if [[ $c == gateway || $c == files ]]; then
        docker run --rm --network none --entrypoint nginx "$src" -t
        # APK's human-readable info output differs between releases. Check both
        # the exact installed package record and the actual executable.
        if ! docker run --rm --network none --entrypoint sh "$src" -ec '
          grep -A1 "^P:nginx$" /lib/apk/db/installed | grep -Fx "V:1.30.9-r0"
          nginx -v 2>&1 | grep -Fx "nginx version: nginx/1.30.9"
        '; then
          echo "Blocked $c, required nginx package version unavailable"
          failed=1
        fi
      fi
      ;;
  esac
  id=$(docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Id}}' "mk-local/$c:check")
  echo "candidate $c $id" | tee -a "$evidence/images.txt"
  docker image inspect --format '{{json .Config.Entrypoint}} {{json .Config.Cmd}}' "$src" > "$evidence/$c-launch.txt"
  case "$c" in
    storage)
      docker run --rm --network none --entrypoint node "$src" -e 'for (const [n,v] of [["ws","8.23.0"],["systeminformation","5.33.16"]]) {require(n); if(require("/app/node_modules/"+n+"/package.json").version!==v)process.exit(1)}' || failed=1 ;;
    web|connector)
      docker run --rm --network none --entrypoint sh "$src" -ec 'node -v; pdftotext -v; mutool -v; node -e "require(\"node:crypto\")"' || failed=1 ;;
    mail)
      docker run --rm --network none --entrypoint python3 "$src" -c 'import ssl, smtplib, email' || failed=1 ;;
    tick)
      docker run --rm --network none --entrypoint node "$src" --input-type=module -e 'import postgres from "postgres"; if(typeof postgres!=="function") process.exit(1)' || failed=1 ;;
  esac
  if [[ $c == migrate ]]; then
    docker run --rm --network none --entrypoint node "$src" --check scripts/migrate.mjs
    # Exercise the real default command through module imports and the staging
    # hostname guard. No reachable DB or credential is supplied.
    code=0
    docker run --rm --network none -e APP_ENV=staging -e AWS_DB_HOST=outside.invalid \
      -e DATABASE_MIGRATION_URL=postgresql://mk_migrate@outside.invalid/matrixkeep \
      "$src" > "$scratch/negative.log" 2>&1 || code=$?
    if [[ $code != 1 ]] || ! grep -Fq 'Error: AWS database boundary mismatch' "$scratch/negative.log"; then
      echo 'Migration command failed to enforce expected isolation'
      failed=1
    else
      echo 'Migration default command passed isolated negative target test'
    fi
  fi
  [[ $id =~ ^linux/amd64\ sha256:[0-9a-f]{64}$ ]]
done
# Run the actual final candidate on the disposable database, in addition to upstream regression.
bash auth-executable.sh "$evidence" || failed=1
MK_AUTH_CANDIDATE=1 REST_CANDIDATE=1 bash ../aws-components/contract/check.sh || failed=1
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
    refs=[u for u in v.get('References',[]) if u.startswith(('https://github.com/advisories/','https://github.com/','https://pkg.go.dev/vuln/','https://security.alpinelinux.org/','https://www.openssl.org/'))]
    print('advisory',json.dumps([sys.argv[1],v['VulnerabilityID'],v['PkgName'],v['InstalledVersion'],v.get('PkgPath',''),v.get('PrimaryURL',''),refs[:3]],separators=(',',':')))
    print('finding',sys.argv[1],v['Severity'],v['VulnerabilityID'],v['PkgName'],v['InstalledVersion'],v.get('FixedVersion','no fix'))
sys.exit(int(bool(issues)))
PY
  else
    echo "incomplete scan $c"
    failed=1
  fi
  python3 -B ../aws-components/release/oci_export.py add "$evidence" "$scratch/image.tar" "$c" || failed=1
  rm -f "$scratch/image.tar"
done
python3 -B ../aws-components/release/oci_export.py verify "$evidence" "$GITHUB_SHA" || failed=1
if [[ -f $evidence/oci-index.json ]]; then
  jq -r '.images|to_entries[]|[.key,.value.manifest,.value.config]|@tsv' "$evidence/oci-index.json"
fi
exit "$failed"
