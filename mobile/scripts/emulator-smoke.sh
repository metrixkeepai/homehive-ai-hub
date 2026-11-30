#!/usr/bin/env bash
set -euo pipefail
out=android-evidence
mkdir -p "$out"
package=com.matrixkeep.app.staging
adb install -r android/app/build/outputs/apk/staging/debug/app-staging-debug.apk
adb shell am start -W -n "$package/com.matrixkeep.app.MainActivity" > "$out/cold-start.txt"
for ((i=0;i<24;i++)); do
  adb shell uiautomator dump /sdcard/window.xml >/dev/null
  adb shell cat /sdcard/window.xml | tr -d '\r' > "$out/screen.xml"
  if grep -q 'Open your workspace' "$out/screen.xml"; then break; fi
  sleep 2
done
grep -q 'Open your workspace' "$out/screen.xml"
adb exec-out screencap -p > "$out/android-sign-in.png"
adb shell am force-stop "$package"
adb shell 'am start -W -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d "com.matrixkeep.app.staging://oauth/google?state=unmatched-qa-state-012345678901234567890&code=discarded"' > "$out/callback.txt"
grep -Fq "$package" "$out/callback.txt"
adb shell dumpsys meminfo "$package" > "$out/memory.txt"
adb shell getprop ro.build.version.sdk > "$out/android-api.txt"
