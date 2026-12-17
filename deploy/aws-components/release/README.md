# MatrixKeep candidate and published digest reconciliation

No command in this directory has network access requirements. The validator checks evidence consistency. An independent reviewer must authenticate the underlying workflow, signed attestations, actual scan coverage and AWS receipts. A local hash alone cannot establish who produced a file. Never allow a caller-supplied digest to stand in for approval.

## Before publishing

From the repository root set BUNDLE to a trusted extracted evidence directory and SOURCE_SHA to the full reviewed build commit. Run

```sh
python3 -B deploy/aws-components/release/release_manifest.py "$BUNDLE" "$SOURCE_SHA"
```

Each of the ten component directories directly under BUNDLE must contain the following files.

- manifest.json and config.json are the exact raw single-platform registry manifest and config bytes from the candidate OCI export. Preserve byte identity on push. Docker image IDs identify the config only.
- trivy.json must be the full vulnerability report including packages for that image config. sbom.cdx.json must be the corresponding CycloneDX inventory.
- rest also requires cabal.cdx.json and graph-osv.json from the identical build. The checks compare the full graph package set to the batch responses. Review linked system libraries separately.
- provenance.json is the authenticated in-toto Statement v1 payload from the isolated trusted builder. Use the ECR repository URI without a tag as its sole subject name and the manifest SHA-256 as its subject digest. Require SLSA provenance v1. predicate.buildDefinition.externalParameters must include source (HTTPS GitHub repository URL without .git), ref (full Git ref), revision and evidence. The evidence map contains the exact file names above except provenance.json and their sha256-prefixed digests. predicate.runDetails.metadata.invocationId must identify the GitHub Actions run URL. See the test fixture for field layout. Reject unsigned input before this step.

There is no exception handler. Blocking or unknown vulnerabilities require independent investigation. Previous summaries and partially assembled bundles cannot satisfy this contract. The output is review-only. Store the candidateHash in the separate protected owner approval record alongside the exact evidence, verified image architecture, integration results, commit and expiry.

## Approval A and post-publication

1. Verify protected environment matrixkeep-aws-staging, repository ID 1414320559, migration branch only, current revision, independent reviewer, self-review disabled and administrator bypass disabled. Verify OIDC audience and exact subject against deploy/aws/publish_review.py.
2. Review a fresh, reversible permission change covering only PublishRole for 30 minutes, as specified in publish_review.py. Preserve role trust and all other roles. Require explicit approval before activation. Do not open the window to troubleshoot a security failure.
3. After approved publication, use trusted ECR API evidence from the restricted publisher. The report uses the deploy/aws/publish_scans.py format. Include the matching DescribeRepositories record as repository for each row. Collect all scan findings, complete pagination, and retain ISO timestamps with timezone. Do not retry an uncertain upload. Restore the original PublishRole policies and verify PendingReview and unchanged trust immediately, including on failure. If asynchronous scans are pending, obtain an authorised read-only review separately instead of extending publish access.
4. Compare the independent approval digest and trusted complete report to the preserved candidate bytes.

```sh
python3 -B deploy/aws-components/release/release_manifest.py "$BUNDLE" "$SOURCE_SHA" --approved-hash "$APPROVED_HASH" --report "$REPORT"
```

This verifies the original publisher identity in the receipt. A different role needs separate identity validation and cannot impersonate that publisher. Keep the output under controlled review. It does not grant Terraform apply authority.

## Offline tests

```sh
(cd deploy/aws-components/release && python3 -B -m unittest -q test_release_manifest)
```

## Assemble local review evidence

In the hosted AWS validation job, after verifying all ten OCI layouts and collecting the REST graph results, run from the checkout root

```sh
python3 -B deploy/aws-components/release/assemble_review.py
```

This writes private, unsigned review materials under `$RUNNER_TEMP/mk-private-review` and requires an exact match to the independently recomputed OCI index. It does not upload images, attest to the trustworthiness of a runner, waive findings or grant publication. Preserve verified layouts privately within an authorised release job. If the layouts are discarded, a later build must reproduce the approved identities or undergo fresh review.
