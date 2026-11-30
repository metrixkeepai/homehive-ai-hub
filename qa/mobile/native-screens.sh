#!/usr/bin/env bash
set -euo pipefail
# No CLI diagnostics, hierarchies or credential-bearing reports leave the ephemeral runner.
umask 077
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
mkdir -p native-review-evidence
: "${MOBILE_QA_REVIEW_PASSWORD:?missing staging review password}"
export MAESTRO_CLI_NO_ANALYTICS=1 MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true
status=0
"$RUNNER_TEMP/maestro/bin/maestro" test --test-output-dir "$temp/evidence" --debug-output "$temp/debug" \
  -e REVIEW_PASSWORD="$MOBILE_QA_REVIEW_PASSWORD" qa/mobile/native-screens.yaml >"$temp/driver.log" 2>&1 || status=$?
count=0
for name in home add-anything property-passport asset-passport digital-passport-share warranty-passport sera; do
  file=$(find "$temp" -type f -name "$name.png" -print -quit)
  if [[ -n $file ]]; then
    cp "$file" "native-review-evidence/$name.png"
    echo "Captured $name"
    count=$((count + 1))
  fi
done
if (( status != 0 || count != 7 )); then
  # Report failing command names only, never arguments, screenshots of login, or raw driver logs.
  if grep -qiE 'unable to launch|driver server|failed to install|connection refused' "$temp/driver.log"; then
    echo "Native automation driver failed to start."
  elif grep -qiE 'timed out|element .*not found|assertion is false|not visible' "$temp/driver.log"; then
    echo "A native screen assertion timed out."
  else
    echo "Native journey did not finish."
  fi
  exit 1
fi
