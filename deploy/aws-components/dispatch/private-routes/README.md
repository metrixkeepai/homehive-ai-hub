# Private API candidate for separate pricing and approval

This detached module is absent from the deployment root. Do not apply it
standalone. A second internal ALB and a private zone cost extra. At the
existing planning rate of $0.02646 per ALB hour, 744 hours adds $19.69
before capacity, DNS, transfer and monitoring. This exceeds the pilot
headroom and requires explicit approval. No image changes are proposed.

In a disposable review checkout, from this directory run:

```sh
cp ../../../aws/.terraform.lock.hcl .
terraform init -input=false -backend=false -lockfile=readonly
terraform validate
terraform test
```

For a separate reviewed change, bind routing to aws_vpc.this.id, the first
two aws_subnet.zone IDs in distinct AZs, aws_security_group.sg["app"].id
and the approved London certificate covering aws-staging.matrixkeep.com.
Keep dns_cutover false. Add a second ECS load_balancer block per existing
web and storage service using targets[each.key], container gateway or
files respectively on 8081. Retain the existing public target attachments
and tester-only rules. Add client_sg alongside app for web. Use client_sg
instead of jobs for the API-only connector revision in both the dispatcher
and the scheduled connector review. It retains HTTPS egress but has no
direct DB path. Never attach this group to unrelated tasks.

Confirm the approved image digests actually call the canonical hostname,
inventory every in-VPC caller, and verify both targets overnight. Probe TLS
with canonical SNI and Host against the internal ALB using a temporary
client-side resolver override inside the VPC before DNS approval. Require
valid auth refresh, tenant-scoped RPC and file reads and denied anonymous or
cross-tenant requests. Check signed URLs, streaming, upload size and invalid
paths. Public tester restrictions stay unchanged. TLS terminates at the
internal ALB and the gateway hop is HTTP as in the existing target groups.
Review that trust boundary explicitly before routing confidential traffic.

The private zone shadows the hostname and descendants for the entire
staging VPC. Confirm no existing zone conflict, missing record types or
dependencies on other routes before cutover. Other paths return 404.
Registering the zone precedes its alias and can briefly cause NXDOMAIN.
Keep jobs paused until resolver propagation and direct task tests pass.
On rollback quiesce producers, remove the private DNS association via the
reviewed rollback plan, verify DNS recovery, then detach extra targets and
security groups before removing private resources. The public tester route
cannot replace worker access. Keep workers paused until connectivity is
restored. Never redirect to hosted Supabase or another environment.
