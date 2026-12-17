# Staging privileged access and callback evidence

At e30de8b, deploy/aws/tasks.tf omits SUPER_ADMIN_EMAIL on the web task. server/start.mjs invokes ensureSuperAdmin, which skips when unset. Leave bootstrap variables absent from the recurring task. The routine can lift bans, clear suspension and grant a missing role even without password reset. Require separately approved one-time provisioning and inspect redacted audit records for an authorised existing principal. Verify that a suspended test principal remains suspended across a restart. Check both protected server functions and the /super-admin browser route. Use isolated fixtures for unauthenticated, ordinary and cross-tenant tests.

Both ALB forwarding rules require a tester address. No real provider delivery is established. Before enabling callbacks review the exact provider transport, TLS, access controls, method restriction, rate limits and rollback. Keep the tester restriction. Never open /api/internal/* as a group. The spend-events handler sends requests containing X-Finops-Tick down a different path. Require independent proof that external requests carrying this header are rejected before that dispatch and that private scheduled processing remains functional.

After separate approvals collect a real Stripe sandbox event at /api/public/payments/webhook and a Nango dev auth event at /api/internal/spend-events. Require each delivery and its duplicate to be acknowledged with exactly one combined domain effect, no cross-tenant changes and no forged effects. Inspect invalid signatures using the same environment, payload shape and route, including an HMAC failure for x-nango-hmac-sha256. Correlate the application rejection reason with the request. Stripe environment mismatch can also return 400. A listener error alone proves nothing about signature checks.

## Offline reviewer

From this directory run `python3 -B -m unittest test_privileged`. Tests use synthetic data only. For an actual reviewed handoff run

```sh
python3 -B privileged.py "$RECEIPT_PATH" "$REVIEWED_RECEIPT_SHA256" "$APPROVED_WEB_DIGEST"
```

Use an independently authenticated reviewer channel for the SHA-256 and immutable web digest. See test_privileged.py for the receipt schema. Capture at in UTC within 24 hours of review. Include no credentials, payloads, personal data or unrestricted task exports. Place nine redacted JSON review summaries beside the receipt under proof/<evidence key>.json. Each summary must contain account, web, kind matching the key, result verified and reviewedSourceSha256 for the original restricted source reviewed in place. Bind each summary's exact bytes to its evidence key using SHA-256. The reviewer must inspect the underlying task definition, admin audit, browser trace, provider deliveries, side effects, FinOps isolation, routing approval and privileged access approval. The script checks custody and consistency only. Neither a generated fixture nor a successful offline run proves a live outcome.
