#!/usr/bin/env bash
# GitHub hosted runner. Call only after the normal scanner step, even if it failed.
# A retained image is never an approval. A failing scanner must still fail the job.
set -euo pipefail
umask 077
[[ "$RUNNER_ENVIRONMENT" == github-hosted && "$GITHUB_EVENT_NAME" == push ]]
[[ "$GITHUB_REPOSITORY" == metrixkeepai/homehive-ai-hub && "$GITHUB_REPOSITORY_ID" == 1414320559 ]]
[[ "$GITHUB_REF" == refs/heads/feature/aws-staging-native && "$GITHUB_SHA" == "$(git rev-parse HEAD)" ]]
[[ "$1" =~ ^[a-f0-9]{64}$ ]]
dir=deploy/aws-components/release
tmp=$(mktemp -d "$RUNNER_TEMP/seal.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
python3 -B "$dir/assemble_review.py"
for f in mk-evidence mk-evidence-oci mk-private-review; do
  test -d "$RUNNER_TEMP/$f"
  test ! -L "$RUNNER_TEMP/$f"
  test -z "$(find "$RUNNER_TEMP/$f" ! -type f ! -type d -print -quit)"
done
tar --hard-dereference -cf "$tmp/review.tar" -C "$RUNNER_TEMP" mk-evidence mk-evidence-oci mk-private-review
hash=$(sha256sum "$tmp/review.tar" | cut -d' ' -f1)
python3 -B "$dir/retained.py" "$tmp/review.tar" "$GITHUB_SHA" "$GITHUB_RUN_ID" "sha256:$hash" --inventory-only > "$tmp/verified.json"
/usr/bin/python3 -B "$dir/seal.py" seal "$tmp/review.tar" "$RUNNER_TEMP/matrixkeep.sealed" "$dir/recipient.pem" "$1"
echo "Unsigned private review tar SHA256 $hash"
sha256sum "$RUNNER_TEMP/matrixkeep.sealed"
/usr/bin/python3 -B "$dir/build_record.py" "$tmp/verified.json"
