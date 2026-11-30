#!/usr/bin/env bash
# Write a receipt only after both Cloud Build and Artifact Registry agree on the image digest.
set -euo pipefail
sha=${GITHUB_SHA:?}
[[ ${GITHUB_REF:?} == refs/heads/feature/matrixkeep-mobile && $sha =~ ^[0-9a-f]{40}$ ]]
out=${1:?build receipt}
project=matrixkeep-staging
region=europe-west2
repo="$region-docker.pkg.dev/$project/matrixkeep-mobile/mobile-api"
builder="projects/$project/serviceAccounts/matrixkeep-mobile-build@$project.iam.gserviceaccount.com"
scope=(--project="$project" --region="$region")
if (( $# == 2 )); then
  id=$2
else
  id=$(gcloud builds submit --no-source "${scope[@]}" --config=mobile/cloudbuild-staging-api.yaml \
    --service-account="$builder" --substitutions="_SOURCE_SHA=$sha" --async --quiet --format='value(id)')
fi
[[ $id =~ ^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$ ]]
echo "Cloud Build: https://console.cloud.google.com/cloud-build/builds;region=$region/$id?project=$project" >&2
end=$((SECONDS + 1800))
while (( SECONDS < end )); do
  result=$(gcloud builds describe "$id" "${scope[@]}" --format=json)
  case $(jq -r .status <<<"$result") in
    SUCCESS) break ;;
    QUEUED|PENDING|WORKING) sleep 10 ;;
    *) jq '{id,status,statusDetail,failureInfo}' <<<"$result" >&2; exit 1 ;;
  esac
done
tag="$repo:$sha-$id"
digest=$(jq -er --arg id "$id" --arg name "$tag" --arg sha "$sha" --arg sa "${builder#*/serviceAccounts/}" '
  select(.id==$id and .status=="SUCCESS" and .substitutions._SOURCE_SHA==$sha and (.serviceAccount|endswith("/serviceAccounts/"+$sa))) |
  [.results.images[] | select(.name==$name)] | select(length==1) | .[0].digest' <<<"$result")
[[ $digest =~ ^sha256:[a-f0-9]{64}$ ]]
verified=$(gcloud artifacts docker images describe "$tag" --project="$project" --format='value(image_summary.digest)')
[[ $verified == "$digest" ]]
jq -n --arg sha "$sha" --arg id "$id" --arg builder "$builder" --arg image "$repo@$digest" \
  --arg digest "$digest" '{source:$sha,buildId:$id,builder:$builder,image:$image,digest:$digest}' > "$out"
cat "$out"
