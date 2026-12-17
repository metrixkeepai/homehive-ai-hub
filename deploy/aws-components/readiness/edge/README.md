# AWS-only ingress and bootstrap guard

From a clean trusted checkout, create a disposable Terraform source tree outside the checkout. The generator reads the existing tasks and plan reviewer, injects a single fixed-response listener rule ahead of both tester-only forwards, rejects privileged bootstrap configuration and overrides any baked-in bootstrap email on the recurring web task. The image and deployment root stay unchanged. This is an integration candidate for explicit review. Never apply from the disposable tree.

```sh
set -eu
work=$(mktemp -d)
python3 -B deploy/aws-components/readiness/edge/wire.py "$work/review"
cd "$work/review/deploy/aws-components/planning"
python3 -B -m unittest test_edge_review test_review_plan
cd ../../aws
terraform init -backend=false -input=false -lockfile=readonly
terraform validate
cd ../aws-components/readiness/edge
cp ../../../aws/.terraform.lock.hcl .
terraform init -backend=false -input=false -lockfile=readonly
terraform test
```

Retain both current tester /32 forwarding rules and the default deny. The new rule returns 404 for X-Finops-Tick on every public listener path. This does not enable third-party callback delivery. Before promotion prove internal processing has a private route or directly invokes the scheduled worker. Test valid, malformed, empty and repeated headers, case variants, both signature verifiers and retry deduplication on the deployed revision. Confirm priority one is bound to the actual approved HTTPS listener. Do not add an unrestricted forwarding rule.

The candidate rejects any SUPER_ADMIN_ setting in web secrets or ordinary config, then forces SUPER_ADMIN_EMAIL to empty and SUPER_ADMIN_RESET_PASSWORD to false. In privileged receipts, bootstrapEnvNames records active inputs only. Verify those two inert overrides separately in the actual task definition and verify suspension persists across restart. No role is created. Retain a separately approved one-time privileged enrolment procedure.

Before integrating into the deployment root, inspect the generated tasks.tf and review_plan.py differences. Regenerate the full plan and reprice the extra listener evaluation. The new inventory permits one additional fixed-response rule only. If the bootstrap guard or header block fails, keep application activation off, preserve the tester restriction and quarantine the revision.
