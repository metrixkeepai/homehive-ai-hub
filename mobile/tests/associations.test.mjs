import test from "node:test";
import assert from "node:assert/strict";
import { linkResponse } from "../../server/mobile-links.mjs";
const get = (path, env = {}) =>
  linkResponse(new URL(path, "https://example.test"), { APP_ENV: "staging", ...env });
test("association files fail closed until signing identities exist", async () => {
  for (const path of ["/.well-known/apple-app-site-association", "/.well-known/assetlinks.json"])
    assert.equal(get(path).status, 503);
  const apple = await get("/.well-known/apple-app-site-association", {
    MOBILE_APPLE_TEAM_ID: "ABCDEF1234",
  }).json();
  assert.deepEqual(apple.applinks.details[0].appIDs, ["ABCDEF1234.com.matrixkeep.app.staging"]);
  const cert = Array(32).fill("AB").join(":");
  const [android] = await get("/.well-known/assetlinks.json", {
    MOBILE_ANDROID_CERT_SHA256: cert,
  }).json();
  assert.equal(android.target.package_name, "com.matrixkeep.app.staging");
  assert.deepEqual(android.target.sha256_cert_fingerprints, [cert]);
});
test("fallback requires exactly one state and one result, and opens only the staging app", async () => {
  const base = "/mobile/oauth/microsoft?state=" + "s".repeat(42);
  assert.equal(get(base).status, 400);
  assert.equal(get(base + "&code=a&code=b").status, 400);
  const page = get(base + "&code=ok&redirect=https://example.net");
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  const html = await page.text();
  assert.match(html, /com\.matrixkeep\.app\.staging:\/\/oauth\/microsoft/);
  assert.doesNotMatch(html, /example.net|window.opener/);
});
