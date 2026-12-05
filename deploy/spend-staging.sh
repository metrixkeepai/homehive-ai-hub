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
action=$(git log -1 --format=%s)
[[ "$action" == *"[catalogue]"* || "$action" == *"[preview]"* || "$action" == *"[qa]"* ]] || exit 0
gcloud auth configure-docker "$region-docker.pkg.dev" --quiet
bindings=$(jq -er '[.spec.template.spec.containers[0].env[]|select(.name|IN("SUPABASE_URL","SUPABASE_SERVICE_ROLE_KEY"))|"\(.name)=\(.valueFrom.secretKeyRef.name):\(.valueFrom.secretKeyRef.key)"]|if length==2 then join(",") else error("Staging bindings missing") end' <<<"$before")
if [[ "$action" == *"[catalogue]"* ]]; then
 tag="$repo/catalogue:$head_sha"
 printf 'FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54\nCOPY finops-catalogue.mjs /job.mjs\nUSER node\nCMD ["node","/job.mjs"]\n' | docker build -t "$tag" -f - scripts/nango
 docker push "$tag"
 image=$(docker inspect --format '{{index .RepoDigests 0}}' "$tag")
 for pass in 1 2; do
 gcloud run jobs deploy matrixkeep-staging-spend-qa "${args[@]}" --image="$image" --command=node --args=/job.mjs --max-retries=0 --tasks=1 --task-timeout=600s --service-account="matrixkeep-web@$project.iam.gserviceaccount.com" --set-secrets="$bindings,NANGO_API_KEY=NANGO_API_KEY:latest" --set-env-vars="APP_ENV=staging,NANGO_ENVIRONMENT=dev,QA_RUN=$GITHUB_RUN_ID,PASS=$pass" --execute-now --wait
 done
 exit 0
fi
