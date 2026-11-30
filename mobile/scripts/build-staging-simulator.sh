#!/usr/bin/env bash
set -euo pipefail
derived=${1:?simulator build directory required}
entitlements="$RUNNER_TEMP/matrixkeep-simulator-entitlements.plist"
# Simulator-only local identity. A signed iPhone archive uses the organisation provisioning profile.
python3 - "$entitlements" <<'PY'
import plistlib,sys
bundle = "com.matrixkeep.app.staging"
with open(sys.argv[1], "wb") as output:
    plistlib.dump({"application-identifier":bundle,"keychain-access-groups":[bundle]},output)
PY
xcodebuild -project ios/App/App.xcodeproj -scheme 'MatrixKeep Staging' -configuration Debug \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath "$derived" \
  CODE_SIGN_IDENTITY=- CODE_SIGN_ENTITLEMENTS="$entitlements" CODE_SIGNING_ALLOWED=YES build
