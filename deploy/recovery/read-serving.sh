#!/usr/bin/env bash
set -euo pipefail
project=matrixkeep-production
region=europe-west2
args=(--project="$project" --region="$region")
traffic=$(gcloud run services describe matrixkeep-production-web "${args[@]}" --format=json)
revision=$(jq -er '[.status.traffic[] | select(.percent>0)] | select(length==1 and .[0].percent==100) | .[0].revisionName' <<<"$traffic")
meta=$(gcloud run revisions describe "$revision" "${args[@]}" --format=json)
sha=$(jq -er '.metadata.labels["source-commit"]' <<<"$meta")
echo "Serving revision=$revision source=$sha traffic=100%"
if [[ ${1:-} == current-inventory ]]; then
  # This is an inventory, not a replacement for historical owner acceptance.
  # Report only allowlisted, non-secret metadata and require a ready revision.
  jq -ec --arg revision "$revision" --arg sha "$sha" '
    select(any(.status.conditions[]; .type=="Ready" and .status=="True")) |
    select(.spec.serviceAccountName=="matrixkeep-web@matrixkeep-production.iam.gserviceaccount.com") |
    (.spec.containers[0].env | map(select(.name|IN("APP_ENV","APP_ORIGIN","EXPECTED_SUPABASE_REF","STRIPE_ENVIRONMENT","PAYMENTS_ENABLED"))) | map({key:.name,value:.value}) | from_entries) as $flags |
    select($flags.APP_ENV=="production" and $flags.APP_ORIGIN=="https://matrixkeep.com" and $flags.EXPECTED_SUPABASE_REF=="caqtifaytqukimdkyahv" and $flags.STRIPE_ENVIRONMENT=="live") |
    (.spec.containers[0].env | map(select(.name|IN("SUPABASE_URL","SUPABASE_SERVICE_ROLE_KEY","OPENAI_API_KEY","STRIPE_SECRET_KEY","STRIPE_WEBHOOK_SECRET")) | select(.valueFrom.secretKeyRef != null) | {name:.name,version:.valueFrom.secretKeyRef.key})) as $bindings |
    select(($bindings|length)==5) |
    {revision:$revision, source_sha:$sha, image_digest:.status.imageDigest, traffic_percent:100, ready:true, service_account:.spec.serviceAccountName, runtime:$flags, pinned_secret_bindings:$bindings}
  ' <<<"$meta"
  echo "Current ready serving revision is the pre-promotion rollback candidate: $revision"
  historical=matrixkeep-production-web-00031-taz
  if historical_meta=$(gcloud run revisions describe "$historical" "${args[@]}" --format=json 2>/dev/null); then
    jq -ec --arg revision "$historical" '
      {historical_revision:$revision, source_sha:.metadata.labels["source-commit"], image_digest:.status.imageDigest, ready:any(.status.conditions[]; .type=="Ready" and .status=="True")}
    ' <<<"$historical_meta"
  else
    echo "Historical rollback candidate is unavailable; do not rely on it."
  fi
else
  [[ $revision == "$(jq -r .production_revision deploy/recovery/owner-acceptance.json)" ]]
  [[ $sha == "$(jq -r .source_sha deploy/recovery/owner-acceptance.json)" ]]
fi
job=matrixkeep-production-mail-worker
gcloud scheduler jobs describe "$job" --project="$project" --location="$region" --format=json |
  jq -e --arg job "$job" '.state=="ENABLED" and (.httpTarget.uri|endswith("/jobs/"+$job+":run"))' >/dev/null
# A new scheduled execution may already be running. Inspect the most recent completed one.
gcloud run jobs executions list --job="$job" "${args[@]}" --limit=8 --format=json |
  jq -ec '[.[]|select(.status.completionTime)]|sort_by(.status.completionTime)|last |
    select((now-(.status.completionTime|sub("\\.[0-9]+Z$";"Z")|fromdateiso8601))<1200) |
    select(any(.status.conditions[];.type=="Completed" and .status=="True")) |
    {mail_worker:.metadata.name,completed:.status.completionTime,scheduler:"ENABLED"}'
