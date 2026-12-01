#!/usr/bin/env bash
# Run as a Secret Manager administrator in the staging project.
set -euo pipefail
set +x
project=matrixkeep-staging
name=MEMBERSHIP_OUTBOX_KEY
[[ $(gcloud projects describe "$project" --format='value(projectNumber)') == 893477687403 ]]
if ! gcloud secrets describe "$name" --project="$project" >/dev/null 2>&1; then
  gcloud secrets create "$name" --project="$project" --replication-policy=automatic
fi
versions=$(gcloud secrets versions list "$name" --project="$project" --limit=1 --format='value(name)')
if [[ -z "$versions" ]]; then
  openssl rand -base64 32 | tr -d '\n' | gcloud secrets versions add "$name" --project="$project" --data-file=-
fi
# Bind v1 explicitly so a new secret version cannot orphan pending envelopes.
[[ $(gcloud secrets versions describe 1 --secret="$name" --project="$project" --format='value(state)') == ENABLED ]]
for runtime in matrixkeep-web matrixkeep-mail; do
  gcloud secrets add-iam-policy-binding "$name" --project="$project" \
    --role=roles/secretmanager.secretAccessor \
    --member="serviceAccount:$runtime@$project.iam.gserviceaccount.com" --quiet >/dev/null
done
