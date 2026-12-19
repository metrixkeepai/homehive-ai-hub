# London staging review for release 50335977929

Use this branch for review only. The existing ECR repositories must remain ten immutable no-ops. A signed publication receipt, independent scan reconciliation and restoration of temporary IAM permissions precede the first live plan. Preserve the provider lock, native state lock and staging identity checks in README.md.

| Phase | Web and storage | Schedules | Access |
|---|---|---|---|
| off | Existing defaults | Existing pilot rules | Existing tester rule |
| prepare | Zero | Disabled | Private ALB and VPC-only zone for aws-staging.matrixkeep.com, public tester /32 |
| serve | One of each | Disabled | Same routes after migration, sandbox billing disabled |
| accept | One of each | Five UTC schedules, no pilot stops | Adds two header-filtered POST callbacks and sandbox processing |

Approval B requires an independently reviewed saved plan. For prepare, expect 129 creates and 10 unchanged ECR repositories. Check the private zone association and ALB security groups, ACM issuance, alarm subscription, real tester /32, staging secret references and absence of production inputs. A plan that changes this inventory needs review. The initial checker deliberately rejects activation. Review each subsequent saved delta against the preceding state, keeping the worker schedules off until DNS, TLS, private connectivity and synthetic migration checks pass. Approval C precedes public DNS changes. Do not use the private zone for public validation records.

The proposed web task uses 0.5 vCPU and 2 GiB. Benchmark it under concurrent speech and login before acceptance. Storage remains at 0.25 vCPU and 1 GiB. The cost estimate starts with the pilot workload in CONTINUOUS-COST.md, removes the 1.2 million FIFO requests because dispatch mappings stay at zero, and charges for 20,865 scheduled launches, an internal ALB, private DNS and additional secret reads. At 90 billed seconds per launch the indicative monthly total is $135.81 before reserve or $149.39 with 10% reserve. Include current London rates, actual AI, transfer, tax where applicable, overlap, optional services and measured task duration in reviewed_monthly_usd. A higher independent estimate wins. The estimate cannot cap actual usage.

Verify signed sandbox Stripe and Nango development callbacks, tampering, duplicate delivery and cross-tenant rejection. Header presence only selects a route. Check the public X-Finops-Tick block, private API resolution from jobs, health of all four target groups and the absence of recurring Super Admin bootstrap permissions. Retain application acceptance evidence separately.
