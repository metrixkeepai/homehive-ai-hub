#!/usr/bin/env bash
# Run under a staging IAM administrator. This deployer cannot change IAM or read secret values.
set -euo pipefail
project=matrixkeep-staging
region=europe-west2
pool=matrixkeep-spend
provider=github-feature
account=matrixkeep-spend-deploy
repo=metrixkeepai/homehive-ai-hub
branch=refs/heads/feature/spend-commitments-subscriptions
number=$(gcloud projects describe "$project" --format='value(projectNumber)')
[[ $number == 893477687403 ]]
sa="$account@$project.iam.gserviceaccount.com"
member="serviceAccount:$sa"
scope=(--project="$project" --location=global)
run=(--project="$project" --region="$region")
if ! gcloud iam workload-identity-pools describe "$pool" "${scope[@]}" >/dev/null 2>&1; then
 gcloud iam workload-identity-pools create "$pool" "${scope[@]}" --display-name="MatrixKeep Spend staging"
fi
identity=(--workload-identity-pool="$pool" "${scope[@]}")
condition="assertion.repository_owner_id=='340979120' && assertion.repository_id=='1414320559' && assertion.repository=='$repo' && assertion.ref=='$branch' && assertion.environment=='staging' && assertion.event_name=='push' && assertion.workflow_ref=='$repo/.github/workflows/verify.yml@$branch' && assertion.job_workflow_ref=='$repo/.github/workflows/spend-staging.yml@$branch'"
if ! gcloud iam workload-identity-pools providers describe "$provider" "${identity[@]}" >/dev/null 2>&1; then
 gcloud iam workload-identity-pools providers create-oidc "$provider" "${identity[@]}" \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id' --attribute-condition="$condition"
fi
actual=$(gcloud iam workload-identity-pools providers describe "$provider" "${identity[@]}" --format='value(attributeCondition)')
[[ $actual == "$condition" ]]
if ! gcloud iam service-accounts describe "$sa" --project="$project" >/dev/null 2>&1; then
 gcloud iam service-accounts create "$account" --project="$project" --display-name="Spend feature staging deployer"
fi
gcloud iam service-accounts add-iam-policy-binding "$sa" --project="$project" --role=roles/iam.workloadIdentityUser \
 --member="principalSet://iam.googleapis.com/projects/$number/locations/global/workloadIdentityPools/$pool/attribute.repository_id/1414320559" --quiet >/dev/null
if ! gcloud artifacts repositories describe spend-stream --project="$project" --location="$region" >/dev/null 2>&1; then
 gcloud artifacts repositories create spend-stream --project="$project" --location="$region" --repository-format=docker
fi
gcloud artifacts repositories add-iam-policy-binding spend-stream --project="$project" --location="$region" --member="$member" --role=roles/artifactregistry.writer --quiet >/dev/null
for runtime in matrixkeep-web matrixkeep-migrator; do
 gcloud iam service-accounts add-iam-policy-binding "$runtime@$project.iam.gserviceaccount.com" --project="$project" --role=roles/iam.serviceAccountUser --member="$member" --quiet >/dev/null
done
# Precreate the two dedicated jobs without executing them, so CI needs only resource-scoped rights.
for pair in 'spend-migrate:migrate:matrixkeep-migrator' 'spend-qa:certification:matrixkeep-web'; do
 IFS=: read -r suffix source runtime <<<"$pair"
 job="matrixkeep-staging-$suffix"
 if ! gcloud run jobs describe "$job" "${run[@]}" >/dev/null 2>&1; then
  image=$(gcloud run jobs describe "matrixkeep-staging-$source" "${run[@]}" --format='value(spec.template.spec.template.spec.containers[0].image)')
  [[ $image == europe-west2-docker.pkg.dev/matrixkeep-staging/* ]]
  gcloud run jobs create "$job" "${run[@]}" --image="$image" --service-account="$runtime@$project.iam.gserviceaccount.com" --max-retries=0 --tasks=1
 fi
done
role=spendStagingDeploy
permissions='run.services.get,run.services.update,run.revisions.get,run.revisions.list,run.jobs.get,run.jobs.update,run.jobs.run,run.executions.get,run.executions.list,run.tasks.get,run.tasks.list'
if ! gcloud iam roles describe "$role" --project="$project" >/dev/null 2>&1; then
 gcloud iam roles create "$role" --project="$project" --title="Deploy Spend staging resources" --permissions="$permissions" --stage=GA
fi
for job in matrixkeep-staging-spend-migrate matrixkeep-staging-spend-qa; do
 gcloud run jobs add-iam-policy-binding "$job" "${run[@]}" --role="projects/$project/roles/$role" --member="$member" --quiet >/dev/null
done
gcloud run services add-iam-policy-binding matrixkeep-staging-web "${run[@]}" --role="projects/$project/roles/$role" --member="$member" --quiet >/dev/null
# Allow polling long-running operation state without adding project-wide deployment rights.
if ! gcloud iam roles describe spendStagingOperationReader --project="$project" >/dev/null 2>&1; then
 gcloud iam roles create spendStagingOperationReader --project="$project" --title="Read staging operation completion" --permissions=run.operations.get --stage=GA
fi
gcloud projects add-iam-policy-binding "$project" --role="projects/$project/roles/spendStagingOperationReader" --member="$member" --condition=None --quiet >/dev/null
for name in NANGO_API_KEY NANGO_WEBHOOK_SIGNING_KEY; do
 if gcloud secrets describe "$name" --project="$project" >/dev/null 2>&1; then
  gcloud secrets add-iam-policy-binding "$name" --project="$project" --role=roles/secretmanager.viewer --member="$member" --quiet >/dev/null
  gcloud secrets add-iam-policy-binding "$name" --project="$project" --role=roles/secretmanager.secretAccessor --member="serviceAccount:matrixkeep-web@$project.iam.gserviceaccount.com" --quiet >/dev/null
 fi
done
echo "Spend staging resource bindings installed."
