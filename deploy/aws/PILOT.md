# MatrixKeep staging operator • 16 December 2026

## Owner action now — preview only

Use an existing authorised IAM Identity Center administrator or delegated administrator. No management-account assignment, root session, permanent keys, new organisation or change to discovery. If the organisation has no such authorised administrator available, stop here. A normal member-account discovery session cannot assign itself.

1. In [IAM Identity Center, London](https://eu-west-2.console.aws.amazon.com/singlesignon/home?region=eu-west-2) open the existing organisation instance. Under Multi-account permissions → Permission sets → Create permission set select Custom permission set. Use only the inline JSON in [preview-policy.json](preview-policy.json). Leave managed policies empty. Set name **MatrixKeepStagingOperator**, session duration **1 hour**. Keep MFA required through the existing sign-in policy. Use a separate named owner identity, never matrixkeep-discovery. If needed, create the dedicated owner user in the existing directory using an owner-controlled address.
2. Multi-account permissions → AWS accounts → Non-Production → **matrixkeep-staging (093466102726)** → Assign users or groups → select only that operator → MatrixKeepStagingOperator → Submit. Verify provisioned on that account only. The SSO-generated IAM role has the path aws-reserved/sso.amazonaws.com/eu-west-2/ and a unique suffix. The script derives it from STS. Do not manually create a matching IAM role.
3. On a trusted computer with Git, Python 3.9+ and AWS CLI v2, use an empty directory. Obtain the reviewed commit SHA from the delivery message. Do not run remote scripts directly. The SSO start URL is shown in the existing IAM Identity Center dashboard. Choose sso:account:access, eu-west-2 for both SSO and CLI, 093466102726 and MatrixKeepStagingOperator, JSON output. Use the browser login. The preview policy intentionally omits CloudShell permissions.

```bash
git clone --single-branch --branch feature/aws-staging-native https://github.com/metrixkeepai/homehive-ai-hub.git mk-preview
cd mk-preview
git rev-parse HEAD
# Stop unless the full SHA matches the reviewed delivery.
cd deploy/aws
aws configure sso --profile mk-preview
aws sso login --profile mk-preview
aws sts get-caller-identity --profile mk-preview --region eu-west-2
python3 -m unittest test_preview
python3 preview.py > ~/mk-review.json && cat ~/mk-review.json
```

4. Confirm the STS account and assumed-role/AWSReservedSSO_MatrixKeepStagingOperator_ prefix. The template hash is aa5fcdf0918a0739a0f71e27bf5198c2fe200b3d32c398e43ada7f97c8ef348d. The command requests a CREATE change set with CAPABILITY_NAMED_IAM and no execution role. Expect a REVIEW_IN_PROGRESS stack shell only, no running resources, no execution, expected incremental cost $0. Never press Execute. On errors stop and retain the error code. Do not widen access or delete an existing stack.
5. Verify read-only with `python3 preview.py --verify` or open [CloudFormation in London](https://eu-west-2.console.aws.amazon.com/cloudformation/home?region=eu-west-2) → Stacks → mk-aws-stg-bootstrap → Change sets → preview-aa5fcdf0918a0739. The console may require additional listing permissions. The CLI is sufficient. Share only the verified JSON. No tokens, credentials, login links or state. Sign out of the preview session when done.

## Expected review

Exactly 14 additions. The template declares the encrypted, versioned, private state bucket and TLS policy, alerts SNS topic and email subscription, GitHub OIDC provider, four IAM boundaries (task, execution, timer, plan), publish/migrate/release/deploy roles and one monthly $90 cost budget. Email defaults to the staging account address. Confirm its accessibility before execution. Actual alerts above $45, $72, $90 and forecast above $72 and $90 exclude refunds and credits. Alerts do not cap spend.

Preview is not an execution policy. The deployment role trusts the specific SSO operator and is bounded to read calls. The preview permission set does not include AssumeRole. The three GitHub roles have explicit deny-all overlays. Do not remove those until Settings → Environments → each of matrixkeep-aws-staging, matrixkeep-aws-migrate, matrixkeep-aws-release has selected deployment branch feature/aws-staging-native only, required independent owner review and self-review prevented. If unavailable retain the denies and use independently reviewed federated releases. The observed OIDC subjects bind environments, not branches. See [identity run](https://github.com/metrixkeepai/homehive-ai-hub/actions/runs/49684429387). No AWS trust is currently installed by this change.

Separate approval of the live bootstrap is required before execution by a distinct restricted executor. Validate service-linked roles for ECS, RDS and ELB, OIDC uniqueness, IAM policies and SCPs first. Candidate write permissions in deploy-permissions.py remain unattached. Review a distinct first plan for ECR and certificate dependencies. Require exact scanned image digests and ACM validation for the full plan. Never use dummy test variables in a live plan. Use only a verified initial empty backend for any lock-free first read, no concurrent writers. Keep plans private and record checksum, owner approval, account, role, region and commit before applying. Reject imports, replacements, deletes and unrelated changes.

## Execution state and cost gate

The refreshed revision and ledger evidence is under evidence/. See [history](evidence/history.json) for the blob IDs. Matching history does not prove deployed schema, grants or flag values. The original inventory remains pinned. Generate the blocked register with `python3 acceptance.py`. Live tests need real account flows, test evidence and retest artefacts. No audio fixtures have passed speech acceptance.

RDS is micro only, UTC. Keep pg_cron, pg_net and Vault absent from the clean target. The retained purge function runs behind a daily transactional marker. Manual polling claims requested work only. Review uses the original SKIP LOCKED lease and period check. Retention at 02:17 UTC, review at 09:00 UTC days 1 and 15, FinOps every 15 minutes, mail and manual polling every five minutes are disabled. Do not install a second scheduler. Verify the legacy commands, backlog handling and retries on synthetic records before activation.

pilot_clock defaults false. Enabling only this flag starts web/storage at 07:50 UTC and stops them at 13:00 with a 13:10 retry, at most 160h10 of intended service time over 31 days before draining. For early shutdown disable clock and jobs and verify desired and running counts reach zero. Confirm the stop ran and check one-shot tasks separately. RDS, ALB, IPv4, logs, secrets and storage keep accruing charges. Tester ingress defaults to a documentation-only /32. Resolve private worker callbacks, signed webhook exceptions, overnight FinOps execution and API reachability before enabling any producer. The previous 176-hour jobs cost assumption is invalid for unrestricted all-day task launches. Do not enable those under the approved spend without resolving the delta.
