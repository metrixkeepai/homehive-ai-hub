#!/usr/bin/env bash
# Download an immutable run artifact and require GitHub-hosted provenance for that run.
set -euo pipefail
name=$1
file=$2
run=$3
commit=$4
[[ "$run" =~ ^[1-9][0-9]{7,14}$ && "$commit" =~ ^[a-f0-9]{40}$ ]]
[[ "$GITHUB_REPOSITORY" == metrixkeepai/homehive-ai-hub && "$GITHUB_REF" == refs/heads/feature/aws-staging-native ]]
dir=$(mktemp -d "$RUNNER_TEMP/proof.XXXXXXXX")
trap 'rm -rf -- "$dir"' EXIT
gh run download "$run" -R "$GITHUB_REPOSITORY" -n "$name" -D "$dir"
[[ -f "$dir/$file" && ! -L "$dir/$file" && ! -e "$file" ]]
gh attestation verify "$dir/$file" --repo "$GITHUB_REPOSITORY" \
  --signer-workflow "$GITHUB_REPOSITORY/.github/workflows/staging-native.yml" \
  --source-ref "$GITHUB_REF" --source-digest "$commit" --signer-digest "$commit" \
  --deny-self-hosted-runners --format json |
  jq -e --arg id "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$run/attempts/1" \
    'any(.[]; .verificationResult.statement.predicate.runDetails.metadata.invocationId==$id)' >/dev/null
mv "$dir/$file" "$file"
