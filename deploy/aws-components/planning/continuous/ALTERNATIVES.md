# Continuous operation under $72.57

**No validated fit with the reviewed design.** Keep the approved budget gate. At 31 days even two minimum-size Fargate tasks behind the required ALB exceed it. Neither direct-ingress alternative below is approved. No additional resources are created by this analysis.

Run `python3 -B alternatives.py` here for all 15 combinations and `python3 -B alternatives.py 2` to test $2 of incremental charges. Run `python3 -B -m unittest test_alternatives.py` for the arithmetic checks. Reuses [the existing model](../CONTINUOUS-COST.md), including private RDS, S3, workers, mail, logging and AI. All images remain AMD64. Figures below are combined USD before tax. Every pair shows ordinary month / certificate issuance or renewal month.

| Architecture | Light | Pilot | Full |
|---|---:|---:|---:|
| Reviewed task sizes, ALB | 117.13 / 117.13 | 123.88 / 123.88 | 158.65 / 158.65 |
| 0.25 vCPU and 512 MiB each, ALB | 83.55 / 83.55 | 90.29 / 90.29 | 125.07 / 125.07 |
| Direct Fargate, 0.25 vCPU and 1 GiB each | 61.47 / 61.47 | 67.84 / 67.84 | 100.12 / 100.12 |
| Direct Fargate, 0.25 vCPU and 512 MiB each | 57.67 / 57.67 | 64.04 / 64.04 | 96.32 / 96.32 |
| Single ECS EC2 t3a.medium, direct | 67.23 / 67.23 | 73.60 / 73.60 | 105.88 / 105.88 |

## Choices and limits

1. Retain ALB and request revised pricing only after a real plan. The pilot floor costs $90.29 before reserve and leaves only 512 MiB for four essential web containers. First benchmark half-CPU web with original memory at $106.56 pilot. No size is cleared without load, restart and overnight evidence.
2. If the ceiling is fixed, the most credible low-volume experiment is two direct Fargate tasks at 1 GiB each. The pilot leaves $4.73 before unpriced items. A 10% increase reaches $74.62, exceeding approval by $2.05. The 512 MiB pilot leaves $8.53, with no evidence four web containers fit. No full-load case fits.
3. For direct ingress, replace the ALB listener with hardened HTTPS inside the gateway, preserve host/path restrictions and trusted forwarding, use private storage discovery and permit only gateway-to-storage traffic. Task replacement changes the public address. Require automated health-gated DNS updates, stale-address cleanup, rolling overlap, credential isolation, certificate rotation, failure simulation and rollback. Existing ALB security groups and task secrets cannot be reused unchanged. A public task with static DNS would be unsafe. Do not make this change without design review.
4. The EC2 option needs a static public IPv4 address, host patching, disk and CPU-credit monitoring and additional isolation of task roles and metadata. Single-host replacement interrupts service. Keeping the two service tasks at 3 GiB total leaves little host headroom. The shared host cannot reproduce Fargate isolation by default. No paid commitment or Spot interruption assumptions are used.

## Rate checks and uncertainties

Direct cases deduct the ALB and two addresses. They add a provisional $1.50 monthly for DNS automation, private discovery, TLS key storage and monitoring. [ACM pricing](https://aws.amazon.com/certificate-manager/pricing/) on 17 December 2026 shows no issuance fee for exportable public certificates. Include export calls beyond the account allowance in extra. Test certificate rotation and DNS recovery before relying on this path. Reprice [discovery](https://aws.amazon.com/cloud-map/pricing/) and validate [task networking](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/fargate-task-networking.html). The EC2 comparison assumes [London t3a.medium](https://www.doit.com/compute/compute/aws/eu-west-2/t3a.medium) at $0.0425/h, $0.005/h for IPv4 and [30 GiB gp3](https://aws-pricing.com/eu-west-2.html) at $0.0928/GiB. These are planning inputs pending official SKU verification. Burst credit overage, added infrastructure security services, extra third-party contracts, deployment overlap and additional AI are unresolved. The 10% reserve is a sensitivity only. No single comparison grants publication, spend or deployment approval.
