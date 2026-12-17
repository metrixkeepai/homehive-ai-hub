# First full plan review for staging

This tool accepts only the preparatory queue configuration. A review result cannot authorise application or prove a running worker. The source contains 125 managed instances including the ten existing ECR repositories and ten queue-related resources. Any change to this shape, including connecting the dispatcher, requires a reviewed inventory update.

1. Authenticate the published release evidence independently, verify the matching scan reports with release_manifest.py and preserve its reconciliation result. Use the approved candidate hash from the signed decision.
2. Reconcile the state object version with the last successful receipt. Use the approved staging operator session and the existing London deployment role. Preserve native locking, encryption, the provider lock and the original backend. Stop if the operator cannot lock or refresh the state. Do not grant state-write or execution permission to the planning session.
3. Require an issued London ACM certificate for the exact staging hostname, verified alarm destination, approved single QA IPv4 address and real digests. Keep pilot clock and worker schedules disabled. Check the source approval variable against the actual permission to plan. There is no approval to apply.
4. Use a private folder outside Git, umask 077, Terraform 1.12.2 and the committed provider lock. Retain the full untargeted binary plan privately. Do not upload state, plan JSON or secrets. From deploy/aws run

```bash
python3 -B ../aws-components/planning/review_plan.py "$PRIVATE_PLAN" "$RECONCILED_RECEIPT" "$APPROVED_CANDIDATE_HASH"
```

5. Verify the account, principal, Git revision, state version, policy diffs, network paths, task definitions, unresolved values, cost and planned rollback separately. The summary checks selected fields, not the authenticity of files, actual credentials, reachability or cost. Any unresolved resource or missing integration blocks the final decision.

## Recovery

Keep pilot starts and schedules off. Preserve the prior healthy task revisions and release digests. Drain workers before switching. Record the database ledger, encrypted recovery snapshot and versioned object references before migration. Confirm a private restore with login, tenant isolation, object checksums and application reads before advancing. Never automate a destructive rollback. For ambiguous writes inspect actual stack, event, task and state history first. Require a separately reviewed plan for any infrastructure reversal. A restore drill has not been performed.

## Metering

Use worker_meter.py with a private, reconciled JSON export for a completed UTC month. The test fixture defines the keys. Include every retry and failed task. Use ECS image pull to stop duration, including fractional seconds, and report enqueue due time to actual start separately. Include SQS, DLQ, dispatch, network and all remaining AWS costs in otherAWS. Exclude only the five worker families and their task IPv4 charges covered by meteredWorkerAWS. Use gross USD amounts before credits and count AI once. Do not modify billing exports.

For the current 256 CPU unit and 1024 MiB public IPv4 worker definitions the approved model assumes USD 0.02175 per task hour. Recheck rates independently before a decision. The tool takes the higher of modelled and metered charges, checks the AWS, AI and combined boundaries and reports p95 and maximum latency. Failed coverage checks, absent telemetry and unverified billing attribution prevent sign-off. This review cannot establish timely delivery, prove completeness, forecast peak-month spend or enable workloads.
