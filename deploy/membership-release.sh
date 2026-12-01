#!/usr/bin/env bash
# Publish the membership web and mail pair without replacing unrelated runtime configuration.
set -Eeuo pipefail
trap 'echo "::error::Membership release verification failed at line $LINENO" >&2' ERR
[[ ${GITHUB_REF:?} == refs/heads/main && ${REGION:?} == europe-west2 ]]
case "${APP_ENV:?}/${GCP_PROJECT_ID:?}/${EXPECTED_SUPABASE_REF:?}" in
  staging/matrixkeep-staging/cdfpupivjjamhvmfcvry) origin=https://matrixkeep-staging-web-893477687403.europe-west2.run.app ;;
  production/matrixkeep-production/caqtifaytqukimdkyahv) origin=https://matrixkeep.com ;;
  *) exit 1 ;;
esac
args=(--region="$REGION" --project="$GCP_PROJECT_ID" --quiet)
registry="$REGION-docker.pkg.dev/$GCP_PROJECT_ID/matrixkeep"
validate_image() { [[ ${2%@*} == "$registry/$1" && ${2##*@} =~ ^sha256:[0-9a-f]{64}$ ]]; }
validate_image web "${IMAGE:?}"
validate_image migrator "${MIGRATOR_IMAGE:?}"
validate_image mail-worker "${MEMBERSHIP_MAIL_IMAGE:?}"
service="$GCP_PROJECT_ID-web"
job="$GCP_PROJECT_ID-mail-worker"
tag="membership-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
if [[ $APP_ENV == production ]]; then tag="m-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"; fi
(( ${#tag} + ${#service} <= 46 ))
binding=MEMBERSHIP_OUTBOX_KEY=MEMBERSHIP_OUTBOX_KEY:1
gcloud secrets versions describe 1 --secret=MEMBERSHIP_OUTBOX_KEY --project="$GCP_PROJECT_ID" --format='value(state)' | grep -qx ENABLED
state=$(gcloud run services describe "$service" "${args[@]}" --format=json)
previous=$(jq -er '[.status.traffic[]|select(.percent==100)][0].revisionName' <<<"$state")
serving=$(gcloud run revisions describe "$previous" "${args[@]}" --format=json)
jq -e --arg env "$APP_ENV" --arg ref "$EXPECTED_SUPABASE_REF" '.spec.containers[0].env | map({key:.name,value:.value}) | from_entries | .APP_ENV==$env and .EXPECTED_SUPABASE_REF==$ref' <<<"$serving" >/dev/null
# Updating a service inherits the latest template. Refuse to inherit another release's configuration.
latest=$(jq -er .status.latestReadyRevisionName <<<"$state")
if [[ $latest != "$previous" ]]; then
  jq -e --arg rev "$latest" 'any(.status.traffic[];.revisionName==$rev and ((.tag//"")|test("^(membership|m)-[0-9]+-[0-9]+$")) and (.percent//0)==0)' <<<"$state" >/dev/null
  pending=$(gcloud run revisions describe "$latest" "${args[@]}" --format=json)
  # The previous membership preview may differ only in image and the explicit outbox binding.
  normalized='.spec | del(.containers[0].image) | .containers[0].env |= (map(select(.name!="MEMBERSHIP_OUTBOX_KEY")) | sort_by(.name))'
  [[ $(jq -cS "$normalized" <<<"$serving") == "$(jq -cS "$normalized" <<<"$pending")" ]]
fi
mail=$(gcloud run jobs describe "$job" "${args[@]}" --format=json)
jq -e --arg id "matrixkeep-mail@$GCP_PROJECT_ID.iam.gserviceaccount.com" '.spec.template.spec.template.spec.serviceAccountName==$id' <<<"$mail" >/dev/null
gcloud run services update "$service" "${args[@]}" --image="$IMAGE" --no-traffic --tag="$tag" --update-secrets="$binding" --update-labels="source-commit=$GITHUB_SHA"
state=$(gcloud run services describe "$service" "${args[@]}" --format=json)
revision=$(jq -er --arg tag "$tag" '.status.traffic[]|select(.tag==$tag)|.revisionName' <<<"$state")
candidate=$(jq -er --arg tag "$tag" '.status.traffic[]|select(.tag==$tag)|.url' <<<"$state")
actual=$(gcloud run revisions describe "$revision" "${args[@]}" --format='value(status.imageDigest)')
if [[ $actual != "$IMAGE" ]]; then
  platform_digest=$(docker buildx imagetools inspect "$IMAGE" --raw | jq -er '[.manifests[] | select(.platform.os=="linux" and .platform.architecture=="amd64")] | select(length==1) | .[0].digest')
  [[ $actual == "$registry/web@$platform_digest" ]]
fi
probe(){ for route in /health/live /health/ready; do curl -fsS --retry 3 --max-time 20 "$1$route" | jq -e '.status=="ok"' >/dev/null; done; }
probe "$candidate"
if [[ $APP_ENV == staging ]]; then
  # Canonical staging uses its compatibility migration lineage and continues serving Spend.
  jq -e --arg rev "$previous" 'any(.status.traffic[];.revisionName==$rev and .percent==100)' <<<"$state" >/dev/null
  job="$GCP_PROJECT_ID-membership-candidate-mail"
  # Use the certified worker secret versions and its QA recipient restriction in an isolated job.
  bindings=$(jq -er '[.spec.template.spec.template.spec.containers[0].env[] | select(.valueFrom.secretKeyRef and .name!="MEMBERSHIP_OUTBOX_KEY") | .name+"="+.valueFrom.secretKeyRef.name+":"+(.valueFrom.secretKeyRef.key|tostring)] | join(",") | select(length>0)' <<<"$mail")
  recipient=$(jq -er '.spec.template.spec.template.spec.containers[0].env[]|select(.name=="MATRIXKEEP_MAIL_QA_RECIPIENT")|.value' <<<"$mail")
  [[ $recipient =~ ^[[:alnum:]._%+-]+@[[:alnum:].-]+\.[[:alpha:]]+$ ]]
  gcloud run jobs deploy "$job" "${args[@]}" --image="$MEMBERSHIP_MAIL_IMAGE" --service-account="matrixkeep-mail@$GCP_PROJECT_ID.iam.gserviceaccount.com" --set-secrets="$bindings,$binding" --set-env-vars="APP_ENV=staging,MATRIXKEEP_MAIL_QA_RECIPIENT=$recipient" --tasks=1 --max-retries=0 --execute-now --wait
else
  jq -e '[.spec.template.spec.template.spec.containers[0].env[].name] | index("MATRIXKEEP_MAIL_QA_RECIPIENT")==null' <<<"$mail" >/dev/null
  gcloud run jobs update "$GCP_PROJECT_ID-migrate" "${args[@]}" --image="$MIGRATOR_IMAGE" --update-env-vars="APP_ENV=production,EXPECTED_SUPABASE_REF=$EXPECTED_SUPABASE_REF,ONLY_VOUCHER_RESUME=false" --execute-now --wait
  gcloud run jobs update "$job" "${args[@]}" --image="$MEMBERSHIP_MAIL_IMAGE" --update-secrets="$binding" --execute-now --wait
  gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$revision=100"
  if ! probe "$origin"; then
    gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$previous=100"
    exit 1
  fi
fi
jq -n --arg sha "$GITHUB_SHA" --arg image "$IMAGE" --arg migrator "$MIGRATOR_IMAGE" --arg mail "$MEMBERSHIP_MAIL_IMAGE" --arg revision "$revision" --arg service "$service" --arg region "$REGION" --arg project "$GCP_PROJECT_ID" --arg origin "$origin" --arg url "$candidate" '{sha:$sha,image:$image,migrator:$migrator,mail_worker:$mail,revision:$revision,service:$service,region:$region,project:$project,origin:$origin,candidate_url:$url}' > release.json
