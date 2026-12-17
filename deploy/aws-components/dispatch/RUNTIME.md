# Dormant dispatcher review

The root does not set runtime. Packaging and mock plans need no AWS session.
Run `python3 package.py` from this directory before testing or planning with
runtime set. Review the exact handler and ZIP SHA-256 in runtime.tftest.hcl
whenever the source changes. Reproduce the ZIP from that commit at apply
time and verify its hash independently against the saved plan. Lambda
provides boto3 and botocore. These managed components require verification
in the staging runtime.

For a separately reviewed root change, keep dispatch_alias null and add
this input inside the existing dispatch module call. Bind approved_dispatch_sha256
to the independently reviewed artifact hash, never a dynamic local hash.

```hcl
runtime = {
  sha256         = var.approved_dispatch_sha256
  subnets        = slice(aws_subnet.zone[*].id, 0, 2)
  mail_sg        = aws_security_group.sg["mail"].id
  connector_sg   = aws_security_group.sg["jobs"].id
  mail_task      = aws_ecs_task_definition.task["mail"].arn
  connector_task = aws_ecs_task_definition.task["connector"].arn
}
```

Review the plan inventory and narrowly scoped provisioning authority for
the new log group, IAM ceiling, role, inline policy, Lambda, alias and two
mappings. No current deployment permissions change here. Check alias version
and AWS CodeSha256, the two exact task revisions and ECS pass-role ARNs.
Verify DLQ alerts, the separate read-only due-work producer, private API
routing overnight, and task completion through actual database processing.
A successful RunTask response only acknowledges scheduling.

Both triggers and both code gates remain off. Before a separate activation
review, exclude duplicate legacy timers for mail and connector, verify
SQS retries and redrive in staging, and measure cost and dispatch latency.
For rollback disable mappings before restoring an approved alias version.
Inspect unfinished task claims and queued slots before resuming a single
producer. Preserve the queues and avoid replaying uncertain deliveries.
