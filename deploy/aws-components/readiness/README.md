# MatrixKeep AWS staging readiness

Source audit at e30de8b843bdcd11f80b03874a086cc4ff84eb25. All controls below still need live evidence.

## Before planning

The dedicated hostname is `aws-staging.matrixkeep.com`. No public endpoint is asserted. In member 093466102726, London, review [ACM](https://eu-west-2.console.aws.amazon.com/acm/home?region=eu-west-2#/certificates/list). Terraform consumes a certificate ARN. It cannot complete issuance or DNS validation from that input alone. If absent, include a separate staging certificate and validation-record action in the approval packet before provisioning. Use only the ACM-supplied validation CNAME, check name collisions and keep it for renewal. Do not change apex, wildcard, www, GCP or production records. Reserve the staging label and preserve its original record set. The application CNAME is a later step after approval, provisioning, private migration and both healthy target groups.

## Routing blockers

- In foundation.tf, the ALB security group accepts public TCP 443. In tasks.tf, both forwarding rules require the staging Host and tester /32. The default action returns 404. Default TEST-NET is unusable. Retain restricted ingress. Public-origin calls from ECS web and connector clients, signed provider webhooks and overnight processing require separately reviewed routes. Do not widen the tester CIDR. Verify signed, replay-safe handlers on explicitly approved callback paths and internal API connectivity before enabling providers or timers.
- TLS terminates at the ALB. Target protocol is HTTP on 8081. No end-to-end TLS claim is justified. Resolve transport requirements before approval. HTTPS_VERIFIED=true is static configuration. Check certificate chain, SNI, exact host, health, identity flows and asset upload through the actual listener. Test denial from an unapproved origin. ECS starts at zero.
- Hosted-project references are guarded by the AWS overlay. Verify generated public config, token issuer, server-side URLs, mail links, recovery callbacks, signed storage links and browser requests against the independent host. Test rejected hosted JWTs. The gateway rejects /realtime/. Trace actual application use before sign-off and test Sera separately. No automatic fallback to hosted services.

## Offline checks

From this directory run `python3 -B -m unittest test_hostname test_contract`. Test fixtures have no live authority. After approval use `python3 -B hostname.py /private/path/evidence.json` with four fields obtained from reviewed metadata. Exclude credentials, Terraform state and secret payloads.

- expectedArn is the plan's approved certificate ARN.
- certificate is the inner ACM Certificate object with CertificateArn, DomainName, SubjectAlternativeNames, Status, Type, NotBefore and NotAfter in ISO 8601 UTC. Require a dedicated Amazon-issued certificate.
- alb is the single matching LoadBalancers entry with LoadBalancerArn, DNSName, Type, Scheme and State.
- record is the intended staging-only CNAME in ResourceRecordSet shape. A provider alias needs a separate review. Never convert a live alias to satisfy this checker.

This validates input consistency only. Independently verify listener attachment, authoritative DNS and HTTPS. Never use test fixtures as release receipts.

## Secrets and recovery

In [Secrets Manager](https://eu-west-2.console.aws.amazon.com/secretsmanager/listsecrets?region=eu-west-2) after approved provisioning, verify each /mk-aws-stg/ entry against local.settings in tasks.tf. Required groups are web, auth, rest, storage, mail, connector, migrate and tick. Populate via protected staging-only channels. Check JSON field names, current version IDs, ECS role scoping and task restart after rotation. Anonymous and service tokens need matching self-hosted signing material across Auth, REST, storage, connector and web. Keep service keys server-side. Check SMTP identities, sandbox billing, webhook signing secrets, OpenAI project and OAuth redirects independently. Verify each database principal, database name, member RDS hostname, CA and hostname validation. Forced TLS alone does not attest server identity.

Before migration, disable producers and drain workers. Record the last good task revisions, immutable digests, secret versions, DNS records and S3 object versions. Capture an encrypted snapshot and migration ledger. Confirm PostgreSQL 17, UTC, private subnets, TLS and seven-day retention. Restore only to an approved isolated private instance with a separate cost review. Validate ledger, ownership, extensions, grants, RLS, JWT, cross-tenant denials and storage metadata against staged objects. Measure RPO and RTO. For a failure stop writers, quarantine the affected data, restore known-compatible task, database and secret versions together and repeat acceptance before re-enabling writes. Preserve the original database and state. Revert only the staging record to its reviewed prior state. Never redirect to GCP or production.
