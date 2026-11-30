#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_REF:?} == refs/heads/feature/matrixkeep-mobile && ${GITHUB_SHA:?} =~ ^[0-9a-f]{40}$ ]]
project=matrixkeep-staging
region=europe-west2
service=matrixkeep-staging-mobile-api
scope=(--project="$project" --region="$region")
origin="https://$service-893477687403.$region.run.app"
repo="$region-docker.pkg.dev/$project/matrixkeep-mobile/mobile-api"
gcloud auth configure-docker "$region-docker.pkg.dev" --quiet
docker build --target runtime -t "$repo:$GITHUB_SHA" .
docker push "$repo:$GITHUB_SHA"
digest=$(gcloud artifacts docker images describe "$repo:$GITHUB_SHA" --project="$project" --format='value(image_summary.digest)')
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]]
bindings=()
for name in SUPABASE_URL SUPABASE_PUBLISHABLE_KEY SUPABASE_SERVICE_ROLE_KEY OPENAI_API_KEY APP_USER_CONNECTION_KEY_SECRET GOOGLE_CONNECTOR_CLIENT_ID GOOGLE_CONNECTOR_CLIENT_SECRET MICROSOFT_CONNECTOR_CLIENT_ID MICROSOFT_CONNECTOR_CLIENT_SECRET; do
  version=$(gcloud secrets versions list "$name" --project="$project" --filter='state=ENABLED' --sort-by='~createTime' --limit=1 --format='value(name)' | sed 's|.*/||')
  [[ $version =~ ^[1-9][0-9]*$ ]]
  bindings+=("$name=$name:$version")
done
flags="APP_ENV=staging@APP_ORIGIN=$origin@EXPECTED_SUPABASE_REF=cdfpupivjjamhvmfcvry@STRIPE_ENVIRONMENT=sandbox@PAYMENTS_ENABLED=false@MOBILE_API_ENABLED=true@MOBILE_SOURCE_SHA=$GITHUB_SHA"
if [[ -n ${MOBILE_APPLE_TEAM_ID:-} ]]; then
  [[ $MOBILE_APPLE_TEAM_ID =~ ^[A-Z0-9]{10}$ ]]
  flags+="@MOBILE_APPLE_TEAM_ID=$MOBILE_APPLE_TEAM_ID"
fi
if [[ -n ${MOBILE_ANDROID_CERT_SHA256:-} ]]; then
  [[ $MOBILE_ANDROID_CERT_SHA256 =~ ^([A-Fa-f0-9]{2}:){31}[A-Fa-f0-9]{2}(,([A-Fa-f0-9]{2}:){31}[A-Fa-f0-9]{2})*$ ]]
  flags+="@MOBILE_ANDROID_CERT_SHA256=$MOBILE_ANDROID_CERT_SHA256"
fi
bootstrap=false
if [[ ${1:-} == bootstrap ]]; then
 [[ ${GITHUB_ACTIONS:-false} != true ]]
 bootstrap=true
fi
gcloud run deploy "$service" "${scope[@]}" --image="$repo@$digest" --command=node --args=server/mobile.mjs \
  --service-account="matrixkeep-mobile-runtime@$project.iam.gserviceaccount.com" --set-secrets="$(IFS=,; echo "${bindings[*]}")" \
  --set-env-vars="^@^$flags" --min=0 --max=2 --memory=512Mi --cpu=1 --timeout=120 --quiet
if [[ $bootstrap == true ]]; then exit 0; fi
curl --fail --silent "$origin/health/ready" | jq -e --arg sha "$GITHUB_SHA" '.status=="ok" and .source==$sha'
[[ $(curl --silent --output /dev/null --write-out '%{http_code}' -X POST "$origin/api/mobile/v1/askSera") == 401 ]]
[[ $(curl --silent --output /dev/null --write-out '%{http_code}' "$origin/app") == 404 ]]
