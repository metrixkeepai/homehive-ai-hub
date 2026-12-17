# Staging web task transport review

The AWS source at e30de8b groups web, gateway, auth and rest in one task. Both forwarding rules in deploy/aws/tasks.tf require an approved tester address and the canonical host. The listener defaults to 404. An ECS caller using the public origin has no corresponding route. AWS overlay readiness already uses loopback. This does not change the URL used for ordinary server-side SDK calls.

## Candidate and decision

private-fetch.mjs is an isolated Node transport candidate. It is deliberately disconnected from the release until the separate storage and worker paths are resolved. It changes no ingress, resources, production code or identities. Run `node --test private-fetch.test.mjs` from this directory on an isolated runner with loopback 8081 free. It uses a disposable test server and synthetic headers. No deployed result is implied.

| Caller or route | Intended routing and gate |
|---|---|
| Web server SDK /auth/v1/* and /rest/v1/* including rpc | Send only through the same task gateway at 127.0.0.1:8081. gateway.conf removes the service prefix and sets the public host and HTTPS headers before forwarding to 9999 or 3000. Keep request-scoped JWTs separate from privileged clients. Fail closed on redirects and unknown paths. |
| Browser, recovery and verification links | Keep the approved HTTPS origin and browser redirects. No loopback address may enter client bundles or user-visible links. |
| /storage/v1/* | Browser uses existing tester-restricted storage target. Server-side calls require a private route to the files gateway in a different task. The web gateway rejects this path. Never fall back to public URLs or hosted storage. |
| Connector worker | Its task does not contain the gateway. Route only required auth, rest and storage paths privately. Verify connectivity overnight with the target services available. |
| /api/internal/connector-tick and /api/internal/spend-events | First path is blocked in gateway.conf. Preserve that block. Inventory the second handler's authenticated callers before enabling automated delivery. Never expose internal dispatch to the internet. |
| /api/oauth/google/return and /api/oauth/microsoft/return | Validate registered staging redirect URIs and state through the approved tester browser. Do not assume server webhook reachability from browser redirects. |
| /api/public/payments/webhook | Tester-only routing cannot guarantee provider delivery. Require separately reviewed, precisely scoped HTTPS POST access, signature, event replay, sandbox and tenant tests. Never widen general listener access. |
| /realtime/* | Gateway returns 404. Trace actual consumers and implement approved equivalents before certifying dependent features. |

## Implementation and review sequence

1. In the AWS-only external build tree, include the transport in the web runtime and set MK_WEB_LOCAL_API=web-v1 only in local.config.web. Inside the server SDK wrappers in src/integrations/supabase/client.server.ts and auth-middleware.ts, retain key/header processing and replace only the final transport for web auth and rest. Inventory other direct SDK or fetch calls in the pinned application tree before enabling. Do not install globally. Keep APP_ORIGIN, SUPABASE_URL, VITE values and issuer canonical.
2. server/ensure-super-admin.mjs accepts a separate SDK client. Use its global.fetch option if the approved bootstrap is enabled. Current web settings omit SUPER_ADMIN_EMAIL and the bootstrap then skips. Resolve the privileged account through an approved staging-only procedure, verify gateway readiness before any writes, and never force password reset on restart.
3. Before wiring mixed-use clients, review a private TLS service path for storage and worker calls. Include identity, internal naming, certificate validation, task-to-task security group rules scoped to source tasks, target readiness, scaling hours and incremental cost in the infrastructure diff. No such routing or additional spend is approved here. Retain public tester restrictions. Confirm the local SDK can handle every observed path including encoded names before activation.
4. Require a new web digest, SBOM and scan after integration. Check actual GoTrue session refresh, invalid token rejection, PostgREST CRUD and RPC, RLS across two tenants, storage sign/upload/download and response status propagation. Verify browser CSP, redirects and no service credential or internal origin in generated assets. Test gateway failure, cold start and scheduled dispatch without a public fallback. Observe logs without credentials. Require separate evidence for all third-party callbacks.
5. On regression, pause producers, revert the complete web task revision and matching configuration together, retest health and tenant isolation and hold further promotion. Do not change public DNS to route requests to another environment.
