# Inactive staging sweep producer

This handler is separate from the existing SQS consumer. There is no active
schedule or execution authority. Keep both legacy worker timers and new
mappings disabled during review.

For a future approved deployment, package producer.py and the reviewed
deploy/aws/queue_dispatch.py together with a locked and scanned Linux
psycopg runtime and AWS SDK. Include the verified London RDS CA bundle at
/opt/rds/eu-west-2-bundle.pem. Bind producer.handler to the mk-aws-stg-sweep
live Lambda alias in London, account 093466102726. Budget a 45-second timeout.
Use dedicated private RDS access and reviewed network paths to Secrets
Manager, SQS and ECS. Model the cost of those paths before provisioning.

The distinct sweep execution role needs read access to the exact staging
dispatch secret, DescribeServices on the staging web service, SendMessage on
the two staging wake FIFOs and scoped logging and Lambda VPC permissions.
No RunTask, PassRole or database writes. Set AWS_DB_HOST from the staging RDS
address, DISPATCH_SECRET_ARN from /mk-aws-stg/dispatch (JSON password field)
and WEB_TASK to the deployed immutable web task revision ARN.

Restrict the invoking scheduler role to the exact alias. Use the
mk-aws-stg-sweep schedule in the mk-aws-stg group, UTC cron(0/5 * * * ? *),
no flexible window and no automatic retries at Scheduler or Lambda async
delivery. Use this Scheduler input.

```json
{"schedule":"<aws.scheduler.schedule-arn>","time":"<aws.scheduler.scheduled-time>"}
```

Only after separate approval, verified independent worker ingress and
confirmed disabled legacy timers set SWEEP_APPROVED, INTERNAL_API_READY
and LEGACY_TIMERS_DISABLED to true in a reviewed version. These assertions
do not replace live checks. An ECS rollout check cannot prove HTTPS health.
The current limited pilot hours and tester-only ingress still block overnight
connector acceptance. Keep activation blocked until the route and operating
hours pass real tests with an approved cost model.

Monitor missing sweeps, function errors, queue age, failed tasks, DLQ depth
and database backlog separately. A producer error can follow a successful
mail wakeup. Do not replay uncertain writes manually. A future scheduled
sweep rechecks outstanding work. Verify end-to-end delivery and idempotency
in staging before any certification.
