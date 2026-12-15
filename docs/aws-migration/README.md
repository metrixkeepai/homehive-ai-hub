# MatrixKeep AWS staging discovery | 15 December 2026

**BLOCKED for baseline approval.** This branch contains discovery material only. No infrastructure or application changes. No production scope.

## Evidence

[Canonical acceptance job](https://github.com/metrixkeepai/homehive-ai-hub/actions/runs/48647950494/job/149515161532) reported 100% traffic at 21:17 UTC on 10 December. The final line and deploy/spend-staging.sh distinguish the deployment instruction from the web source.

| Field | Recorded value |
|---|---|
| Traffic revision | matrixkeep-staging-web-00257-raz |
| Web source | c549a2f0bc2030fd2af166a150dc56aaf5ccdce9 |
| Promotion commit | 0328b3783dc6d57e36b4823adc367cf124b38737 |
| Registry root | sha256:74e1b4e4f65e8a91f5495e0e9d652939649c724d69043b749daf57c20629d277 |
| Image reported by acceptance | sha256:493855f98cb314402172c9cb76a985e4f7e88ce9cf8a8fb582044ae86d498a8d |
| Main | cdde29ea2001b15c9f779d38180ccc4a6029e8ad |
| PR 27 and feature/yoosuf | dea818a1520b100c32e6ed6998616a41ab4b9656 |

The web source contains 120 commits beyond main. The two later commits change deploy/spend-staging.sh and scripts/nango/readiness.mjs. Preserve the latter's OpenAI cost reconciliation for review. The [push job](https://github.com/metrixkeepai/homehive-ai-hub/actions/runs/48649828690) succeeded. The [PR job](https://github.com/metrixkeepai/homehive-ai-hub/actions/runs/48649837759) failed installing browser dependencies. Repeat reconciliation and actual FOCUS Parquet delivery still require independent evidence. Do not recreate the export or write to matrixkeep-finops-staging-aws.

Both live and ready returned ok on staging and production on 15 December. Staging public configuration referenced the staging Supabase host and a Stripe test publishable key. This does not validate server credentials or active revision. Run staging-evidence.sh from authenticated Google Cloud Shell with existing read access. It inspects the service, serving revisions, regional jobs and schedules. Compare image identity, traffic and generation. Resolve missing commit labels via build records. Do not attach raw configuration or secrets.

## Change control

1. Refresh remote refs, PRs, queued and active runs, service traffic and revision before each sync. Preserve PRs 5 (mail), 19 (speech QA), 27 (FinOps) and 28 (mobile) independently. Local unpublished developer work is invisible. Stop reconciliation if deployment is changing.
2. Pin the agreed source, digest and runtime inventory. Compare the prior source to the new source with git diff --name-status and git log. Review database and storage metadata, flags, plan versions, scheduler and secret binding names separately. Record every delta with an owner, scope decision, tests and evidence.
3. Apply reviewed application changes in an AWS-only comparison branch. Keep GCP workflows, deploy scripts and credentials out of AWS execution. Recheck workflow triggers before each push and PR. Existing verify.yml listens to pull requests. Do not dispatch inherited GCP workflows or target main. Review the comparison before integration. Never overwrite shared history.
4. Regenerate candidates with python3 docs/aws-migration/inventory.py in a clean checkout. Keep reviewed results separately keyed by ID. Reconcile additions, changes and removals, then rerun affected tests and full acceptance. Resample GCP before signing. Any unexplained drift blocks certification.

## Register boundaries

candidates.csv indexes source references. It includes layouts, historical SQL, and repeated declarations grouped by name. Dynamic names, deleted objects, aliases and runtime-only state require reconciliation. Unknown fields are unresolved. No test pass is inferred. Validate per-role behaviour, trial and paid entitlements, dynamic marketing slugs, templates delivered, tenant permissions, actual enabled providers and flag audiences. Compare screenshots at matched mobile and desktop widths with reduced motion and normal motion.

## AWS design dependencies

- Preserve Node SSR and the separate /api/live WebSocket relay behind an ALB. Recorded Speak in src/lib/speech.functions.ts transcribes then requests English extraction. Verify model access, residency and consent independently from Sera. Keep the OpenAI spending connector separate from inference.
- Resolve browser and server Supabase clients, auth middleware, auth.users, auth.uid(), storage.objects, grants and RPCs before selecting a maintained compatibility stack. Test separate issuers and RLS under pooled connections. RDS and S3 alone cannot serve the current clients.
- Inspect 77 Drizzle files alongside separate FinOps SQL and email delivery SQL. Establish applied order from live metadata before writing a clean migration. Never blindly replay QA or GCP deployment scripts. Enforce evidence quotas and cross-tenant access on private S3.
- Plan separate ECS web, connector and mail execution identities, private RDS, private evidence storage, sandbox Stripe, restricted Zoho recipients and independent Nango callbacks. Verify actual scheduling before sizing queues. Scope AWS OIDC to the protected aws-staging environment and restrict its allowed branch to feature/aws-staging-native. Require an owner-approved estimate before provisioning.
