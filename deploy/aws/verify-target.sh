#!/usr/bin/env bash
# A deployment wrapper must call this before backend initialisation and again before any write.
set -euo pipefail
[[ "${AWS_REGION:-}" == eu-west-2 && "${AWS_DEFAULT_REGION:-eu-west-2}" == eu-west-2 ]]
[[ -z "${AWS_ENDPOINT_URL:-}${AWS_ENDPOINT_URL_STS:-}" ]]
case "${1:-}" in
  publish|migrate|release)
    [[ "${GITHUB_REPOSITORY_ID:-}" == 1414320559 && "${GITHUB_REPOSITORY_OWNER_ID:-}" == 340979120 ]]
    [[ "${GITHUB_REF:-}" == refs/heads/feature/aws-staging-native && "${GITHUB_EVENT_NAME:-}" == workflow_dispatch ]]
    [[ "$(git rev-parse HEAD)" == "${GITHUB_SHA:-}" ]]
    ;;
  deploy|plan) ;;
  *) exit 2;;
esac
aws sts get-caller-identity --region eu-west-2 --output json --no-cli-pager | python3 "$(dirname "$0")/identity.py" "$1" eu-west-2
