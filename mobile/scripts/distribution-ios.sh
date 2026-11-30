#!/usr/bin/env bash
set -euo pipefail
: "${APPLE_TEAM_ID:?}" "${IOS_P12_BASE64:?}" "${IOS_P12_PASSWORD:?}" "${IOS_PROFILE_BASE64:?}" "${MOBILE_BUILD_NUMBER:?}" "${MOBILE_ENV:?}"
[[ $APPLE_TEAM_ID =~ ^[A-Z0-9]{10}$ && $MOBILE_BUILD_NUMBER =~ ^[1-9][0-9]*$ ]]
case $MOBILE_ENV in
 staging) id=com.matrixkeep.app.staging; host=matrixkeep-staging-mobile-api-893477687403.europe-west2.run.app; name="MatrixKeep Staging";;
 candidate) id=com.matrixkeep.app; host=matrixkeep.com; name=MatrixKeep;;
 *) exit 2;;
esac
umask 077
dir=$(mktemp -d)
chain="$dir/distribution.keychain-db"
pass=$(openssl rand -hex 24)
trap 'security delete-keychain "$chain" >/dev/null 2>&1 || true; if [[ -n ${installed:-} ]];then rm -f "$installed";fi; rm -rf "$dir"' EXIT
echo "$IOS_P12_BASE64" | base64 -D > "$dir/dist.p12"
echo "$IOS_PROFILE_BASE64" | base64 -D > "$dir/dist.mobileprovision"
security cms -D -i "$dir/dist.mobileprovision" -o "$dir/profile.plist"
uuid=$(/usr/libexec/PlistBuddy -c 'Print UUID' "$dir/profile.plist")
profile=$(/usr/libexec/PlistBuddy -c 'Print Name' "$dir/profile.plist")
[[ $(/usr/libexec/PlistBuddy -c 'Print Entitlements:application-identifier' "$dir/profile.plist") == "$APPLE_TEAM_ID.$id" ]]
[[ $(/usr/libexec/PlistBuddy -c 'Print Entitlements:aps-environment' "$dir/profile.plist") == production ]]
[[ $(/usr/libexec/PlistBuddy -c 'Print Entitlements:get-task-allow' "$dir/profile.plist") == false ]]
installed="$HOME/Library/MobileDevice/Provisioning Profiles/$uuid.mobileprovision"
mkdir -p "$(dirname "$installed")" signed-ios
cp "$dir/dist.mobileprovision" "$installed"
security create-keychain -p "$pass" "$chain"
security unlock-keychain -p "$pass" "$chain"
security set-keychain-settings -lut 7200 "$chain"
security import "$dir/dist.p12" -k "$chain" -P "$IOS_P12_PASSWORD" -T /usr/bin/codesign -T /usr/bin/security
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$pass" "$chain" >/dev/null
security list-keychains -d user -s "$chain"
xcodebuild -project ios/App/App.xcodeproj -scheme MatrixKeep -configuration Release -destination 'generic/platform=iOS' -archivePath "$dir/MatrixKeep.xcarchive" "DEVELOPMENT_TEAM=$APPLE_TEAM_ID" CODE_SIGN_STYLE=Manual 'CODE_SIGN_IDENTITY=Apple Distribution' "PROVISIONING_PROFILE_SPECIFIER=$profile" "PRODUCT_BUNDLE_IDENTIFIER=$id" "MATRIXKEEP_ENV=$MOBILE_ENV" "MATRIXKEEP_HOST=$host" "MATRIXKEEP_NAME=$name" MATRIXKEEP_APNS=production "CURRENT_PROJECT_VERSION=$MOBILE_BUILD_NUMBER" archive
python3 - "$dir/export.plist" "$APPLE_TEAM_ID" "$id" "$profile" "$MOBILE_ENV" <<'PY'
import plistlib,sys
out,team,bundle,profile,env=sys.argv[1:]
with open(out,'wb') as f: plistlib.dump(dict(method='app-store-connect',destination='export',teamID=team,signingStyle='manual',signingCertificate='Apple Distribution',provisioningProfiles={bundle:profile},manageAppVersionAndBuildNumber=False,testFlightInternalTestingOnly=env=='staging'),f)
PY
xcodebuild -exportArchive -archivePath "$dir/MatrixKeep.xcarchive" -exportPath signed-ios -exportOptionsPlist "$dir/export.plist"
ditto -c -k --keepParent "$dir/MatrixKeep.xcarchive" signed-ios/MatrixKeep.xcarchive.zip
shasum -a 256 signed-ios/*.ipa signed-ios/*.zip > signed-ios/SHA256SUMS
