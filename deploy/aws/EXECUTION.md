# Owner gate 1 • existing bootstrap only

Reviewed owner evidence SHA-256 85c88766c1ec855e2f72588fba28f1b6c68fba59b3ead93a9c1eb8b388f011b8. The original template at ed90b13e5a6f2ea574aae9f12c1a6aa9a47fedbe stays unchanged. The preview is an owner snapshot. Status may change. Never recreate the preview, edit the stack, or pass a service role to work around a denial.

## Before any execution

1. Confirm the staging mailbox aws-matrixkeep-staging@scalivora.com is accessible. It receives the SNS confirmation and budget alerts. Approval covers that subscription, budget, state bucket and policy, topic, OIDC provider, four boundaries and four roles only. It excludes application infrastructure and any Terraform apply.
2. Only after explicit owner approval, have the existing authorised Identity Center administrator open [London IAM Identity Center](https://eu-west-2.console.aws.amazon.com/singlesignon/home?region=eu-west-2) → Multi-account permissions → Permission sets → Create permission set → Custom permission set. Use **MatrixKeepBootstrapExecutor**, one hour, inline policy [executor-policy.json](executor-policy.json) only. No managed policies. Keep existing MFA. Under AWS accounts → Non-Production → matrixkeep-staging (093466102726) assign this temporary set to the existing owner operator user only. Leave discovery and preview assignments intact. No management-account assignment. The preview set contains an explicit denial, so the executor requires its own session.
3. Use the existing local clone. Fetch only the approved migration branch, check the reviewed commit and use the new one-hour SSO profile. No AWS keys or CloudShell permissions. Use the same start URL, eu-west-2 for both Regions, account 093466102726, MatrixKeepBootstrapExecutor and JSON. Run commands individually. Stop on any error.

```bash
cd ~/mk-preview
git fetch origin feature/aws-staging-native
git switch --detach REVIEWED_EXECUTOR_COMMIT
git status --porcelain
git rev-parse HEAD
cd deploy/aws
python3 -B -m unittest test_preview test_executor
aws configure sso --profile mk-bootstrap
aws sso login --profile mk-bootstrap
python3 -B execute_reviewed.py
```

Use your actual checkout location if different. Replace REVIEWED_EXECUTOR_COMMIT with the delivered full Git SHA. Require clean status, that exact SHA and 14 matching additions. The script checks STS, the specific change set UUID, unexecuted stack, source template, role and parameters. It stops on mismatches. The permission set permits the reviewed change-set name on this one stack. Downstream grants require CloudFormation as first caller. It cannot create another change set or pass roles. Direct downstream write access is excluded. IAM service-side permission compatibility remains unproven until AWS runs the stack.

## Approved execution only

Run `python3 -B execute_reviewed.py --execute` once. Confirm only when the fresh check matches. The interactive phrase is `APPROVE 093466102726 preview-aa5fcdf0918a0739`. Inspect `python3 -B execute_reviewed.py --status` until CREATE_COMPLETE for all 14. Confirm the expected email subscription. If incomplete inspect [London CloudFormation](https://eu-west-2.console.aws.amazon.com/cloudformation/home?region=eu-west-2) → mk-aws-stg-bootstrap → Events, or use the following command. Give only the affected logical ID and sanitised failure code. Retain policies can leave partial resources. Do not delete or retry automatically.

```bash
aws cloudformation describe-stack-events --stack-name mk-aws-stg-bootstrap --profile mk-bootstrap --region eu-west-2 --query 'StackEvents[?ResourceStatus==`CREATE_FAILED`].[LogicalResourceId,ResourceStatusReason]' --output json
```

After terminal status remove ONLY the temporary MatrixKeepBootstrapExecutor assignment from the staging account. Keep the operator assignment because its exact role ARN is trusted. End the temporary session. Do not send tokens, state, binary plans or full event logs.

## Later registry review

The 14-resource approval applies only to the unchanged bootstrap at commit 320ead2da48cb87c956cc8d62e4cbc03083bfb4e. Keep that checkout for the executor. No Terraform apply, ECR push, production or application rollout is included.

Once the owner status has been received and reconciled, use the independently reviewed follow-up commit in a clean worktree with Terraform 1.12.2, AWS CLI v2 and Python 3.9+. Never upload state, credentials or a binary plan. Only the first, empty-state preview may run lock-free. Exclude concurrent work on the backend. The script checks for existing keys before and after planning, which cannot prevent a race. Replan with locking and separately approved write permissions before any apply.

From deploy/aws in that reviewed checkout, run only after bootstrap verification and with an active mk-preview session.

```bash
python3 -B first_plan.py ~/mk-bootstrap-status.json REVIEWED_FOLLOW_UP_SHA
```

The command checks exactly 14 completed logical resources in the supplied status. That file does not attest to a live AWS identity. The script separately checks the specific federated operator via STS, requests a temporary session for the read-only deploy role, checks its account and ARN, and uses the locked provider version. It requests only the registry target. It rejects non-empty state, unexpected changes and missing image scanning. It discards the local review plan after printing a sanitised checksum and repository list. If role assumption or backend reads are denied, stop and review the specific failure. Never modify the discovery policy or bypass the boundary to make this work.

## Pilot costs

Use python3 pilot_cost.py for calendar-specific scenarios. Earlier 730-hour calculations are for comparison only. The Terraform precondition uses 744 standing hours, the 320-minute service window through the secondary stop and a minimum of one billed minute per individual worker invocation. The estimate is a lower bound for task duration. It cannot cap runtime or actual expenditure. It does not include tax or external AI costs. Do not enable API-dependent workers while the signed internal callback path and overnight service availability remain unresolved. All five schedules and both application services start disabled.

## After bootstrap • 16 December 2026

The terminal screenshot shows all 14 expected resources and stack CREATE_COMPLETE. It does not establish current drift, SNS confirmation or temporary assignment removal. Do not rerun the bootstrap. GitHub environments 30930926226, 30930926211 and 30930926167 now require metrixkeepai, prevent self-review, disallow administrator bypass and permit only feature/aws-staging-native with zero tags. A different authorised actor must initiate a protected job for the owner to approve it. No additional identity has been granted access.

Run bash owner-plan.sh REVIEWED_FOLLOW_UP_SHA on the operator Mac with the existing mk-preview SSO login. This uses a temporary, SHA-256 verified Terraform 1.12.2. The local status, live stack template and parameters must match. The role must be the exact operator and the temporary deploy session must pass STS. The script checks the staging state prefix and each of the ten names for collisions. A read failure cannot be treated as absence. Only the reviewed backend block is removed in a temporary copy, avoiding initialisation writes to S3. The real AWS provider plan uses temporary local state and is discarded. Only the sanitised report is retained. No apply is available. A later separately approved locked plan must use the original S3 backend and be reviewed again before apply. Template verification is not live IAM or bucket drift inspection.

Keep all three PendingReview denies intact. The registry creation gate requires only the ten reviewed ECR names and independently approved state locking and creation rights. It does not require GitHub publishing, migration or release activation. After registry verification, prepare a separate reviewed CloudFormation update removing only PublishRole's PendingReview denial, retaining its existing publisher policy and exact subject. Require the owner to review the update and the image source SHA before execution. Do not activate MigrateRole or ReleaseRole in that phase. Avoid unmanaged inline IAM edits. Keep the denies if no independent workflow initiator is available.

## Registry failure handling

Run the reviewed owner-plan.sh from deploy/aws on macOS. The script keeps the existing mk-preview login separate from the 900-second deploy session. It uses a short private temporary directory and a clean Terraform HOME. It never applies or uploads a plan. A successful review writes ~/mk-registry-review-COMMIT.json. A failed planning subprocess exits nonzero and writes ~/mk-registry-diagnostic-COMMIT.json. Use only the file identified by the current invocation. Git, platform and download checks can stop earlier with a terminal error.

The diagnostic contains an allowlisted classification, stage, error codes, operation names and a source line when available. It omits raw errors, snippets, state, binary plans, tokens and session ARNs. Do not enable TF_LOG, shell tracing or AWS debug output. A permission failure is not approval to widen a policy. The offline integration uses a synthetic identity on loopback and the locked AWS provider to exercise both the exact ten-create plan and deployment-role rejection. This is independent of a live AWS plan.
