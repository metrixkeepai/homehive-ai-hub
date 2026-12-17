# Continuous service sizing experiment

This standalone Terraform 1.12.2 directory has no AWS providers, deployment resources or remote state. Leave it outside the staging root. Enabling the scenario produces review data only. For the workload definitions, uncertain rates, exclusions and additional charges see [the 31-day model](../CONTINUOUS-COST.md).

Run here in a clean checkout.

```sh
python3 -B check_sizing.py
python3 -B -m unittest -v test_health.py
terraform init -backend=false -input=false
terraform validate
terraform test
terraform plan -input=false -var=continuous=true
```

The scenario rejects a competing pilot clock or duplicate mail/connector timer. It assumes a single FIFO dispatch path for each of mail and connector, tick every 15 minutes, daily retention at 02:17 UTC and review at 09:00 UTC on the 1st and 15th. Verify actual schedule targets and enabled states separately before any activation. Service desired counts must stay at one throughout the UTC day.

| Web vCPU / MiB | Storage vCPU / MiB | Savings vs original light | Light USD | Pilot USD | Full USD |
|---|---|---:|---:|---:|---:|
| 1 / 2048 | 0.25 / 1024 | 0 | 117.13 | 123.88 | 158.65 |
| 0.5 / 2048 | 0.25 / 1024 | 17.32 | 99.81 | 106.56 | 141.33 |
| 0.5 / 1024 | 0.25 / 1024 | 21.12 | 96.01 | 102.75 | 137.53 |
| 0.25 / 512 | 0.25 / 512 | 33.58 | 83.55 | 90.29 | 125.07 |

All [Linux Fargate sizes](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/fargate-tasks-services.html) here retain both services. The mathematical floor exceeds $72.57 even under light use. Capacity remains unproven. Keep workers unchanged. After explicit cost and deployment approval, compare original sizing with half_cpu first to preserve memory for four essential web containers. Keep each candidate on identical digests and inputs. Test cold starts, peak login and JWT refresh, storage transfers, speech capture, connector bursts and overnight scheduling. Compare p95 and p99 to the accepted baseline. If health deteriorates restore the reviewed prior task revisions and verify readiness again.

## Evidence after approval

For each size, export one complete UTC day of one-minute ECS service CPU and memory maxima, minimum ALB healthy targets per target group, ECS restart counts and HTTP 5xx counts. Reconcile target and load balancer errors with logs. Preserve original evidence and task revision IDs. A missing metric needs independent evidence before recording a zero. The CSV header is

```csv
account,region,service,size,minute_utc,cpu_max_pct,memory_max_pct,healthy_targets_min,restarts,http_5xx
```

Use web and storage as service labels, UTC timestamps like 2026-12-01T00:00Z and the sizing key from rates.json. Run `python3 -B check_health.py "$CSV" "$UTC_DAY" half_cpu` with UTC_DAY in YYYY-MM-DD format. Proposed conservative review triggers are CPU at least 90%, memory at least 85%, zero healthy targets, any restarts or 5xx. This screen cannot establish telemetry authenticity, feature parity or uptime on its own.
