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

Use Terraform 1.12.2 and the verified mk-aws-stg-deploy session with no concurrent writers, only after successful bootstrap. The first registry-only preview does not require an ACM ARN or fake image digests. The deployment boundary is read-only, with no state lock writes. Use lock-free planning only on the confirmed empty backend. If state exists, stop. Run from this directory on a clean reviewed commit. Keep the plan in a new private directory outside Git. Supply no ambient TF_VAR or TF_CLI_ARGS overrides.

```bash
set -eu
umask 077
export AWS_REGION=eu-west-2 AWS_DEFAULT_REGION=eu-west-2
bash verify-target.sh deploy
terraform init -input=false -lockfile=readonly
existing=$(aws s3api list-objects-v2 --bucket mk-aws-stg-state-093466102726-eu-west-2 --prefix matrixkeep/aws-staging/ --region eu-west-2 --query 'length(Contents || `[]`)' --output text)
test "$existing" = 0 || exit 1
bash verify-target.sh deploy
private=$(mktemp -d)
terraform plan -input=false -lock=false -target=aws_ecr_repository.component -var=alarm_topic=arn:aws:sns:eu-west-2:093466102726:mk-aws-stg-alerts -out="$private/registry.tfplan"
python3 -B registry_review.py "$private/registry.tfplan"
```

This read-only preview is for review only. Replan under the final authorised access with state locking before a separate apply decision. No paid service activation is included. Full infrastructure planning requires issued ACM, actual reviewed ECR digests and separate plan approval.
