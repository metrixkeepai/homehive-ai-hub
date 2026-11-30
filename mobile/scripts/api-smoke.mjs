import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { createServer } from "node:net";
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const child = spawn(process.execPath, ["server/mobile.mjs"], {
  env: {
    ...process.env,
    PORT: String(port),
    APP_ENV: "staging",
    EXPECTED_SUPABASE_REF: "cdfpupivjjamhvmfcvry",
    SUPABASE_URL: "https://cdfpupivjjamhvmfcvry.supabase.co",
    APP_ORIGIN: "https://matrixkeep-staging-mobile-api-893477687403.europe-west2.run.app",
    SUPABASE_PUBLISHABLE_KEY: "unused-for-anonymous-test",
    SUPABASE_SERVICE_ROLE_KEY: "unused-for-anonymous-test",
    MOBILE_API_ENABLED: "true",
    PAYMENTS_ENABLED: "false",
    STRIPE_ENVIRONMENT: "sandbox",
    MOBILE_SOURCE_SHA: "local-test",
  },
  stdio: "ignore",
});
const base = "http://127.0.0.1:" + port;
try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(base + "/health/live")).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(150);
  }
  assert(ready, "mobile API did not start");
  assert.equal((await (await fetch(base + "/health/live")).json()).source, "local-test");
  for (const path of ["/app", "/api/stripe/checkout", "/api/mobile/v1/subscriptions"])
    assert.equal((await fetch(base + path)).status, 404);
  assert.equal((await fetch(base + "/api/mobile/v1/askSera", { method: "POST" })).status, 401);
  assert.equal(
    (
      await fetch(base + "/api/mobile/v1/askSera", {
        method: "POST",
        headers: { authorization: "Bearer invalid", "content-type": "application/json" },
        body: "{}",
      })
    ).status,
    400,
  );
  const publicCaps = await (await fetch(base + "/mobile/capabilities")).json();
  assert.equal(publicCaps.accounts, false);
  assert.equal(publicCaps.push, false);
  assert.equal(
    (await fetch(base + "/mobile/oauth/google?state=" + "s".repeat(40) + "&code=sample")).status,
    200,
  );
  console.log(
    "Local API checks passed: liveness, isolated routes, bearer requirement, invalid session, capabilities and OAuth fallback.",
  );
} finally {
  child.kill();
}
