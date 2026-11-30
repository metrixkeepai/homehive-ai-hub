#!/usr/bin/env bash
# Recover a first-deployment receipt using read operations and the exact digest Cloud Run reports.
set -euo pipefail
project=matrixkeep-staging
region=europe-west2
service=matrixkeep-staging-mobile-api
repo="$region-docker.pkg.dev/$project/matrixkeep-mobile/mobile-api"
out=${MOBILE_EVIDENCE_DIR:?}
mkdir -p "$out"
svc=$(gcloud run services describe "$service" --region="$region" --project="$project" --format=json)
image=$(jq -er '.spec.template.spec.containers[0].image' <<<"$svc")
digest=${image#"$repo@"}
[[ $digest =~ ^sha256:[a-f0-9]{64}$ ]]
sha=$(jq -er '.spec.template.spec.containers[0].env[] | select(.name=="MOBILE_SOURCE_SHA") | .value' <<<"$svc")
[[ $sha =~ ^[a-f0-9]{40}$ ]]
git merge-base --is-ancestor 06fec6cfd2dc4bb8ec408b6ad086d4d31957d049 "$sha"
git merge-base --is-ancestor "$sha" HEAD
tags=$(gcloud artifacts tags list --package=mobile-api --repository=matrixkeep-mobile --location="$region" --project="$project" --format=json)
id=$(jq -er --arg ver "/versions/$digest" --arg prefix "$sha-" '
  [.[] | select(.version|endswith($ver)) | .name | split("/") | last | select(startswith($prefix)) | ltrimstr($prefix)] |
  select(length>0) | sort | first' <<<"$tags")
GITHUB_SHA="$sha" bash mobile/scripts/build-staging-api.sh "$out/cloud-build.json" "$id"
bash mobile/scripts/verify-staging-api.sh "$out/cloud-build.json" "$out/mobile-staging-release.json"
