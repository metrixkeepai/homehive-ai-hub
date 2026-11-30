#!/usr/bin/env bash
set -euo pipefail
out=${1:?evidence directory}
app=${2:?app path}
udid=$(xcrun simctl list devices available -j | python3 -c 'import json,sys; devices=json.load(sys.stdin)["devices"]; print(next(d["udid"] for os,ds in sorted(devices.items(), reverse=True) if "iOS" in os for d in ds if d["name"].startswith("iPhone")))')
xcrun simctl boot "$udid" || xcrun simctl bootstatus "$udid" -b
xcrun simctl bootstatus "$udid" -b
xcrun simctl install "$udid" "$app"
xcrun simctl launch "$udid" com.matrixkeep.app.staging
sleep 7
xcrun simctl io "$udid" screenshot "$out/ios-sign-in.png"
xcrun simctl terminate "$udid" com.matrixkeep.app.staging
xcrun simctl openurl "$udid" 'com.matrixkeep.app.staging://oauth/google?state=unmatched-qa-state-012345678901234567890&code=discarded'
sleep 3
xcrun simctl spawn "$udid" launchctl list | awk '/UIKitApplication:com.matrixkeep.app.staging/ && $1 ~ /^[0-9]+$/ {found=1} END{exit !found}'
xcrun simctl io "$udid" screenshot "$out/ios-unmatched-callback.png"
xcrun simctl list devices booted > "$out/simulator.txt"
