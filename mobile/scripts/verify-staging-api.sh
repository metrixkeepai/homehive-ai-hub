#!/usr/bin/env bash
set -euo pipefail
receipt=${1:?Cloud Build receipt}
out=${2:?deployment evidence file}
project=matrixkeep-staging
region=europe-west2
number=893477687403
service=matrixkeep-staging-mobile-api
origin="https://$service-$number.$region.run.app"
runtime="matrixkeep-mobile-runtime@$project.iam.gserviceaccount.com"
sha=$(jq -er '.source | select(test("^[a-f0-9]{40}$"))' "$receipt")
image=$(jq -er '.image' "$receipt")
digest=$(jq -er '.digest' "$receipt")
[[ $image == "$region-docker.pkg.dev/$project/matrixkeep-mobile/mobile-api@$digest" && $digest =~ ^sha256:[a-f0-9]{64}$ ]]
scope=(--project="$project" --region="$region")
svc=$(gcloud run services describe "$service" "${scope[@]}" --format=json)
revision=$(jq -er --arg name "$service" --arg number "$number" --arg image "$image" --arg runtime "$runtime" '
  select(.metadata.name==$name and .metadata.namespace==$number and .spec.template.spec.serviceAccountName==$runtime
    and .spec.template.spec.containers[0].image==$image and .status.latestCreatedRevisionName==.status.latestReadyRevisionName) |
  .status.latestReadyRevisionName as $rev | select([.status.traffic[] | select(.percent>0)] | length==1 and .[0].percent==100 and .[0].revisionName==$rev) |
  $rev' <<<"$svc")
rev=$(gcloud run revisions describe "$revision" "${scope[@]}" --format=json)
jq -e --arg image "$image" --arg digest "$digest" --arg runtime "$runtime" --arg sha "$sha" --arg origin "$origin" '
  (.status.imageDigest==$digest or .status.imageDigest==$image) and .spec.serviceAccountName==$runtime and
  (.spec.containers[0].env | map(select(.value!=null)) | map({key:.name,value:.value}) | from_entries |
   .APP_ENV=="staging" and .APP_ORIGIN==$origin and .EXPECTED_SUPABASE_REF=="cdfpupivjjamhvmfcvry" and .MOBILE_SOURCE_SHA==$sha)
' <<<"$rev" >/dev/null
get_health() {
  curl --fail --silent --show-error --max-time 25 --retry 4 --retry-all-errors "$origin/health/$1" |
    jq -ce --arg sha "$sha" 'select(.status=="ok" and .source==$sha) | {status,source}'
}
live=$(get_health live)
ready=$(get_health ready)
api=$(curl --silent --show-error --max-time 25 --output /dev/null --write-out '%{http_code}' -X POST "$origin/api/mobile/v1/askSera")
web=$(curl --silent --show-error --max-time 25 --output /dev/null --write-out '%{http_code}' "$origin/app")
[[ $api == 401 && $web == 404 ]]
jq --arg project "$project" --arg region "$region" --arg service "$service" --arg origin "$origin" --arg runtime "$runtime" \
  --arg url "$(jq -er .status.url <<<"$svc")" --arg revision "$revision" --argjson live "$live" --argjson ready "$ready" \
  --argjson api "$api" --argjson web "$web" '. + {project:$project,region:$region,service:$service,origin:$origin,cloudRunUrl:$url,
  revision:$revision,trafficPercent:100,runtime:$runtime,health:{live:$live,ready:$ready},unauthenticatedApi:$api,webRoute:$web}' "$receipt" > "$out"
cat "$out"
