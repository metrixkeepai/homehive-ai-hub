# AWS staging acceptance evidence

The pinned register contains 763 source-review items. They include SQL indexes, policies, routes, flags and connector catalogue entries. Each needs an explicit comparison or an independently reviewed reason why it does not apply. A route responding successfully cannot establish its business behaviour.

## Collect a run

From this directory, on an authorised QA machine with Python 3.10 or later, run the commands below. The first two are offline. The inventory command writes all 763 rows as blocked and exits 2 intentionally. Use a fresh private output directory for each invocation.

```bash
python3 -B -m unittest -v test_collect
python3 -B collect.py "$HOME/mk-inventory"
```

Once staging is deployed and the release has been independently verified, collect evidence in a restricted directory outside the repository. Never commit real user data, bodies, cookies, credentials or audio. Store consented synthetic QA recordings encrypted with an approved deletion date. Keep anonymised test logs and the final evidence index under access control.

1. Have the deployment reviewer verify the live AWS account, region, service revisions, image digests, DNS destination and current accepted GCP revision. Stop on any baseline difference until the register is reconciled. Preserve the signed deployment evidence. Export an immutable `release.json` containing `account` as the string `093466102726`, `region` as `eu-west-2`, `host` as `aws-staging.matrixkeep.com`, AWS commit `commit`, baseline commit `source`, deployment time `deployed` in UTC seconds, `baseline_review` containing the SHA-256 of the independent comparison and `images` mapping all ten component names to their published ECR digests.
2. Copy each approved evidence file under `evidence/` with its lowercase SHA-256 as filename, without an extension. On macOS use `shasum -a 256` on the original private file. Store the baseline comparison the same way. Keep signed originals. A digest checks content integrity and cannot authenticate a tester.
3. For each test write `cases/<ID>.json` with `id`, `status`, `release` (SHA-256 of the exact release.json bytes), `utc` (UTC seconds in YYYY-MM-DDTHH:MM:SSZ), and `proof` (SHA-256 of the unique evidence file). The proof should include the relevant edition, test identity alias, expected GCP behaviour, AWS observations, assertion output, timestamps and redacted trace identifiers. Never include bearer tokens. Store raw attempts separately so retests cannot erase a failure.
4. PASS requires `expected` and `observed` both boolean true for the test assertion, including negative tests. A FAIL receipt uses its proof as defect evidence. For a successful retest provide a `retest` object with hashes keyed `Defect`, `Remediation`, `Retest`. BLOCKED and N/A require a separate `reason` hash. N/A additionally needs a distinct `owner_review` hash. Missing IDs remain blocked. The speech and Sera cases require the `audio` objects described below.
5. Run the collector from the approved tester network. It makes one TLS-verified GET to the fixed staging readiness path, follows no redirects, and records timing, certificate fingerprint and response hash. The probe is a transport check only. It never increments any case count.

```bash
python3 -B collect.py "$HOME/mk-results" --run "$HOME/mk-run"
```

The report is `matrix.csv` and `summary.json`. Exit 2 means NO-GO. Exit 0 means ready for independent review only. Any validation error invalidates the run. Verify actual test execution, signatures, baseline, service ownership and all external release requirements independently. The collector cannot infer these from a file hash. Keep the prior output and issue a new run after corrections.

## Manual speech and browser session

Only use the verified AWS QA hostname after the deployment owner confirms traffic reaches the expected AWS release. Use isolated test tenants, sandbox providers, an approved microphone, and the authorised AI test allowance. Stop before exceeding the allowance. Use human speech and keep consented local recordings in PCM WAV format, 16-bit mono or stereo, 8–96 kHz, 1–120 seconds. The collector validates framing and basic signal. Human review must verify what was actually said and received.

1. Open a fresh browser profile per QA tenant. Verify registration, branded confirmation, login, reset, password change and rejection of the old credential. Record edition, quota and a synthetic identifier before starting. Use separate Individual, Business and Enterprise identities. Confirm the ordinary accounts cannot access Super Admin. Check the authenticated Super Admin using its authorised identity in a different session.
2. Open **Add Anything → Speak**. Use English, Malayalam and mixed language in separate takes without manually setting the language. Use a unique synthetic asset per take. For English say “I bought a blue kettle for forty pounds on 12 January 2026. It has a two-year warranty.” For Malayalam say “ഞാൻ 2026 ജനുവരി 12-ന് അറുപത് പൗണ്ടിന് ഒരു മിക്സി വാങ്ങി. അതിന് രണ്ട് വർഷത്തെ വാറന്റിയുണ്ട്.” Expect a mixer, GBP 60, 12 January 2026 and a two-year warranty. For mixed speech say “എന്റെ kitchen-ലെ toaster ഞാൻ fifty pounds കൊടുത്ത് വാങ്ങി.” Expect a kitchen toaster costing GBP 50. Check detected language, original transcript, English meaning, extracted fields and absence of invented details before saving.
3. Attach a matching synthetic receipt, save once, reload, and verify the asset, document and passport agree. Confirm a second tenant cannot access the item or document through its normal UI or copied approved test link. Compare quota changes and redacted provider request IDs against the approved OpenAI or verified Bedrock configuration. Verify retries do not duplicate records or double charge. Record the actual outcome per edition.
4. Use an already provisioned exhausted-quota test account and an additional spoken take. Verify the correct entitlement message, no new charge and no saved item. Record a separate silence take. Check cancellation, denied microphone access and recovery on a valid retry. Do not alter production quotas. For `MK-2cf2756a7a80`, include an `audio` map from `en`, `ml`, `mixed`, `quota` and `silence` to the five individual recording hashes. The case proof must separately capture the checks and transcripts for every applicable edition.
5. Open **Sera** and ask a spoken question in English and Malayalam about a test asset. Verify audible answers, a follow-up in context, interruption while speaking, reconnection and session termination. Check an unrelated test tenant’s data stays private. Log first-response latency, duration, provider, usage and quota deltas. For `MK-e713afe7da5f` use `audio` keys `realtime-en`, `realtime-ml` and `interrupt` with three distinct recording hashes. Include actual response evidence in the proof.
6. Confirm sandbox payment, signed webhook receipt, subscription entitlement and cancellation with the test provider. Verify branded notification delivery to approved QA inboxes. Record connector sync, reminders, retries, FinOps schedule and overnight results separately. Keep unobserved items blocked, including languages and editions without real tests.
