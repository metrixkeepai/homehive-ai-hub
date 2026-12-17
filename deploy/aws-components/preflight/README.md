# MatrixKeep AWS read-only preflight

Use only after the reviewed commit has been fetched into the existing Mac checkout. From its root, export REVIEWED_SHA as the full reviewed commit hash. Do not use an unreviewed branch tip.

```bash
(
  set -eu
  umask 077
  : "${REVIEWED_SHA:?full reviewed commit required}"
  test "$(git rev-parse HEAD)" = "$REVIEWED_SHA"
  test -z "$(git status --porcelain -- deploy)"
  python3 -IB deploy/aws-components/preflight/aws_readiness.py "$REVIEWED_SHA"
)
```

The existing mk-preview SSO profile reads the bootstrap stack. Its temporary 900-second deploy session is further restricted to read actions on staging state, ECR, EC2 and RDS. The script compares the remote ECR-only state against the exact ten expected repositories and reads their current configuration. It also checks the stack template and pending changes, VPC name collision, London zone count and PostgreSQL 17 catalogue. State is read into a private temporary directory that is removed on exit. Share only the printed summary.

This is a point-in-time observation. It neither takes nor overrides a lock. Stop if the state, lock or stack changed. No Terraform plan, IAM changes, publication or approval result from this check. Later full planning requires the native S3 backend lock, ten verified published digests, trusted London certificate and all other staging inputs. Existing access may have expired. If denied, retain the stopped stage and do not expand privileges or rerun deployment commands.
