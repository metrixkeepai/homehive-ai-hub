#!/usr/bin/env bash
set -euo pipefail
[[ $GITHUB_EVENT_NAME == push && $GITHUB_REF == refs/heads/feature/spend-commitments-subscriptions ]]
head_sha=$GITHUB_SHA
[[ $(git rev-parse HEAD) == "$head_sha" ]]
project=matrixkeep-staging
service=matrixkeep-staging-web
region=europe-west2
args=(--project="$project" --region="$region" --quiet)
repo="$region-docker.pkg.dev/$project/spend-stream"
origin=https://matrixkeep-staging-web-893477687403.europe-west2.run.app
before=$(gcloud run services describe "$service" "${args[@]}" --format=json)
previous=$(jq -er '[.status.traffic[]|select(.percent==100)][0].revisionName' <<<"$before")
jq -e '.spec.template.spec.containers[0].env|map({key:.name,value:.value})|from_entries|.APP_ENV=="staging" and .EXPECTED_SUPABASE_REF=="cdfpupivjjamhvmfcvry" and .STRIPE_ENVIRONMENT=="sandbox"' <<<"$before" >/dev/null
gcloud run revisions describe "$previous" "${args[@]}" --format=json | jq '{revision:.metadata.name,source:.metadata.labels["source-commit"],image:.spec.containers[0].image,digest:.status.imageDigest}'
jq '{latest:.status.latestCreatedRevisionName,ready:.status.latestReadyRevisionName,source:.metadata.labels["source-commit"],traffic:[.status.traffic[]|select(.percent>0)]}' <<<"$before"
