#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_REF:?} == refs/heads/staging/membership-compatibility ]]
job=matrixkeep-staging-mail-worker
args=(--project=matrixkeep-staging --region=europe-west2 --quiet)
# Use the same persistent recipient policy as the regular scheduler.
gcloud run jobs execute "$job" "${args[@]}" --wait
