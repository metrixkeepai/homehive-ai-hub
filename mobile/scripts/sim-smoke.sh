#!/usr/bin/env bash
set -euo pipefail
out=${1:?evidence directory}
app=${2:?app path}
udid=${SIMULATOR_UDID:?}
xcrun simctl bootstatus "$udid" -b
xcrun simctl install "$udid" "$app"
xcrun simctl launch "$udid" com.matrixkeep.app.staging
swiftc mobile/scripts/recognize-screen.swift -o "$RUNNER_TEMP/matrixkeep-screen-check"
assert_signin() {
  local file="$1"
  for attempt in {1..10}; do
    xcrun simctl io "$udid" screenshot "$file"
    if "$RUNNER_TEMP/matrixkeep-screen-check" "$file" 'open your workspace'; then return 0; fi
    sleep 3
  done
  echo "The simulator did not show the MatrixKeep sign-in form." >&2
  return 1
}
assert_signin "$out/ios-sign-in.png"
xcrun simctl terminate "$udid" com.matrixkeep.app.staging
xcrun simctl openurl "$udid" 'com.matrixkeep.app.staging://oauth/google?state=unmatched-qa-state-012345678901234567890&code=discarded'
# iOS can ask for consent before opening an external app scheme. Exercise the actual system prompt.
"$RUNNER_TEMP/maestro/bin/maestro" --device "$udid" test qa/mobile/ios-open-link.yaml
assert_signin "$out/ios-unmatched-callback.png"
xcrun simctl list devices booted > "$out/simulator.txt"
