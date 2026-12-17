# Restricted publishing window review

Staging account 093466102726 in eu-west-2 only. No approval has been granted. This is an inspection packet, with no token generation, registry login, image upload, DNS or Terraform operation.

## Before requesting a window

1. Verify encrypted archive and signed review evidence against the pinned build, ten config and manifest digests, ten inventories and fresh scanner outputs. Preserve the original failures. Any changed release byte reopens review. Keep the owner's private decryption key outside CI.
2. Verify the live OIDC subject from GitHub configuration against the trust in the original bootstrap. Require the protected environment matrixkeep-aws-staging, branch feature/aws-staging-native, reviewed workflow SHA, no forks, restricted reviewers and no self-approval. Stop on mismatch. A repository ID alone cannot verify environment settings.
3. Confirm all ten tags remain unused or, for a partial attempt, reconcile each prior receipt. Preserve existing records and stop on conflicts. Verify all repository security flags, the approved application configuration, and the exact identity of the protected uploader. No release OIDC authority was available to the offline validation job.
4. In an isolated trusted checkout, from deploy/aws run the offline permission review only after a UTC start has been chosen.

```sh
umask 077
python3 -B publish_review.py "$START_UTC" > "$PRIVATE_DIRECTORY/publish-preview.json"
```

Use a new private directory and a second-aligned UTC timestamp such as YYYY-MM-DDTHH:MM:SSZ. Review the resulting template offline. Require an update change set with just PublishRole Policies modified in place. Reject replacement, trust changes, boundary changes or additional permissions. Scope the 30-minute allowance to ecr:GetAuthorizationToken and the exact ten ARNs for BatchCheckLayerAvailability, InitiateLayerUpload, UploadLayerPart, CompleteLayerUpload, PutImage, DescribeImages, DescribeImageScanFindings, DescribeRepositories and ListTagsForResource. No delete, repository creation, Terraform, ECS, Secrets Manager or other AWS operations.

## Execution only after explicit approval

Keep the restoration operator available independently of the publisher. Retain the verified original bootstrap template and review the restoration path first. Within the approved time window check the actual assumed-role ARN for mk-aws-stg-publish, account, region, token subject and UTC time. Publish the verified raw manifests and their referenced bytes without conversion. Tag only with the full approved source revision. Capture registry receipts and require the same immutable digests and complete ECR scan reports. Fail closed on missing scans, unsupported scanning, high or critical findings or partial results. Do not repeat an uncertain operation.

On any outcome immediately stop transfers, remove local registry session material, restore the original PublishRole policies using a separately checked in-place update of that role alone, and confirm the original PendingReview explicit deny, role trust and template hash. Expiry alone does not prove restoration. Reconcile CloudFormation status and change sets before any retry. Preserve image receipts even on failed validation. Do not deploy a partial set.
