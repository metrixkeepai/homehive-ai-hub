import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
const email = "metrixkeepai+mobile-review-v1@gmail.com",
  password = process.env.MOBILE_QA_REVIEW_PASSWORD;
if (!password || password.length < 24) throw Error("Missing staging review credential");
const origin = "https://matrixkeep-staging-web-893477687403.europe-west2.run.app",
  host = "https://cdfpupivjjamhvmfcvry.supabase.co";
const c = await fetch(origin + "/matrixkeep-config.js", { redirect: "error" });
if (!c.ok) throw Error("Staging configuration unavailable");
const cfg = JSON.parse(
  /^window\.__MATRIXKEEP_PUBLIC__=Object\.freeze\((\{[^\n]+\})\);\s*$/.exec(await c.text())[1],
);
if (cfg.VITE_SUPABASE_URL !== host || cfg.VITE_APP_ORIGIN !== origin)
  throw Error("Staging identity mismatch");
const db = createClient(host, cfg.VITE_SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
let r = await db.auth.signInWithPassword({ email, password });
if (r.error) {
  if (!["invalid_credentials", "email_not_confirmed"].includes(r.error.code))
    throw Error("Staging sign-in failed: " + r.error.code);
  if (r.error.code === "invalid_credentials") {
    const created = await db.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: origin + "/app",
        data: {
          account_type: "individual",
          full_name: "MatrixKeep Review",
          mobile_review_fixture: "v1",
        },
      },
    });
    if (created.error) throw Error("Staging signup failed: " + created.error.code);
    console.log("Requested email confirmation through staging Auth.");
  }
  for (let i = 0; i < 20 && r.error; i++) {
    await delay(20000);
    r = await db.auth.signInWithPassword({ email, password });
  }
}
if (
  r.error ||
  r.data.user?.email !== email ||
  r.data.user?.user_metadata?.mobile_review_fixture !== "v1"
)
  throw Error("Dedicated review identity is not confirmed or lacks its fixture marker.");
const user = r.data.user.id;
const uuid = (name) => {
  const h = createHash("sha256")
    .update(user + "/" + name)
    .digest("hex");
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    "4" + h.slice(13, 16),
    "a" + h.slice(17, 20),
    h.slice(20, 32),
  ].join("-");
};
const due = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
const records = [
  [
    "my-home",
    "Cedar House",
    "Demonstration property",
    [
      ["Property type", "Detached house"],
      ["Bedrooms", "3"],
    ],
  ],
  ["rooms", "Kitchen", "Ground floor", [["Floor", "Ground floor"]]],
  [
    "assets",
    "Everyday dishwasher",
    "Kitchen appliance",
    [
      ["Brand", "Sample Appliances"],
      ["Model", "DW-60"],
      ["Room", "Kitchen"],
    ],
  ],
  [
    "documents",
    "Dishwasher receipt",
    "Sample purchase record",
    [
      ["Supplier", "Sample Home Store"],
      ["Total", "£425"],
    ],
  ],
  [
    "warranties",
    "Dishwasher warranty",
    "Kitchen appliance cover",
    [
      ["Expiry date", due],
      ["Provider", "Sample Appliances"],
    ],
  ],
  [
    "maintenance",
    "Boiler service",
    "Annual maintenance",
    [
      ["Due date", due],
      ["Status", "Planned"],
    ],
  ],
];
for (const [section, title, subtitle, fields] of records) {
  const recordId = uuid(title);
  const { data: existing, error: lookup } = await db
    .from("home_items")
    .select("id")
    .eq("user_id", user)
    .eq("id", recordId)
    .maybeSingle();
  if (lookup) throw Error("Could not check review workspace: " + lookup.code);
  if (!existing) {
    const { error } = await db
      .from("home_items")
      .insert({
        id: recordId,
        section,
        title,
        subtitle,
        fields,
        user_id: user,
        workspace_id: null,
        property_id: section === "my-home" ? null : uuid("Cedar House"),
      });
    if (error) throw Error("Sample " + section + " could not be saved: " + error.code);
  }
}
const { data: rows, error } = await db
  .from("home_items")
  .select("section,title")
  .eq("user_id", user)
  .in(
    "id",
    records.map((r) => uuid(r[1])),
  );
if (error || rows.length !== records.length) throw Error("Could not reopen all review records.");
const allowances = await db.rpc("my_ai_allowances");
if (allowances.error) throw Error("Read-only usage failed");
console.log(
  "Confirmed staging sign-in, six fictional records saved and reopened, and account allowance read.",
);
await db.auth.signOut({ scope: "local" });
