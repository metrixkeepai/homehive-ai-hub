#!/usr/bin/env bash
set -euo pipefail
[[ $GITHUB_REF == refs/heads/feature/spend-commitments-subscriptions ]]
project=matrixkeep-staging
service=matrixkeep-staging-web
region=europe-west2
args=(--project="$project" --region="$region" --quiet)
repo="$region-docker.pkg.dev/$project/matrixkeep"
origin=https://matrixkeep-staging-web-893477687403.europe-west2.run.app
before=$(gcloud run services describe "$service" "${args[@]}" --format=json)
previous=$(jq -er '[.status.traffic[]|select(.percent==100)][0].revisionName' <<<"$before")
jq -e '.spec.template.spec.containers[0].env|map({key:.name,value:.value})|from_entries|.APP_ENV=="staging" and .EXPECTED_SUPABASE_REF=="cdfpupivjjamhvmfcvry" and .STRIPE_ENVIRONMENT=="sandbox"' <<<"$before" >/dev/null
gcloud auth configure-docker "$region-docker.pkg.dev" --quiet
build(){
  local target=$1 name=$2 tag="$repo/$2:spend-$GITHUB_SHA"
  docker build --target "$target" --label "org.opencontainers.image.revision=$GITHUB_SHA" -t "$tag" . >&2
  docker push "$tag" >&2
  local digest
  digest=$(gcloud artifacts docker images describe "$tag" --project="$project" --format='value(image_summary.digest)')
  [[ $digest =~ ^sha256:[a-f0-9]{64}$ ]]
  echo "$repo/$name@$digest"
}
image=$(build runtime web)
migrator=$(build migrator migrator)
gcloud run jobs deploy matrixkeep-staging-spend-migrate "${args[@]}" --image="$migrator" \
 --service-account="matrixkeep-migrator@$project.iam.gserviceaccount.com" --set-secrets=DATABASE_MIGRATION_URL=DATABASE_MIGRATION_URL:latest \
 --set-env-vars=APP_ENV=staging,EXPECTED_SUPABASE_REF=cdfpupivjjamhvmfcvry,ONLY_SPEND_STREAM=true --tasks=1 --max-retries=0 --execute-now --wait
bindings=()
for name in NANGO_API_KEY NANGO_WEBHOOK_SIGNING_KEY; do
 if gcloud secrets versions describe latest --secret="$name" --project="$project" --format='value(state)' 2>/dev/null | grep -qx ENABLED; then
   bindings+=(--update-secrets="$name=$name:latest")
 fi
done
gcloud run services update "$service" "${args[@]}" --image="$image" --no-traffic --tag=spend-preview --update-labels="source-commit=$GITHUB_SHA" "${bindings[@]}"
state=$(gcloud run services describe "$service" "${args[@]}" --format=json)
revision=$(jq -er '.status.traffic[]|select(.tag=="spend-preview")|.revisionName' <<<"$state")
url=$(jq -er '.status.traffic[]|select(.tag=="spend-preview")|.url' <<<"$state")
probe(){ for route in /health/live /health/ready /subscriptions; do curl --silent --show-error --fail --max-time 30 --retry 4 "$1$route" >/dev/null; done; }
probe "$url"
gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$revision=100"
if ! probe "$origin"; then gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$previous=100"; exit 1; fi
jq -n --arg revision "$revision" --arg sha "$GITHUB_SHA" --arg image "$image" --arg origin "$origin" '{revision:$revision,sha:$sha,image:$image,origin:$origin}' > spend-release.json
