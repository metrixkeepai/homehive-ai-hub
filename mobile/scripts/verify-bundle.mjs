import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
const root = new URL("../dist/", import.meta.url);
const meta = JSON.parse(await readFile(new URL("mobile-build.json", root), "utf8"));
assert.equal(meta.environment, process.env.MOBILE_ENV);
const expected =
  meta.environment === "staging"
    ? "https://matrixkeep-staging-mobile-api-893477687403.europe-west2.run.app"
    : "https://matrixkeep.com";
assert.equal(meta.origin, expected);
const paths = await readdir(new URL("assets/", root));
const source = (
  await Promise.all(
    paths
      .filter((p) => p.endsWith(".js"))
      .map((p) => readFile(new URL("assets/" + p, root), "utf8")),
  )
).join("\n");
for (const pattern of [
  /spend[-_ ](?:and[-_ ])?commitments/i,
  /subscription[-_ ]passport/i,
  /subscription[-_ ]intelligence/i,
  /api\.nango\.dev/i,
  /checkout\.stripe\.com/i,
  /billing\.stripe\.com/i,
  /sb_secret_[A-Za-z0-9_-]{10,}/,
  /sk_(?:live|test)-?[a-zA-Z0-9]{15,}/,
  /-----BEGIN [^-]*PRIVATE KEY-----/,
])
  assert.doesNotMatch(source, pattern);
assert(
  !source.includes(
    meta.environment === "staging" ? "caqtifaytqukimdkyahv" : "cdfpupivjjamhvmfcvry",
  ),
);
assert(source.includes(expected));
console.log("Verified local bundle, selected environment and V1 exclusions.");
