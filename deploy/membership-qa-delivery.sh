#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_REF:?} == refs/heads/staging/membership-compatibility ]]
job=matrixkeep-staging-mail-worker
args=(--project=matrixkeep-staging --region=europe-west2 --quiet)
config=$(gcloud run jobs describe "$job" "${args[@]}" --format=json | jq -c '[.spec.template.spec.template.spec.containers[0].env[] | select(.name=="MATRIXKEEP_MAIL_QA_RECIPIENT" or .name=="MATRIXKEEP_STAGING_DELIVERY_QA" or .name=="APP_ENV")] | map({key:.name,value:.value})|from_entries')
jq -e '.APP_ENV=="staging" and .MATRIXKEEP_MAIL_QA_RECIPIENT=="metrixkeepai+emailqa20261126@gmail.com"' <<<"$config" >/dev/null
recipient=${MEMBERSHIP_QA_RECIPIENT:-metrixkeepai+membership-qa-nov30@gmail.com}
case "$recipient" in
  metrixkeepai+membership-qa-nov30@gmail.com|infomindaam@gmail.com) ;;
  *) exit 1 ;;
esac
restore=(--update-env-vars=MATRIXKEEP_MAIL_QA_RECIPIENT=metrixkeepai+emailqa20261126@gmail.com)
if jq -e 'has("MATRIXKEEP_STAGING_DELIVERY_QA")' <<<"$config" >/dev/null; then
  original=$(jq -r '.MATRIXKEEP_STAGING_DELIVERY_QA' <<<"$config")
  [[ $original == true || $original == false ]]
  restore=(--update-env-vars="MATRIXKEEP_MAIL_QA_RECIPIENT=metrixkeepai+emailqa20261126@gmail.com,MATRIXKEEP_STAGING_DELIVERY_QA=$original")
else
  restore+=(--remove-env-vars=MATRIXKEEP_STAGING_DELIVERY_QA)
fi
trap 'gcloud run jobs update "$job" "${args[@]}" "${restore[@]}"' EXIT
gcloud run jobs update "$job" "${args[@]}" --update-env-vars="MATRIXKEEP_MAIL_QA_RECIPIENT=$recipient,MATRIXKEEP_STAGING_DELIVERY_QA=false"
gcloud run jobs execute "$job" "${args[@]}" --wait
