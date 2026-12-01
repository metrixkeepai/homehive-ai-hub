#!/usr/bin/env bash
set -euo pipefail
[[ $GITHUB_EVENT_NAME == push && $GITHUB_REF == refs/heads/staging/membership-compatibility ]]
head_sha=$GITHUB_SHA
[[ $(git rev-parse HEAD) == "$head_sha" ]]
project=matrixkeep-staging
service=matrixkeep-staging-web
region=europe-west2
args=(--project="$project" --region="$region" --quiet)
repo="$region-docker.pkg.dev/$project/membership-staging"
origin=https://matrixkeep-staging-web-893477687403.europe-west2.run.app
before=$(gcloud run services describe "$service" "${args[@]}" --format=json)
previous=$(jq -er '[.status.traffic[]|select(.percent==100)][0].revisionName' <<<"$before")
jq -e '.spec.template.spec.containers[0].env|map({key:.name,value:.value})|from_entries|.APP_ENV=="staging" and .EXPECTED_SUPABASE_REF=="cdfpupivjjamhvmfcvry" and .STRIPE_ENVIRONMENT=="sandbox"' <<<"$before" >/dev/null
gcloud auth configure-docker "$region-docker.pkg.dev" --quiet
build(){
  local target=$1 name=$2 tag="$repo/$2:membership-$head_sha"
  docker build --target "$target" --label "org.opencontainers.image.revision=$head_sha" -t "$tag" . >&2
  docker push "$tag" >&2
  local digest
  digest=$(gcloud artifacts docker images describe "$tag" --project="$project" --format='value(image_summary.digest)')
  [[ $digest =~ ^sha256:[a-f0-9]{64}$ ]]
  echo "$repo/$name@$digest"
}
image=$(build runtime web)
migrator=$(build migrator migrator)
gcloud run jobs deploy matrixkeep-staging-membership-migrate "${args[@]}" --image="$migrator" \
 --service-account="matrixkeep-migrator@$project.iam.gserviceaccount.com" --set-secrets=DATABASE_MIGRATION_URL=DATABASE_MIGRATION_URL:latest \
 --set-env-vars=APP_ENV=staging,EXPECTED_SUPABASE_REF=cdfpupivjjamhvmfcvry,ONLY_MEMBERSHIP_COMPAT=true --tasks=1 --max-retries=0 --execute-now --wait
gcloud run services update "$service" "${args[@]}" --image="$image" --update-secrets=MEMBERSHIP_OUTBOX_KEY=MEMBERSHIP_OUTBOX_KEY:1 --no-traffic --tag=membership-preview --update-labels="source-commit=$head_sha"
state=$(gcloud run services describe "$service" "${args[@]}" --format=json)
revision=$(jq -er '.status.traffic[]|select(.tag=="membership-preview")|.revisionName' <<<"$state")
url=$(jq -er '.status.traffic[]|select(.tag=="membership-preview")|.url' <<<"$state")
probe(){ for route in /health/live /health/ready /subscriptions; do curl --silent --show-error --fail --max-time 30 --retry 4 "$1$route" >/dev/null; done; }
probe "$url"
mail_tag="$repo/mail-worker:membership-$head_sha"
docker build -f server/email/Dockerfile -t "$mail_tag" .
docker push "$mail_tag"
mail_digest=$(gcloud artifacts docker images describe "$mail_tag" --project="$project" --format='value(image_summary.digest)')
[[ $mail_digest =~ ^sha256:[a-f0-9]{64}$ ]]
mail_job=matrixkeep-staging-mail-worker
gcloud run jobs describe "$mail_job" "${args[@]}" --format=json | jq -e '.spec.template.spec.template.spec.containers[0].env | any(.name=="APP_ENV" and .value=="staging") and any(.name=="MATRIXKEEP_MAIL_QA_RECIPIENT" and (.value|length)>0)' >/dev/null
[[ ${GITHUB_RUN_ID:?} =~ ^[0-9]+$ ]]
gcloud run jobs update "$mail_job" "${args[@]}" --image="$repo/mail-worker@$mail_digest" --update-secrets=MEMBERSHIP_OUTBOX_KEY=MEMBERSHIP_OUTBOX_KEY:1 \
  --update-env-vars="MATRIXKEEP_MEMBERSHIP_QA_RECIPIENTS=infomindaam@gmail.com;metrixkeepai+membership-qa-nov30@gmail.com;metrixkeepai+membership-individual-${GITHUB_RUN_ID}@gmail.com;metrixkeepai+membership-business-${GITHUB_RUN_ID}@gmail.com"
gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$revision=100"
if ! probe "$origin"; then gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$previous=100"; exit 1; fi
jq -n --arg revision "$revision" --arg sha "$head_sha" --arg image "$image" --arg origin "$origin" '{revision:$revision,sha:$sha,image:$image,origin:$origin}' > membership-release.json
