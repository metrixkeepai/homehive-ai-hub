#!/usr/bin/env bash
# Ephemeral GitHub runner only. No cloud sessions or production secrets.
set -euo pipefail
[[ "${GITHUB_REPOSITORY:-}" == metrixkeepai/homehive-ai-hub && ( "${GITHUB_REF:-}" == refs/heads/feature/aws-staging-native || "${GITHUB_REF:-}" == refs/heads/review/staging-native-delivery-50335977929 ) && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
auth_image=supabase/gotrue@sha256:85c8323c05854ba911a8b2968c513e7e1b4cf7ebf75a30124ae923e7127cf01f
if [[ ${MK_AUTH_CANDIDATE:-0} == 1 ]]; then auth_image=mk-local/auth:check; fi
dbpass=$(openssl rand -hex 26)
jwt=$(openssl rand -hex 40)
printf '::add-mask::%s\n::add-mask::%s\n' "$dbpass" "$jwt"
net=mk-ci-$GITHUB_RUN_ID
docker network create --internal "$net" >/dev/null
cleanup(){
 docker rm -f mk-rest mk-auth mk-pg mk-smtp >/dev/null 2>&1 || true
 docker network rm "$net" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker run -d --name mk-pg --network "$net" -e POSTGRES_PASSWORD="$dbpass" -e POSTGRES_DB=matrixkeep postgres:17-bookworm
for i in {1..60}; do docker exec mk-pg pg_isready -h 127.0.0.1 -U postgres && break; sleep 1; done
sql(){ docker exec -i mk-pg psql -X -v ON_ERROR_STOP=1 -U postgres matrixkeep "$@"; }
sql <<SQL
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE ROLE authenticator NOINHERIT LOGIN PASSWORD '$dbpass';
GRANT authenticated,anon TO authenticator;
CREATE ROLE supabase_auth_admin NOINHERIT LOGIN PASSWORD '$dbpass';
CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
ALTER ROLE supabase_auth_admin SET search_path=auth;
GRANT USAGE ON SCHEMA auth TO postgres;
SQL
# GoTrue creates auth.uid and auth.role as their schema owner. Never pre-create them here.
docker run -d --network "$net" --name mk-smtp axllent/mailpit:v1.27.4
docker run -d --network "$net" --name mk-auth -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 \
 -e API_EXTERNAL_URL=http://mk-auth:9999 -e GOTRUE_SITE_URL=http://mk-auth:9999 \
 -e GOTRUE_JWT_AUD=authenticated -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e GOTRUE_JWT_SECRET="$jwt" \
 -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_DB_DATABASE_URL="postgres://supabase_auth_admin:$dbpass@mk-pg:5432/matrixkeep?sslmode=disable" \
 -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=false -e GOTRUE_MAILER_URLPATHS_CONFIRMATION=/verify -e GOTRUE_MAILER_URLPATHS_RECOVERY=/verify -e GOTRUE_SMTP_MAX_FREQUENCY=1s \
 -e GOTRUE_SMTP_HOST=mk-smtp -e GOTRUE_SMTP_PORT=1025 -e GOTRUE_SMTP_ADMIN_EMAIL=sender@example.test \
 -e GOTRUE_RATE_LIMIT_EMAIL_SENT=20 "$auth_image"
for i in {1..45}; do
  if [[ "$(docker inspect -f '{{.State.Running}}' mk-auth)" != true ]]; then
    docker logs --tail 3 mk-auth 2>&1 | sed -E 's@postgres(ql)?://[^ ]+@REDACTED@g' | cut -c1-450
    exit 1
  fi
  [[ "$(sql -Atc "select to_regclass('auth.users') is not null and to_regprocedure('auth.uid()') is not null")" == t ]] && break
  sleep 1
done
sql <<'SQL'
GRANT USAGE ON SCHEMA auth TO authenticated,anon,service_role;
GRANT EXECUTE ON FUNCTION auth.uid(),auth.role() TO authenticated,anon,service_role;
SQL
sql < ../../drizzle/migrations/0000*.sql
docker run -d --network "$net" --name mk-rest -e PGRST_DB_URI="postgres://authenticator:$dbpass@mk-pg:5432/matrixkeep?sslmode=disable" \
 -e PGRST_JWT_SECRET="$jwt" -e PGRST_DB_ANON_ROLE=anon -e PGRST_DB_SCHEMAS=public postgrest/postgrest@sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf
docker run --rm -i --network "$net" python:3.12-slim python - < auth-smoke.py
