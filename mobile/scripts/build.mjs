import { build } from "vite";
import { writeFile } from "node:fs/promises";
const env = process.env.MOBILE_ENV;
const targets = {
  staging: [
    "https://matrixkeep-staging-web-893477687403.europe-west2.run.app",
    "cdfpupivjjamhvmfcvry",
  ],
  candidate: ["https://matrixkeep.com", "caqtifaytqukimdkyahv"],
};
if (!Object.hasOwn(targets, env)) throw Error("Select MOBILE_ENV=staging or candidate.");
const [configOrigin, ref] = targets[env];
const origin =
  env === "staging"
    ? "https://matrixkeep-staging-mobile-api-893477687403.europe-west2.run.app"
    : configOrigin;
const response = await fetch(configOrigin + "/matrixkeep-config.js", {
  redirect: "error",
  signal: AbortSignal.timeout(30000),
});
if (!response.ok) throw Error("Public configuration unavailable: " + response.status);
const match = /^window\.__MATRIXKEEP_PUBLIC__=Object\.freeze\((\{[^\n]+\})\);\s*$/.exec(
  await response.text(),
);
if (!match) throw Error("Unknown public configuration format");
const cfg = JSON.parse(match[1]);
const key = cfg.VITE_SUPABASE_PUBLISHABLE_KEY;
const claims =
  typeof key === "string" && key.startsWith("eyJ")
    ? JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString())
    : {};
if (
  cfg.VITE_APP_ORIGIN !== configOrigin ||
  cfg.VITE_SUPABASE_URL !== "https://" + ref + ".supabase.co" ||
  !(
    typeof key === "string" &&
    (key.startsWith("sb_publishable_") || (claims.role === "anon" && claims.ref === ref))
  )
)
  throw Error("Mobile environment or public key mismatch");
await build({
  define: { __MOBILE_ENV__: JSON.stringify({ env, origin, supabase: cfg.VITE_SUPABASE_URL, key }) },
});
await writeFile(
  new URL("../dist/mobile-build.json", import.meta.url),
  JSON.stringify({ environment: env, origin, version: "1.0.0" }),
);
