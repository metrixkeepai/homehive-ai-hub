# Installing MatrixKeep Staging and returning acceptance results

## Android APK

1. Open the **Mobile verification** run linked in the handoff. Sign in to GitHub if asked. Under Artifacts download **matrixkeep-staging-android** and extract the ZIP.
2. Check the APK against SHA256SUMS. On macOS run `shasum -a 256 app-staging-debug.apk`. On Windows use `Get-FileHash .\app-staging-debug.apk -Algorithm SHA256`.
3. Copy the APK to the Android phone. Open it in Files, allow that app to install this package if prompted, tap Install and then Open. You can turn the install permission off afterward. Alternatively use `adb install -r app-staging-debug.apk` with your recognised phone connected.
4. Confirm **MatrixKeep Staging**. Use a staging QA account with fictional records. The package is `com.matrixkeep.app.staging`. Keep the APK and source SHA together. Different CI debug keys cannot update each other. Export any needed drafts before removing an older staging build.
5. When an internal Play build exists, open the private tester opt-in link using the invited Google account, accept testing and install from Play. An unsigned AAB cannot be sideloaded onto the phone.

## iPhone

The simulator ZIP runs only on a Mac's iOS Simulator. Apple signing, TestFlight upload and App Store Connect submission are **PENDING APPLE DEVELOPER ENROLMENT APPROVAL** for SCALIVORA AI LTD. After the staging build has been signed and accepted by TestFlight, install TestFlight on the iPhone, open the private internal tester invitation with the invited Apple account, accept it and tap Install beside **MatrixKeep Staging**. Check version and build number against the handoff. No invitation exists until an upload is processed and assigned to the internal group.

## Device checks

Record OS version, phone model, app build, source SHA, role/workspace, pass/fail, steps and anonymised evidence for each check.

| Area | Exercise |
|---|---|
| Auth | Staging sign-in, optional signup and verification when enabled, reset, logout, expired session, cold relaunch, device unlock success/cancel/fallback and switching accounts. |
| Capture | Photo, room scan, receipt, image and PDF. Test camera/library/file denial, cancel, retake, review, edit, save, reopen and evidence. |
| Speech | Record English and a human Malayalam utterance about a Dyson V15 from Currys for £599 today with a two-year warranty. Check auto-detection, original transcript, English facts, save and reopen. |
| Passports | Property, room, asset, vehicle, document, warranty, insurance, maintenance and renewal. Create, edit, save, reopen, follow a related record. |
| Exports | Export PDF, Word and HTML. Inspect contents, Save to Files, share to another app and cancel. |
| Sera and connectors | Ask about a known saved item and open the matching record. Authorize each entitled certified Google/Microsoft connector; check return after closing or backgrounding the app and rejecting consent. |
| Notifications | Grant/deny permission. Send a real staging reminder; foreground, background and terminated delivery; open the correct record, switch accounts, exercise a duplicate. |
| Offline | Interrupt an upload, background and reopen, confirm the encrypted draft and explicit retry. Verify no duplicate record or attachment after retry. |
| Accessibility | VoiceOver and TalkBack, 200% text, focus order, button names, reduced motion, small phone and tablet landscape. |
| Isolation | Use two dedicated QA users. Open a record link belonging to the other user; confirm access is denied. Verify plan usage and absence of purchase links or experimental modules. |

Device screenshots should use fictional data only. Do not send passwords, tokens or private signing material with the results.
