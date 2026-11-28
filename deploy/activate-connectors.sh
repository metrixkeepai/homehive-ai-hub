#!/usr/bin/env bash
set -euo pipefail
project=matrixkeep-production
service=$project-web
args=(--project="$project" --region=europe-west2 --quiet)
service_state() { gcloud run services describe "$service" "${args[@]}" --format=json; }
revision_state() { gcloud run revisions describe "$1" "${args[@]}" --format=json; }
serving() { jq -er '[.status.traffic[]|select(.percent==100)]|select(length==1)|.[0].revisionName'; }
# Compare the whole runtime spec, excluding only the four bindings we are changing.
other_settings() {
  jq -cS '{digest:.status.imageDigest,source:.metadata.labels["source-commit"],spec:(.spec|.containers[0].env |= (map(select(.name|test("^(GOOGLE|MICROSOFT)_CONNECTOR_CLIENT_(ID|SECRET)$")|not))|sort_by(.name)))}'
}
state=$(service_state)
old=$(serving <<<"$state")
baseline=$(revision_state "$old" | other_settings)
jq -c '{serving:[.status.traffic[]|select(.percent==100)|.revisionName],latestReady:.status.latestReadyRevisionName,latestCreated:.status.latestCreatedRevisionName}' <<<"$state"
latest=$(jq -er '.status.latestCreatedRevisionName' <<<"$state")
latest_meta=$(revision_state "$latest")
jq -r '.status.conditions[]|select(.type=="Ready")|[.status,.reason // ""]|@tsv' <<<"$latest_meta"
# A failed, unserved revision can lack a resolved digest. Compare the exact image
# reference as part of spec; verify the resolved digest on the new ready candidate.
old_meta=$(revision_state "$old")
same_spec=$(jq -n --argjson a "$(other_settings <<<"$old_meta")" --argjson b "$(other_settings <<<"$latest_meta")" '$a.spec==$b.spec')
if [[ $same_spec != true ]]; then
  echo "Latest template differs from serving revision outside connector bindings"
  jq -n --argjson a "$(other_settings <<<"$old_meta")" --argjson b "$(other_settings <<<"$latest_meta")" '[(($a.spec|paths(scalars)),($b.spec|paths(scalars))) as $p|select(($a.spec|getpath($p))!=($b.spec|getpath($p)))|$p]|unique' 
  exit 1
fi
bindings=()
for key in GOOGLE_CONNECTOR_CLIENT_ID GOOGLE_CONNECTOR_CLIENT_SECRET MICROSOFT_CONNECTOR_CLIENT_ID MICROSOFT_CONNECTOR_CLIENT_SECRET; do
  v=$(gcloud secrets versions list "$key" --project="$project" --filter='state=ENABLED' --format='value(name)'|sed 's|.*/||'|sort -nr|sed -n '1p')
  [[ $v =~ ^[1-9][0-9]*$ ]]
  bindings+=("$key=$key:$v")
done
tag=connectors-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}
gcloud run services update "$service" "${args[@]}" --no-traffic --tag="$tag" --update-secrets="$(IFS=,; echo "${bindings[*]}")"
state=$(service_state)
[[ $(serving <<<"$state") == "$old" ]]
rev=$(jq -er --arg t "$tag" '.status.traffic[]|select(.tag==$t)|.revisionName' <<<"$state")
url=$(jq -er --arg t "$tag" '.status.traffic[]|select(.tag==$t)|.url' <<<"$state")
meta=$(revision_state "$rev")
[[ $(other_settings <<<"$meta") == "$baseline" ]]
for b in "${bindings[@]}"; do
  k=${b%%=*}
  jq -e --arg k "$k" --arg v "${b##*:}" 'any(.spec.containers[0].env[]; .name==$k and .valueFrom.secretKeyRef.name==$k and .valueFrom.secretKeyRef.key==$v)' <<<"$meta" >/dev/null
done
check() { for p in live ready; do curl -fsS --retry 4 --retry-all-errors --max-time 20 "$1/health/$p"|jq -e '.status=="ok"' >/dev/null || return 1; done; }
check "$url"
[[ $(service_state | serving) == "$old" ]]
gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$rev=100"
if ! check https://matrixkeep.com; then
  gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$old=100"
  exit 1
fi
[[ $(service_state | serving) == "$rev" ]]
echo "Verified four connector bindings and healthy production traffic on $rev"
