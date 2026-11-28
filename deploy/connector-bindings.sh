#!/usr/bin/env bash
# Only query secret metadata. Never fetch or log credential values.
set -euo pipefail
project=matrixkeep-production
region=europe-west2
service=$project-web
revision=${1:-}
if [[ -z $revision ]]; then
  revision=$(gcloud run services describe "$service" --project="$project" --region="$region" --format=json |
    jq -er '[.status.traffic[] | select(.percent==100)] | select(length==1) | .[0].revisionName')
fi
[[ $revision == "$service"-* ]]
meta=$(gcloud run revisions describe "$revision" --project="$project" --region="$region" --format=json)
jq -e --arg sa "matrixkeep-web@$project.iam.gserviceaccount.com" '.spec.serviceAccountName==$sa and any(.status.conditions[];.type=="Ready" and .status=="True")' <<<"$meta" >/dev/null
echo "Checking production revision $revision"
inventory=$(gcloud secrets list --project="$project" --format='value(name)' | sed 's|.*/||')
status=0
for key in APP_USER_CONNECTION_KEY_SECRET GOOGLE_CONNECTOR_CLIENT_ID GOOGLE_CONNECTOR_CLIENT_SECRET MICROSOFT_CONNECTOR_CLIENT_ID MICROSOFT_CONNECTOR_CLIENT_SECRET; do
  available=false
  bound=false
  if grep -Fxq "$key" <<<"$inventory"; then
    versions=$(gcloud secrets versions list "$key" --project="$project" --filter='state=ENABLED' --format='value(name)' | sed 's|.*/||')
    [[ -z $versions ]] || available=true
    version=$(jq -r --arg k "$key" '.spec.containers[0].env[]|select(.name==$k and .valueFrom.secretKeyRef.name==$k)|.valueFrom.secretKeyRef.key' <<<"$meta")
    if [[ $version =~ ^[1-9][0-9]*$ ]] && grep -Fxq "$version" <<<"$versions"; then bound=true; fi
  fi
  echo "$key enabled_version=$available bound_to_ready_revision=$bound"
  [[ $bound == true ]] || status=1
done
# Run the flag query with the revision's identity and its own pinned database bindings.
# Keep credential material inside Cloud Run. Return only a pass/fail exit status.
bindings=()
for key in SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY APP_USER_CONNECTION_KEY_SECRET; do
  version=$(jq -er --arg k "$key" '.spec.containers[0].env[]|select(.name==$k and .valueFrom.secretKeyRef.name==$k)|.valueFrom.secretKeyRef.key' <<<"$meta")
  [[ $version =~ ^[1-9][0-9]*$ ]]
  bindings+=("$key=$key:$version")
done
code=$(cat <<'JS'
const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key, APP_USER_CONNECTION_KEY_SECRET: encryption } = process.env;
if (new URL(url).origin !== "https://caqtifaytqukimdkyahv.supabase.co" || Buffer.from(encryption, "base64").length !== 32) throw Error("Invalid production connector configuration");
const response = await fetch(new URL("/rest/v1/feature_flags?key=eq.google_integrations&select=enabled,rollout,audiences", url), {headers: {apikey:key, Authorization:"Bearer "+key}});
if (!response.ok) throw Error("Could not read Google rollout");
const [flag] = await response.json();
if (!flag?.enabled || flag.rollout !== 100 || flag.audiences?.length !== 0) throw Error("Production Google rollout does not match the approved rollout");
JS
)
image=$(jq -er .status.imageDigest <<<"$meta")
gcloud run jobs deploy matrixkeep-production-connector-readiness --project="$project" --region="$region" --quiet \
  --service-account="matrixkeep-web@$project.iam.gserviceaccount.com" --image="$image" --command=node \
  --args="^@@^--input-type=module@@-e@@$code" --set-secrets="$(IFS=,; echo "${bindings[*]}")" \
  --tasks=1 --max-retries=0 --task-timeout=1m --execute-now --wait
exit "$status"
