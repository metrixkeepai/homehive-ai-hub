# MatrixKeep staging • 24/7 London cost review

**Decision blocked.** Even with zero worker launches, two continuously running application tasks including their IPv4 addresses cost $62.15 over 744 hours. The load balancer and two more addresses add $27.13 before usage charges. Together they exceed the approved $72.57 before database, storage, AI or workers. The $90 AWS alert would also fire in all three scenarios.

Source baseline `e30de8b843bdcd11f80b03874a086cc4ff84eb25` in `deploy/aws`. Run from this planning directory using Python 3.

```sh
python3 -B -m unittest -v test_continuous_cost.py
python3 -B continuous_cost.py --days 31 --extra-monthly 0
```

## Three workload scenarios

USD, before tax, 31 days. Each supports the same intended feature set. No measured traffic is available. Light is the lowest usage case modeled on the existing architecture. Full exercises every scheduled worker slot. None provides redundant application replicas or database failover.

| Case | AWS incl. mail proxy | AI | Combined | Above limit | With 10% reserve |
|---|---:|---:|---:|---:|---:|
| Light | 113.91 | 3.22 | 117.13 | 44.56 | 128.84 |
| Pilot | 120.66 | 3.22 | 123.88 | 51.31 | 136.26 |
| Full | 155.43 | 3.22 | 158.65 | 86.08 | 174.52 |

**Recommendation** Start sizing with the pilot rows and reserve capacity for actual demand. Obtain a separate budget decision before enabling any continuous service. A $136.26 pilot envelope would cover the stated pilot assumptions with 10% contingency but cannot guarantee full throughput. The $174.52 stress envelope also excludes unknown third-party charges. Reprice both with the reviewed deployment plan before approval.

- Keep one Linux AMD64 web task at 1 vCPU / 2 GiB for gateway, web, GoTrue and PostgREST. Keep one storage task at 0.25 vCPU / 1 GiB for files and Storage API. Keep burst tasks at 0.25 vCPU / 1 GiB. Trial smaller sizes only after startup, peak-memory and latency checks.
- Keep PostgreSQL 17 on a private single-AZ db.t4g.micro with 20 GiB encrypted gp3 and seven days of backups for staging. Verify connection ceilings, free memory, CPU credit use and restore time. Increase size only with new pricing and approval.
- Include two public ALB addresses and one public IP per running task, no NAT gateway. Require ALB-only ingress, private database paths and overnight connectivity evidence. Reprice extra IPs, endpoints or NAT if the reviewed topology changes.
- Preserve all UTC jobs. The 15-minute job, daily retention and twice-monthly review require 3,009 launches. Mail and connector are event-driven with 1/1, 24/48 or 288/288 daily launches including retries. Assume 60/90/180 billed seconds respectively from pull to exit. Full represents five-minute activity without double-counting a parallel timer. Do not throttle required delivery to match those assumptions.
- Model FIFO including idle polls and dead letters, one dispatcher and small scheduler allowance. Confirm actual wake counts, queue age, delivery latency, retries and overnight deduplication. Record usage separately for each family and replace assumptions with measured costs.

## Pricing checks required before release

The program exposes all multipliers, workload quantities and line items. It inherits hourly compute, RDS, gp3, ALB, LCU and address quotes from `pilot_cost.tf`. Other unit amounts are provisional planning inputs. No current London price export or billing evidence was available. Validate the on-demand SKUs using the [AWS bulk price lists](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-the-aws-price-list-bulk-api.html) for eu-west-2.

- [Fargate](https://aws.amazon.com/fargate/pricing/), [public IPv4](https://aws.amazon.com/vpc/pricing/), [load balancing](https://aws.amazon.com/elasticloadbalancing/pricing/) and [PostgreSQL](https://aws.amazon.com/rds/postgresql/pricing/) cover the base. Use actual hourly LCU maxima, transfer and database surplus credits in reconciliation.
- [Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/) covers eight task secrets plus the RDS master secret. Include task startup API reads, rotation and redeployment. [SQS](https://aws.amazon.com/sqs/pricing/) includes receive, delete and visibility operations. Validate [Lambda](https://aws.amazon.com/lambda/pricing/) duration and scheduler counts.
- Check [S3](https://aws.amazon.com/s3/pricing/) versions and requests, [ECR](https://aws.amazon.com/ecr/pricing/) retained layers, [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/) 14-day logs and alarms, DNS and [SES](https://aws.amazon.com/ses/pricing/) equivalent outbound delivery. Assume standard managed public ALB certificate, no paid private CA.
- Use incremental contract charges for Nango, Google/Microsoft integrations, SMTP above proxy, CI minutes, extra image scanning, additional OpenAI speech/realtime or Bedrock above $3.22 and any paid services in `--extra-monthly`. No incremental fees for those items were evidenced. Zero is an unresolved assumption. Stripe sandbox only. Include deployment overlap, migration runs and restore drills separately if material.

**Deployment gate** The source snapshot sets desired counts to zero with pilot clock overrides and rejects some unattended jobs. This analysis does not change those controls or prove 24/7 uptime. A separately reviewed continuous mode must account for full service hours in Terraform, remove conflicting stop schedules in that mode, avoid duplicate producers, and validate routing, health, alarms and rollback before activation.
