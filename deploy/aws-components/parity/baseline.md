# MatrixKeep staging parity evidence, 17 December 2026

## Accepted web release

GitHub job 149515161532 records canonical acceptance at 2026-12-10T21:17:17Z with 100% traffic for matrixkeep-staging-web-00257-raz. The build and preview job 149507940271 and the staging snapshot dated 15 December agree on the artifact. The source was c549a2f0bc2030fd2af166a150dc56aaf5ccdce9. The promotion commit was 0328b3783dc6d57e36b4823adc367cf124b38737.

- [Build and preview](https://github.com/metrixkeepai/homehive-ai-hub/actions/runs/48645894712/job/149507940271)
- Canonical acceptance job 149515161532 at [promotion commit](https://github.com/metrixkeepai/homehive-ai-hub/commit/0328b3783dc6d57e36b4823adc367cf124b38737)
- OCI index SHA-256 is 74e1b4e4f65e8a91f5495e0e9d652939649c724d69043b749daf57c20629d277.
- Serving image SHA-256 is 493855f98cb314402172c9cb76a985e4f7e88ce9cf8a8fb582044ae86d498a8d.

## Source reconciliation

The [AWS comparison](https://github.com/metrixkeepai/homehive-ai-hub/compare/c549a2f0bc2030fd2af166a150dc56aaf5ccdce9...a07f4718cbf4453f125ee4d89ac8a419647ceb8f) shows the accepted source as an ancestor with 67 subsequent commits and no divergence. All 119 changed paths were under deploy/aws*, .github/workflows/aws* or docs/aws-migration. Runtime overlays, deployment flags, database contents, background tasks, secrets and integrations still require independent AWS acceptance.

1. The [promotion diff](https://github.com/metrixkeepai/homehive-ai-hub/compare/c549a2f0bc2030fd2af166a150dc56aaf5ccdce9...0328b3783dc6d57e36b4823adc367cf124b38737) updates only deploy/spend-staging.sh to bind a GCP promotion to the prior revision, source and validation runs. Leave this GCP-specific script untouched.
2. The [subsequent comparison](https://github.com/metrixkeepai/homehive-ai-hub/compare/0328b3783dc6d57e36b4823adc367cf124b38737...dea818a1520b100c32e6ed6998616a41ab4b9656) changes only scripts/nango/readiness.mjs. It adds OpenAI daily cost and completion usage reconciliation. [Hardening passed](https://github.com/metrixkeepai/homehive-ai-hub/actions/runs/48649828690). This is a QA change. Retain daily provider reconciliation in AWS acceptance using only AWS staging data and an isolated authorised project. Compare UTC day, currency, completion usage and recorded job totals. Never run the GCP readiness script against production connections or use an organisation-wide ledger as a substitute for staging evidence.
3. The four tracked open PR heads matched the 15 December snapshot at inspection. PRs 5, 19, 27 and 28 remained open. No later web application change was identified on the tracked staging branch. No live GCP query was made in this review.

## Read-only freshness check before sign-off

Run only in an existing authorised GCP Cloud Shell. The block prints only traffic and digest evidence. A mismatch requires new deployment and acceptance evidence before changing the baseline. A match verifies only web traffic and image identity.

```bash
(
  set -euo pipefail
  args=(--project=matrixkeep-staging --region=europe-west2)
  revision=matrixkeep-staging-web-00257-raz
  expected=europe-west2-docker.pkg.dev/matrixkeep-staging/spend-stream/web@sha256:493855f98cb314402172c9cb76a985e4f7e88ce9cf8a8fb582044ae86d498a8d
  date -u
  gcloud run services describe matrixkeep-staging-web "${args[@]}" --format='json(status.traffic)' |
    python3 -c 'import json,sys
rows=[(x.get("revisionName"),x.get("percent")) for x in json.load(sys.stdin)["status"]["traffic"] if x.get("percent",0)>0]
print(rows)
if rows != [(sys.argv[1],100)]: sys.exit("Traffic changed")' "$revision"
  digest=$(gcloud run revisions describe "$revision" "${args[@]}" --format='value(status.imageDigest)')
  printf '%s\n' "$digest"
  test "$digest" = "$expected"
)
```
