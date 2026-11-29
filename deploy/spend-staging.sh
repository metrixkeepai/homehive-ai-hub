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
gcloud auth configure-docker "$region-docker.pkg.dev" --quiet
build(){
  local target=$1 name=$2 tag="$repo/$2:spend-$head_sha"
  docker build --target "$target" --label "org.opencontainers.image.revision=$head_sha" -t "$tag" . >&2
  docker push "$tag" >&2
  local digest
  digest=$(gcloud artifacts docker images describe "$tag" --project="$project" --format='value(image_summary.digest)')
  [[ $digest =~ ^sha256:[a-f0-9]{64}$ ]]
  echo "$repo/$name@$digest"
}
if [[ $(git log -1 --format=%s) == *'[spend-browser-qa]'* ]]; then
  # The QA change exercises the serving image. Verify its source and traffic before testing.
  revision_json=$(gcloud run revisions describe "$previous" "${args[@]}" --format=json)
  image=$(jq -er '.spec.containers[0].image' <<<"$revision_json")
  [[ $image == "$repo/web@sha256:"* ]]
  app_sha=$(jq -er '.metadata.labels["source-commit"]' <<<"$before")
  [[ $app_sha =~ ^[a-f0-9]{40}$ ]]
  docker pull "$image"
  [[ $(docker image inspect "$image" --format='{{index .Config.Labels "org.opencontainers.image.revision"}}') == "$app_sha" ]]
  curl --silent --show-error --fail "$origin/health/ready" >/dev/null
  if [[ $(git log -1 --format=%s) == *'[bind-nango-dev]'* ]]; then
    gcloud run services update "$service" "${args[@]}" --image="$image" --no-traffic --tag=spend-preview \
      --update-env-vars=NANGO_ENVIRONMENT=dev \
      --update-secrets=NANGO_API_KEY=NANGO_API_KEY:latest,NANGO_WEBHOOK_SIGNING_KEY=NANGO_WEBHOOK_SIGNING_KEY:latest
    state=$(gcloud run services describe "$service" "${args[@]}" --format=json)
    revision=$(jq -er '.status.traffic[]|select(.tag=="spend-preview")|.revisionName' <<<"$state")
    url=$(jq -er '.status.traffic[]|select(.tag=="spend-preview")|.url' <<<"$state")
    curl --fail --silent --show-error "$url/health/ready" >/dev/null
    [[ $(curl --silent --output /dev/null --write-out '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{}' "$url/api/internal/spend-events") == 401 ]]
    gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$revision=100"
    if ! curl --fail --silent --show-error "$origin/health/ready" >/dev/null; then
      gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$previous=100"; exit 1
    fi
    previous=$revision
  fi
  jq -n --arg revision "$previous" --arg sha "$app_sha" --arg image "$image" --arg origin "$origin" '{revision:$revision,sha:$sha,image:$image,origin:$origin}' > spend-release.json
else
image=$(build runtime web)
migrator=$(build migrator migrator)
gcloud run jobs deploy matrixkeep-staging-spend-migrate "${args[@]}" --image="$migrator" \
 --service-account="matrixkeep-migrator@$project.iam.gserviceaccount.com" --set-secrets=DATABASE_MIGRATION_URL=DATABASE_MIGRATION_URL:latest \
 --set-env-vars=APP_ENV=staging,EXPECTED_SUPABASE_REF=cdfpupivjjamhvmfcvry,ONLY_SPEND_STREAM=true --tasks=1 --max-retries=0 --execute-now --wait
names=()
for name in NANGO_API_KEY NANGO_WEBHOOK_SIGNING_KEY; do
 if gcloud secrets versions describe latest --secret="$name" --project="$project" --format='value(state)' 2>/dev/null | grep -qx ENABLED; then
   names+=("$name=$name:latest")
 fi
done
bindings=()
if (( ${#names[@]} )); then bindings+=("--update-secrets=$(IFS=,; echo "${names[*]}")"); fi
gcloud run services update "$service" "${args[@]}" --image="$image" --no-traffic --tag=spend-preview --update-labels="source-commit=$head_sha" "${bindings[@]}"
state=$(gcloud run services describe "$service" "${args[@]}" --format=json)
revision=$(jq -er '.status.traffic[]|select(.tag=="spend-preview")|.revisionName' <<<"$state")
url=$(jq -er '.status.traffic[]|select(.tag=="spend-preview")|.url' <<<"$state")
probe(){ for route in /health/live /health/ready /subscriptions; do curl --silent --show-error --fail --max-time 30 --retry 4 "$1$route" >/dev/null; done; }
probe "$url"
gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$revision=100"
if ! probe "$origin"; then gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$previous=100"; exit 1; fi
jq -n --arg revision "$revision" --arg sha "$head_sha" --arg image "$image" --arg origin "$origin" '{revision:$revision,sha:$sha,image:$image,origin:$origin}' > spend-release.json
fi
if [[ $(git log -1 --format=%s) == *'[spend-browser-qa]'* ]]; then
  # Use the installed QA browsers from this web release; replace only the test entry point.
  qa_base="$repo/staging-qa:spend-$app_sha"
  qa_tag="$repo/staging-qa:spend-$head_sha"
  docker pull "$qa_base"
  [[ $(docker image inspect "$qa_base" --format='{{index .Config.Labels "org.opencontainers.image.revision"}}') == "$app_sha" ]]
  dir=$(mktemp -d)
  cp scripts/spend-staging-qa.mjs "$dir/"
  printf 'FROM %s\nCOPY --chown=node:node spend-staging-qa.mjs /app/scripts/spend-staging-qa.mjs\n' "$qa_base" > "$dir/Dockerfile"
  docker build -t "$qa_tag" "$dir"
  docker push "$qa_tag"
  qa_digest=$(gcloud artifacts docker images describe "$qa_tag" --project="$project" --format='value(image_summary.digest)')
  [[ $qa_digest =~ ^sha256:[a-f0-9]{64}$ ]]
  qa_image="$repo/staging-qa@$qa_digest"
else
  qa_image=$(build staging-qa staging-qa)
fi
configure_github=false
if [[ $(git log -1 --format=%s) == *'[bind-nango-dev]'* ]]; then configure_github=true; fi
qa_bindings=$(jq -er '[.spec.template.spec.containers[0].env[]|select(.name|IN("SUPABASE_URL","SUPABASE_SERVICE_ROLE_KEY","SUPER_ADMIN_EMAIL","SUPER_ADMIN_PASSWORD"))|"\(.name)=\(.valueFrom.secretKeyRef.name):\(.valueFrom.secretKeyRef.key)"]|if length==4 then join(",") else error("Staging QA bindings missing") end' <<<"$before")
bulk=false
if [[ $(git log -1 --format=%s) == *'[bulk-nango-dev]'* ]]; then
  bulk=true
  qa_bindings+=,NANGO_API_KEY=NANGO_API_KEY:latest
fi
gcloud run jobs deploy matrixkeep-staging-spend-qa "${args[@]}" --image="$qa_image" \
 --service-account="matrixkeep-web@$project.iam.gserviceaccount.com" --set-secrets="$qa_bindings" \
 --set-env-vars="APP_ENV=staging,QA_RUN=$GITHUB_RUN_ID,NANGO_ENVIRONMENT=dev,BULK_NANGO=$bulk,CONFIGURE_GITHUB_DEV=$configure_github" --command=node --args=scripts/spend-staging-qa.mjs \
 --cpu=2 --memory=2Gi --max-retries=0 --task-timeout=12m --tasks=1 --execute-now --wait
