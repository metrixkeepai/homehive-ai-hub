# MatrixKeep 1.0.0 store package

Internal draft for SCALIVORA AI LTD. Verify each advertised flow on the candidate before uploading copy or images.

## Apple App Store

| Field | Draft |
|---|---|
| Name | MatrixKeep |
| Subtitle | Your home and asset passports |
| Promotional text | Capture a receipt, organise the records behind your home and keep warranties, documents and upcoming work together. |
| Keywords | asset,home,passport,inventory,receipt,warranty,vehicle,maintenance,document,reminder |
| Category | Productivity |
| Marketing | https://matrixkeep.com |
| Privacy | https://matrixkeep.com/privacy |
| Support | https://matrixkeep.com/contact |
| Support email | hello@matrixkeep.com |
| Release notes | First mobile release with workspace records, mobile capture, Sera and Digital Passport sharing. |

## Google Play

| Field | Draft |
|---|---|
| Title | MatrixKeep |
| Short description | Organise your home, assets, documents and warranties in digital passports. |
| Category | Productivity |
| Contact | hello@matrixkeep.com |
| Website and privacy policy | https://matrixkeep.com and https://matrixkeep.com/privacy |
| What's new | Capture records on your phone, organise your passports and share the details you choose. |
| Feature graphic | 1024 × 500 PNG or JPEG. Use the approved brand and a verified mobile screen. |
| Play icon | 512 × 512 PNG in mobile/assets. |

### Full description for both stores

MatrixKeep keeps the records behind your home or business together. Open a property, room, vehicle or asset passport to see its details. Keep supporting documents, warranties and maintenance records close to the items they describe.

Use Add Anything to photograph an item, scan a receipt, select a document or record a spoken note. Review the suggested details and choose what to save. Speak detects your language automatically. You can edit the original transcript and English result before saving.

Check upcoming dates from Home, ask Sera questions about your saved records, and export or share a Digital Passport using your phone’s sharing options. Sign in to use the features included in your MatrixKeep account.

### Apple reviewer notes

Use the dedicated review account and password supplied through App Store Connect's private review fields. The account must contain fictional records for a property, a vehicle, an asset and a near-expiry warranty. Set up and exercise it on the submitted build before review. Never supply the owner's credentials.

From Home, open Passports and select the demonstration property. Expand its linked records. Under Digital Passport, choose a format and open Share or save to Files. From Add, select Scan receipt, take a photo and accept processing before extraction. Review each proposed record, edit a value and save it. Speak requests microphone access when the reviewer taps Record. It shows the original transcript and an English result where available. Sera accepts a question after AI-processing consent. Connected apps opens provider consent in the system browser and returns to MatrixKeep.

The plan screen shows existing server-side access and usage. Purchases are held for this version. The review account must already have the entitlements needed for review. Record reviewer account provisioning, provider sandbox status, signing and actual device evidence separately.

## Billing recommendation

Keep the current account access and usage screen read-only in V1. Retain Stripe for the approved web product. For a proposed purchase-enabled release, map StoreKit product identifiers and Google Play base plans to the existing MatrixKeep plan catalogue. Verify signed Apple transactions and Play purchases on the server, reconcile renewals, cancellations, refunds, revocations and restores to the existing entitlement resolver, and replay provider events idempotently. Test legacy web accounts, family/business entitlements and cross-platform restores before enabling any purchase surface.

## Privacy and Data Safety worksheet

| Data observed in this implementation | Purpose, destination and linkage |
|---|---|
| Email, user ID, display name, workspace and account status | Supabase Auth and MatrixKeep records identify the account and provide its entitled features. |
| Asset, property, family, vehicle, insurance and other saved details | User-entered content linked to the workspace owner. The fields may include names, addresses or financial details the user enters. |
| Selected photos, PDFs and receipt images | Selected by the user for capture. With consent they go to the existing extraction service. Approved attachments go to the workspace evidence store. |
| Voice recording, original transcript and English result | User-initiated transcription and extraction through the certified backend. Device drafts use account-scoped encryption. Confirm backend/provider retention before submitting declarations. |
| Sera messages and retrieved records | Consented answers through MatrixKeep's assistant. Inspect the retrieval path and contracted processor settings for final disclosures. |
| Connected email, calendar and file data | Only the account-directed provider flow and certified scopes. The backend handles connector credentials. Verify final enabled scopes and field retention independently for each provider. |
| Push registration token and delivery metadata | Device reminders when provisioned. Delivery providers receive the device token and a generic alert. Records require authenticated access inside the app. |
| Authentication tokens and biometric result | Session in device-protected storage. MatrixKeep asks the OS to authenticate the user. The app does not receive a face image or fingerprint template from the authentication API. |
| Diagnostics | Check Cloud Run, Supabase, provider logs, bundled SDK manifests, IP handling, retention and deletion on the deployed candidate. |

Apple tracking, linked-data choices, Google “shared” exceptions and optional/required flags require the actual enabled configuration and processor agreements. No advertising or tracking SDK was intentionally included. Do not attest to a completed deletion, retention or safety declaration until verified. Account creation stays unavailable until a durable deletion queue and a responsible fulfilment process are operating. A public account-deletion page is also a Play submission gate. Confirm Google sign-in meets Apple's login requirements or add the required equivalent option before submission.

## Screenshot acceptance

The CI sign-in images document launch and callback behaviour. Prepare store images from actual functioning candidate UI with a safe sample workspace. Capture Home, Add Anything, receipt review, asset and property passports, warranty, Sera and Digital Passport share on a supported iPhone and Android phone. Capture iPad if listed. Keep real customer data, account email, device tokens, keys and notifications out of the artwork. Do not submit mock screens or browser QA fixtures as store images.
