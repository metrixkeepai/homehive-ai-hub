#!/usr/bin/env bash
set -euo pipefail
[[ $APP_ENV == staging || $APP_ENV == production ]]
[[ $GCP_PROJECT_ID == "matrixkeep-$APP_ENV" && $REGION == europe-west2 ]]
job=$GCP_PROJECT_ID-connector-worker
registry="$REGION-docker.pkg.dev/$GCP_PROJECT_ID/matrixkeep/connector-worker"
[[ ${WORKER_IMAGE%@*} == "$registry" && ${WORKER_IMAGE#*@} =~ ^sha256:[0-9a-f]{64}$ ]]
args=(--project="$GCP_PROJECT_ID" --region="$REGION" --quiet)
meta=$(gcloud run revisions describe "$1" "${args[@]}" --format=json)
identity=$(jq -er '.spec.serviceAccountName' <<<"$meta")
[[ $identity == "matrixkeep-web@$GCP_PROJECT_ID.iam.gserviceaccount.com" ]]
bindings=$(jq -er '[.spec.containers[0].env[] | select(.name|IN("SUPABASE_URL","SUPABASE_SERVICE_ROLE_KEY","OPENAI_API_KEY","APP_USER_CONNECTION_KEY_SECRET","GOOGLE_CONNECTOR_CLIENT_ID","GOOGLE_CONNECTOR_CLIENT_SECRET","MICROSOFT_CONNECTOR_CLIENT_ID","MICROSOFT_CONNECTOR_CLIENT_SECRET"))|select(.valueFrom.secretKeyRef.name==.name and (.valueFrom.secretKeyRef.key|test("^[1-9][0-9]*$")))|"\(.name)=\(.name):\(.valueFrom.secretKeyRef.key)"]|select(length==8)|join(",")' <<<"$meta")
gcloud run jobs deploy "$job" "${args[@]}" --service-account="$identity" --image="$WORKER_IMAGE" --tasks=1 --max-retries=0 --task-timeout=20m --cpu=1 --memory=1Gi --set-env-vars="APP_ENV=$APP_ENV" --set-secrets="$bindings"
gcloud run jobs add-iam-policy-binding "$job" "${args[@]}" --member="serviceAccount:$identity" --role=roles/run.invoker
if [[ $APP_ENV == production ]]; then
  scheduler=(--project="$GCP_PROJECT_ID" --location="$REGION" --quiet)
  uri="https://run.googleapis.com/v2/projects/$GCP_PROJECT_ID/locations/$REGION/jobs/$job:run"
  if result=$(gcloud scheduler jobs describe "$job" "${scheduler[@]}" 2>&1); then action=update
  elif [[ $result == *NOT_FOUND* ]]; then action=create
  else echo "$result" >&2; exit 1; fi
  gcloud scheduler jobs "$action" http "$job" "${scheduler[@]}" --schedule='0 9 1,15 * *' --time-zone=Europe/London --uri="$uri" --http-method=POST --oauth-service-account-email="$identity" --message-body='{}'
  gcloud scheduler jobs describe "$job" "${scheduler[@]}" --format=json | jq -e --arg u "$uri" '.httpTarget.uri==$u and .schedule=="0 9 1,15 * *" and .state=="ENABLED"' >/dev/null
else
  # Staging already has a twice-monthly schedule. Exercise the deployed job.
  gcloud run jobs execute "$job" "${args[@]}" --wait
fi
