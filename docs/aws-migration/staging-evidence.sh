#!/usr/bin/env bash
# Run in authenticated Google Cloud Shell. Emits only allowlisted metadata.
set -euo pipefail
args=(--project=matrixkeep-staging --region=europe-west2 --quiet --format=json)
service=matrixkeep-staging-web
snapshot() {
  gcloud run services describe "$service" "${args[@]}" |
    jq -ceS '{generation:.metadata.generation,observed:.status.observedGeneration,latest:.status.latestReadyRevisionName,created:.status.latestCreatedRevisionName,traffic:[.status.traffic[]|{revisionName,percent,tag}],ready:[.status.conditions[]|select(.type=="Ready")|.status]}'
}
before=$(snapshot)
echo "$before"
while read -r rev; do
  [[ "$rev" =~ ^matrixkeep-staging-web-[a-z0-9-]+$ ]] || exit 2
  gcloud run revisions describe "$rev" "${args[@]}" | jq -ce '{
    revision:.metadata.name,created:.metadata.creationTimestamp,
    commit:([.metadata.labels["commit-sha"],.metadata.labels["git-sha"],.metadata.labels["source-sha"]]|map(strings|select(test("^[a-f0-9]{40}$")))|first),
    digest:.status.imageDigest,
    containers:[.spec.containers[]|{image,resources,envNames:[.env[]?.name]|sort,secretBacked:[.env[]?|select(.valueFrom!=null)|.name]|sort}]
  }'
done < <(jq -r '.traffic[]|select(.percent>0)|.revisionName' <<<"$before")
gcloud run jobs list "${args[@]}" | jq -c '[.[]|select(.metadata.name|startswith("matrixkeep"))|{job:.metadata.name,images:[..|objects|.image? //empty]}]'
gcloud scheduler jobs list --project=matrixkeep-staging --location=europe-west2 --format=json --quiet | jq -c '[.[]|select(.name|contains("/jobs/matrixkeep"))|{name,schedule,timeZone,state}]'
[[ "$before" == "$(snapshot)" ]] || { echo 'Service changed during inspection. Repeat inspection.' >&2; exit 3; }
jq -e '.generation==.observed and .latest==.created and .ready==["True"] and ([.traffic[].percent]|add)==100' <<<"$before" >/dev/null
