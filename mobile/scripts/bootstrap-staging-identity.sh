#!/usr/bin/env bash
# Run from the reviewed mobile commit in Cloud Shell as a matrixkeep-staging administrator.
set -euo pipefail
project=matrixkeep-staging
region=europe-west2
number=893477687403
pool=matrixkeep-mobile-staging
provider=github
repo=metrixkeepai/homehive-ai-hub
ref=refs/heads/feature/matrixkeep-mobile
service=matrixkeep-staging-mobile-api
runtime=matrixkeep-mobile-runtime@$project.iam.gserviceaccount.com
builder=matrixkeep-mobile-build@$project.iam.gserviceaccount.com
deploy=matrixkeep-mobile-deploy@$project.iam.gserviceaccount.com
[[ $(gcloud projects describe "$project" --format='value(projectNumber)') == "$number" ]]
[[ $(git rev-parse --show-toplevel) == "$PWD" ]]
git merge-base --is-ancestor 06fec6cfd2dc4bb8ec408b6ad086d4d31957d049 HEAD
git diff --quiet HEAD
scope=(--project="$project" --location=global)
common=(--project="$project" --region="$region")
trust="assertion.repository_owner_id=='340979120' && assertion.repository_id=='1414320559' && assertion.repository=='$repo' && assertion.ref=='$ref' && assertion.event_name=='push' && assertion.environment=='staging' && assertion.workflow_ref=='$repo/.github/workflows/mobile-staging-api.yml@$ref'"
# The build worker has no runtime secret, Cloud Run or deployer permissions.
if ! gcloud services list --enabled --project="$project" --filter='config.name=cloudbuild.googleapis.com' --format='value(config.name)' | grep -qx cloudbuild.googleapis.com; then
  gcloud services enable cloudbuild.googleapis.com --project="$project"
fi
for account in matrixkeep-mobile-runtime matrixkeep-mobile-deploy matrixkeep-mobile-build; do
 if ! gcloud iam service-accounts describe "$account@$project.iam.gserviceaccount.com" --project="$project" >/dev/null 2>&1; then
   gcloud iam service-accounts create "$account" --project="$project" --display-name="$account"
 fi
done
if ! gcloud iam workload-identity-pools describe "$pool" "${scope[@]}" >/dev/null 2>&1; then
 gcloud iam workload-identity-pools create "$pool" "${scope[@]}" --display-name="MatrixKeep mobile staging"
fi
if ! gcloud iam workload-identity-pools providers describe "$provider" "${scope[@]}" --workload-identity-pool="$pool" >/dev/null 2>&1; then
 gcloud iam workload-identity-pools providers create-oidc "$provider" "${scope[@]}" --workload-identity-pool="$pool" --issuer-uri='https://token.actions.githubusercontent.com' --attribute-condition="$trust" --attribute-mapping='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id'
fi
provider_path="projects/$number/locations/global/workloadIdentityPools/$pool/providers/$provider"
gcloud iam workload-identity-pools providers describe "$provider" "${scope[@]}" --workload-identity-pool="$pool" --format=json |
 jq -e --arg trust "$trust" '.attributeCondition==$trust and .oidc.issuerUri=="https://token.actions.githubusercontent.com" and .attributeMapping["attribute.repository_id"]=="assertion.repository_id" and (.disabled!=true)' >/dev/null
[[ $(gcloud iam workload-identity-pools providers list "${scope[@]}" --workload-identity-pool="$pool" --format='value(name.basename())') == "$provider" ]]
gcloud iam service-accounts add-iam-policy-binding "$deploy" --project="$project" --role=roles/iam.workloadIdentityUser --member="principalSet://iam.googleapis.com/projects/$number/locations/global/workloadIdentityPools/$pool/attribute.repository_id/1414320559" --quiet >/dev/null
gcloud iam service-accounts add-iam-policy-binding "$runtime" --project="$project" --role=roles/iam.serviceAccountUser --member="serviceAccount:$deploy" --quiet >/dev/null
if ! gcloud artifacts repositories describe matrixkeep-mobile --location="$region" --project="$project" >/dev/null 2>&1; then
 gcloud artifacts repositories create matrixkeep-mobile --repository-format=docker --location="$region" --project="$project"
fi
ar=(matrixkeep-mobile --location="$region" --project="$project")
gcloud artifacts repositories add-iam-policy-binding "${ar[@]}" --role=roles/artifactregistry.writer --member="serviceAccount:$builder" --quiet >/dev/null
gcloud artifacts repositories add-iam-policy-binding "${ar[@]}" --role=roles/artifactregistry.reader --member="serviceAccount:$deploy" --quiet >/dev/null
if gcloud artifacts repositories get-iam-policy "${ar[@]}" --format=json | jq -e --arg m "serviceAccount:$deploy" 'any(.bindings[]; .role=="roles/artifactregistry.writer" and (has("condition")|not) and (.members|index($m)!=null))' >/dev/null; then
  gcloud artifacts repositories remove-iam-policy-binding "${ar[@]}" --role=roles/artifactregistry.writer --member="serviceAccount:$deploy" --quiet >/dev/null
fi
gcloud iam service-accounts add-iam-policy-binding "$builder" --project="$project" --role=roles/iam.serviceAccountUser --member="serviceAccount:$deploy" --quiet >/dev/null
gcloud projects add-iam-policy-binding "$project" --role=roles/logging.logWriter --member="serviceAccount:$builder" --condition=None --quiet >/dev/null
custom_role(){
  if ! gcloud iam roles describe "$1" --project="$project" >/dev/null 2>&1; then
    gcloud iam roles create "$1" --project="$project" --title="$1" --permissions="$2" --stage=GA
  fi
  local actual
  actual=$(gcloud iam roles describe "$1" --project="$project" --format=json | jq -r '.includedPermissions|sort|join(",")')
  [[ $actual == "$2" ]]
}
custom_role mobileBuildSubmit 'cloudbuild.builds.create,cloudbuild.builds.get,serviceusage.services.use'
gcloud projects add-iam-policy-binding "$project" --role="projects/$project/roles/mobileBuildSubmit" --member="serviceAccount:$deploy" --condition=None --quiet >/dev/null
custom_role mobileRevisionRead 'run.revisions.get'
custom_role mobileSecretVersionList 'secretmanager.versions.list'
custom_role mobileRunUpdate 'run.services.get,run.services.update'
custom_role mobileRunOperationRead 'run.operations.get'
for secret in SUPABASE_URL SUPABASE_PUBLISHABLE_KEY SUPABASE_SERVICE_ROLE_KEY OPENAI_API_KEY APP_USER_CONNECTION_KEY_SECRET GOOGLE_CONNECTOR_CLIENT_ID GOOGLE_CONNECTOR_CLIENT_SECRET MICROSOFT_CONNECTOR_CLIENT_ID MICROSOFT_CONNECTOR_CLIENT_SECRET; do
 gcloud secrets add-iam-policy-binding "$secret" --project="$project" --member="serviceAccount:$runtime" --role=roles/secretmanager.secretAccessor --quiet >/dev/null
 gcloud secrets add-iam-policy-binding "$secret" --project="$project" --member="serviceAccount:$deploy" --role="projects/$project/roles/mobileSecretVersionList" --quiet >/dev/null
done
export MOBILE_EVIDENCE_DIR="${MOBILE_EVIDENCE_DIR:-$(mktemp -d)}"
# Only the administrator creates the initial service. CI can subsequently update this service alone.
if ! gcloud run services describe "$service" "${common[@]}" >/dev/null 2>&1; then
 GITHUB_REF="$ref" GITHUB_SHA="$(git rev-parse HEAD)" bash mobile/scripts/deploy-staging-api.sh bootstrap
fi
gcloud run services describe "$service" "${common[@]}" --format=json | jq -e --arg runtime "$runtime" '.spec.template.spec.serviceAccountName==$runtime' >/dev/null
gcloud run services add-iam-policy-binding "$service" "${common[@]}" --role="projects/$project/roles/mobileRevisionRead" --member="serviceAccount:$deploy" --quiet >/dev/null
gcloud run services add-iam-policy-binding "$service" "${common[@]}" --role=roles/run.invoker --member=allUsers --quiet >/dev/null
gcloud run services add-iam-policy-binding "$service" "${common[@]}" --role="projects/$project/roles/mobileRunUpdate" --member="serviceAccount:$deploy" --quiet >/dev/null
gcloud projects add-iam-policy-binding "$project" --role="projects/$project/roles/mobileRunOperationRead" --member="serviceAccount:$deploy" --condition=None --quiet >/dev/null
echo "MOBILE_STAGING_IDENTITY_PROVIDER=$provider_path"
echo "MOBILE_STAGING_DEPLOY_SERVICE_ACCOUNT=$deploy"
if [[ -e "$MOBILE_EVIDENCE_DIR/cloud-build.json" ]]; then
  bash mobile/scripts/verify-staging-api.sh "$MOBILE_EVIDENCE_DIR/cloud-build.json" "$MOBILE_EVIDENCE_DIR/mobile-staging-release.json"
else
  echo "Service already exists. The mobile staging workflow can deploy and verify the branch."
fi
