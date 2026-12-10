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
if [[ "$action" == *"[openai-readiness]"* ]]; then
 [[ "$previous" == "matrixkeep-staging-web-00246-wax" ]]
 [[ $(gcloud run revisions describe "$previous" "${args[@]}" --format=json | jq -er '.metadata.labels["source-commit"]') == "18965d4a01007c5e731926b5f20b5f0aac4c17d2" ]]
fi
if [[ "$action" == *"[catalogue]"* || "$action" == *"[finops-source-check]"* ]]; then
 tag="$repo/catalogue:$head_sha"
 printf 'FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54\nCOPY staging-wave.json /wave.json\nCOPY readiness.mjs /job.mjs\nUSER node\nCMD ["node","/job.mjs"]\n' | docker build -t "$tag" -f - scripts/nango
 docker push "$tag"
 image=$(docker inspect --format '{{index .RepoDigests 0}}' "$tag")
 pass=1
 [[ "$action" != *"[openai-readiness]"* ]] || pass=openai-readiness
 [[ "$action" != *"[finops-source-check]"* ]] || pass=finops-source-check
 for pass in "$pass"; do
 gcloud run jobs deploy matrixkeep-staging-spend-qa "${args[@]}" --image="$image" --command=node --args=/job.mjs --max-retries=0 --tasks=1 --task-timeout=600s --service-account="matrixkeep-web@$project.iam.gserviceaccount.com" --set-secrets="$bindings,NANGO_API_KEY=NANGO_API_KEY:latest" --set-env-vars="APP_ENV=staging,NANGO_ENVIRONMENT=dev,QA_RUN=$GITHUB_RUN_ID,PASS=$pass" --execute-now --wait
 done
 [[ "$action" == *"[preview]"* || "$action" == *"[qa]"* ]] || exit 0
fi
if [[ "$action" == *"[preview]"* ]]; then
 [[ "$previous" == "matrixkeep-staging-web-00253-huq" ]]
 [[ $(git rev-parse HEAD:bun.lock) == e33813c53108f52324c1b9b5db45163a632055c6 ]]
 git fetch --no-tags --depth=1 origin c443c880929ad072280176eb7f2099ecd7728dd9
 git diff --name-only c443c880929ad072280176eb7f2099ecd7728dd9 HEAD > /tmp/finops-files
 cat /tmp/finops-files
 if grep -Ev '^(scripts/nango/staging-wave[.]json|bun[.]lock|package[.]json|deploy/finops-aws-role[.]yaml|[.]dockerignore|[.]github/workflows/(verify|spend-staging)[.]yml|deploy/(finops[a-z.-]*[.]sql|spend-staging[.]sh)|scripts/(nango/(finops-catalogue|readiness)|finops-qa)[.]mjs|src/components/hv/(Feature|PassportModal|Finops|SpendViews|SpendHub)[.]tsx|src/components/hv/navigation([.]test)?[.]ts|src/lib/(features[.]functions|finops[a-z.-]*|spend-integrations[.]functions|spend-nango[.]server|spend[.]server)[.]ts|src/routes/api/internal/spend-events[.]ts)$' /tmp/finops-files;then exit 1;fi
 bash scripts/nango/cache-logos.sh
 tag="$repo/web:finops-$head_sha"
 docker build --target runtime --label "org.opencontainers.image.revision=$head_sha" -t "$tag" .
 docker push "$tag"
 digest=$(gcloud artifacts docker images describe "$tag" --project="$project" --format='value(image_summary.digest)')
 [[ $digest =~ ^sha256:[a-f0-9]{64}$ ]]
 current=$(gcloud run services describe "$service" "${args[@]}" --format=json)
 [[ $(jq -r .metadata.generation <<<"$current") == $(jq -r .metadata.generation <<<"$before") ]]
 [[ $(jq -r .status.latestCreatedRevisionName <<<"$current") == $(jq -r .status.latestReadyRevisionName <<<"$current") ]]
 # Never promote. Pinned traffic remains on the previously serving revision.
 gcloud run services update "$service" "${args[@]}" --image="$repo/web@$digest" --no-traffic --tag=finops-review --update-labels="source-commit=$head_sha" --update-env-vars=NANGO_ENVIRONMENT=dev --update-secrets=NANGO_API_KEY=NANGO_API_KEY:latest,NANGO_WEBHOOK_SIGNING_KEY=NANGO_WEBHOOK_SIGNING_KEY:latest
fi
after=$(gcloud run services describe "$service" "${args[@]}" --format=json)
[[ $(jq -er '.status.traffic[]|select(.percent==100)|.revisionName' <<<"$after") == "$previous" ]]
url=$(jq -er '.status.traffic[]|select(.tag=="finops-review")|.url' <<<"$after")
rev=$(jq -er '.status.traffic[]|select(.tag=="finops-review")|.revisionName' <<<"$after")
image=$(gcloud run revisions describe "$rev" "${args[@]}" --format='value(status.imageDigest)')
echo "Review $url revision=$rev image=$image previous=$previous"
identity=$(gcloud run revisions describe "$rev" "${args[@]}" --format=json)
source=$(jq -er '.metadata.labels["source-commit"]' <<<"$identity")
root=$(gcloud artifacts docker images describe "$repo/web:finops-$source" --project="$project" --format='value(image_summary.digest)')
[[ "$root" =~ ^sha256:[a-f0-9]{64}$ ]]
if [[ "$image" != "$repo/web@$root" ]];then
 platform=$(docker buildx imagetools inspect "$repo/web@$root" --raw | jq -er '.manifests[]|select(.platform.os=="linux" and .platform.architecture=="amd64")|.digest')
 [[ "$image" == "$repo/web@$platform" ]]
fi
original=$(gcloud run revisions describe "$previous" "${args[@]}" --format=json)
jq -s 'def env: .spec.containers[0].env|map({key:.name,value:.})|from_entries; (.[0]|env) as $a | (.[1]|env) as $b | (($a+$b)|keys|map(select($a[.]!=$b[.])))' <(echo "$original") <(echo "$identity")
echo "Verified source=$source index=$root"
if [[ -n ${digest:-} ]];then [[ "$digest" == "$root" && "$source" == "$head_sha" ]];fi
for path in health/live health/ready;do
 curl -fsS --retry 3 "$url/$path" >/dev/null
 curl -fsS --retry 3 "$origin/$path" >/dev/null
done
[[ $(curl -sS -o /dev/null -w '%{http_code}' -X POST -H 'X-Finops-Tick: invalid' "$url/api/internal/spend-events") == 401 ]]
echo "Both live and ready probes passed. Unsigned financial requests rejected."
relay=false
if [[ "$previous" == "$rev" && "$action" == *"[qa]"* ]];then relay=true;url=$origin;fi
if [[ "$action" == *"[accept]"* ]];then
 [[ "$previous" == "matrixkeep-staging-web-00253-huq" && "$source" == "c549a2f0bc2030fd2af166a150dc56aaf5ccdce9" ]]
 [[ $(jq -r .metadata.generation <<<"$before") == $(jq -r .metadata.generation <<<"$after") ]]
 [[ $(jq -r .status.latestReadyRevisionName <<<"$after") == "$rev" && $(jq -r .status.latestCreatedRevisionName <<<"$after") == "$rev" ]]
 # Compare service identity, resources, probe settings, encrypted key references and all environment values without printing them.
 jq -es 'def settings: .spec | del(.containers[0].image) | .containers[0].env |= sort_by(.name); (.[0]|settings)==(.[1]|settings)' <(echo "$original") <(echo "$identity") >/dev/null
 for id in 48645894712 48645881467; do
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$id" | jq -e --arg sha "$source" '.head_sha==$sha and .conclusion=="success"' >/dev/null
 done
 git fetch --no-tags --depth=1 origin "$source"
 [[ $(git diff --name-only "$source" HEAD) == 'deploy/spend-staging.sh' ]]
 rollback(){
  serving=$(gcloud run services describe "$service" "${args[@]}" --format=json|jq -r '.status.traffic[]|select(.percent==100)|.revisionName')
  if [[ "$serving" == "$rev" ]];then gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$previous=100";fi
 }
 trap 'if [[ $? != 0 ]];then rollback;fi' EXIT
 latest=$(gcloud run services describe "$service" "${args[@]}" --format='value(metadata.generation)')
 [[ "$latest" == $(jq -r .metadata.generation <<<"$after") ]]
 gcloud run services update-traffic "$service" "${args[@]}" --to-revisions="$rev=100"
 for path in health/live health/ready; do curl -fsS --retry 4 "$origin/$path" >/dev/null;done
 url=$origin
 relay=true
fi
if [[ "$action" == *"[qa]"* ]];then
 qa_tag="$repo/staging-qa:finops-$head_sha"
 base=$(gcloud artifacts docker images list "$repo/staging-qa" --project="$project" --include-tags --sort-by='~UPDATE_TIME' --format=json | jq -r '[.[]|select((.tags|length)>0)][0].version // empty')
 if [[ "$base" =~ ^sha256:[a-f0-9]{64}$ ]];then
  dir=$(mktemp -d);cp scripts/finops-qa.mjs "$dir/"
  printf 'FROM %s\nCOPY --chown=node:node finops-qa.mjs /app/scripts/finops-qa.mjs\n' "$repo/staging-qa@$base" > "$dir/Dockerfile"
  docker build -t "$qa_tag" "$dir"
 else
  docker build --target staging-qa -t "$qa_tag" .
 fi
 docker push "$qa_tag"
 qa_digest=$(gcloud artifacts docker images describe "$qa_tag" --project="$project" --format='value(image_summary.digest)')
 [[ $qa_digest =~ ^sha256:[a-f0-9]{64}$ ]]
 admin=$(jq -er '[.spec.template.spec.containers[0].env[]|select(.name|IN("SUPER_ADMIN_EMAIL","SUPER_ADMIN_PASSWORD"))|"\(.name)=\(.valueFrom.secretKeyRef.name):\(.valueFrom.secretKeyRef.key)"]|if length==2 then join(",") else error("QA bindings") end' <<<"$before")
 gcloud run jobs deploy matrixkeep-staging-spend-qa "${args[@]}" --image="$repo/staging-qa@$qa_digest" --service-account="matrixkeep-web@$project.iam.gserviceaccount.com" --set-secrets="$bindings,$admin" --set-env-vars="APP_ENV=staging,PREVIEW=$url,RELAY=$relay,QA_RUN=$GITHUB_RUN_ID" --command=node --args=scripts/finops-qa.mjs --cpu=2 --memory=2Gi --max-retries=0 --tasks=1 --task-timeout=15m --execute-now --wait
fi
if [[ "$relay" == true ]];then
 final=$(gcloud run services describe "$service" "${args[@]}" --format=json)
 [[ $(jq -er '.status.traffic[]|select(.percent==100)|.revisionName' <<<"$final") == "$rev" ]]
 for path in health/live health/ready; do curl -fsS --retry 4 "$origin/$path" >/dev/null;done
 echo "Canonical acceptance PASS 100% $rev $source $root $image"
 trap - EXIT
fi

