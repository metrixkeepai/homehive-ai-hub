import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createExecutionIdentity } from "../../scripts/staging-qa-identity.mjs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

// Real PostgreSQL permission/RLS execution. The Supabase auth/storage schemas below
// provide infrastructure normally installed by Supabase; no application policy is mocked.
let db;
const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";
const workspace = "33333333-3333-4333-8333-333333333333";
const item = "44444444-4444-4444-8444-444444444444";
async function asUser(id, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.query(
      `SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true)`,
      [id],
    );
    await tx.exec("SET LOCAL ROLE authenticated");
    return tx.query(sql, params);
  });
}
before(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    CREATE EXTENSION pgcrypto;
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA storage;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.role', true), '') $$;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz, encrypted_password text, raw_app_meta_data jsonb default '{}', raw_user_meta_data jsonb DEFAULT '{}');
    CREATE TABLE storage.objects(id uuid DEFAULT gen_random_uuid(), bucket_id text, name text, metadata jsonb);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql AS $$ SELECT string_to_array($1, '/') $$;
    GRANT USAGE ON SCHEMA public, auth, storage TO authenticated, anon, service_role;
  `);
  const dir = new URL("../../drizzle/migrations/", import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => /^\d+.*\.sql$/.test(f)).sort()) {
    await db.exec(await readFile(new URL(file, dir), "utf8"));
  }
  await db.query(
    `INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES ($1,'a@example.test','{"account_type":"business"}'),($2,'b@example.test','{}')`,
    [a, b],
  );
  await db.query(
    `INSERT INTO public.workspaces(id,owner_id,name) VALUES($1,$2,'Other workspace')`,
    [workspace, b],
  );
  await db.query(
    `INSERT INTO public.home_items(id,user_id,workspace_id,section,title) VALUES($1,$2,$3,'assets','Private')`,
    [item, b, workspace],
  );
  await db.query(`INSERT INTO public.user_roles(user_id,role) VALUES($1,'super_admin')`, [b]);
});
after(async () => {
  await db?.close();
});

test("ordinary profile edits work, privileged updates and upserts do not", async () => {
  await asUser(a, `UPDATE public.profiles SET display_name='Allowed' WHERE id=$1`, [a]);
  for (const field of [
    "plan='business_scale'",
    "plan_source='stripe'",
    "trial_ends_at=NULL",
    "suspended=false",
    "limit_overrides='{}'",
    "voucher_ends_at=NULL",
  ]) {
    await assert.rejects(
      asUser(a, `UPDATE public.profiles SET ${field} WHERE id=$1`, [a]),
      /permission denied/,
    );
  }
  await assert.rejects(
    asUser(
      a,
      `INSERT INTO public.profiles(id,plan) VALUES($1,'business_scale') ON CONFLICT(id) DO UPDATE SET plan=EXCLUDED.plan`,
      [a],
    ),
    /permission denied/,
  );
});
test("role probing is limited to the authenticated identity", async () => {
  assert.equal(
    (await asUser(a, `SELECT public.has_role($1,'super_admin') AS allowed`, [b])).rows[0].allowed,
    false,
  );
  assert.equal(
    (await asUser(b, `SELECT public.has_role($1,'super_admin') AS allowed`, [b])).rows[0].allowed,
    true,
  );
  await assert.rejects(
    asUser(a, `INSERT INTO public.user_roles(user_id,role) VALUES($1,'super_admin')`, [a]),
    /permission denied/,
  );
});
test("cross-workspace reads, inserts and moves fail", async () => {
  assert.equal(
    (await asUser(a, "SELECT * FROM public.home_items WHERE id=$1", [item])).rows.length,
    0,
  );
  await assert.rejects(
    asUser(
      a,
      `INSERT INTO public.home_items(workspace_id,section,title) VALUES($1,'assets','Attack')`,
      [workspace],
    ),
    { code: "42501" },
  );
  const own = await asUser(
    a,
    `INSERT INTO public.home_items(section,title) VALUES('assets','Own') RETURNING id`,
  );
  await assert.rejects(
    asUser(a, `UPDATE public.home_items SET workspace_id=$1 WHERE id=$2`, [
      workspace,
      own.rows[0].id,
    ]),
    { code: "42501" },
  );
});
test("cross-account attachment and record-link references fail", async () => {
  await assert.rejects(
    asUser(a, `INSERT INTO public.evidence_files(item_id,path,name) VALUES($1,$2,'File')`, [
      item,
      `${a}/file.pdf`,
    ]),
    { code: "42501" },
  );
  const own = await asUser(
    a,
    `INSERT INTO public.home_items(section,title) VALUES('assets','Link source') RETURNING id`,
  );
  await assert.rejects(
    asUser(
      a,
      `INSERT INTO public.record_links(source_item_id,target_item_id,relationship_type) VALUES($1,$2,'related')`,
      [own.rows[0].id, item],
    ),
    { code: "42501" },
  );
});
test("trial can be granted once and remains consumed even if a trusted process clears profile dates", async () => {
  await asUser(a, "SELECT public.start_business_trial()");
  await assert.rejects(asUser(a, "SELECT public.start_business_trial()"), /Trial unavailable/);
  await assert.rejects(asUser(a, "DELETE FROM public.trial_history"), /permission denied/);
  await db.query(`UPDATE public.profiles SET plan='free', trial_ends_at=NULL WHERE id=$1`, [a]);
  await assert.rejects(asUser(a, "SELECT public.start_business_trial()"), /Trial unavailable/);
});
test("suspended owners cannot read or create workspace records", async () => {
  await db.query("UPDATE public.profiles SET suspended=true WHERE id=$1", [b]);
  assert.equal((await asUser(b, "SELECT * FROM public.home_items")).rows.length, 0);
  await assert.rejects(
    asUser(b, `INSERT INTO public.home_items(section,title) VALUES('assets','Blocked')`),
    { code: "42501" },
  );
  await assert.rejects(asUser(b, `INSERT INTO public.workspaces(name) VALUES('Blocked')`), {
    code: "42501",
  });
});

test("direct inserts cannot bypass record capacities or use unknown sections", async () => {
  await asUser(
    a,
    `INSERT INTO public.home_items(section,title) VALUES('rooms','One'),('rooms','Two'),('rooms','Three')`,
  );
  await assert.rejects(
    asUser(a, `INSERT INTO public.home_items(section,title) VALUES('rooms','Four')`),
    /Plan capacity reached/,
  );
  await assert.rejects(
    asUser(a, `INSERT INTO public.home_items(section,title) VALUES('arbitrary-premium','Bypass')`),
    { code: "42501" },
  );
  await assert.rejects(
    asUser(a, `INSERT INTO public.home_items(section,title) VALUES('vehicles','Free vehicle')`),
    /Plan feature unavailable/,
  );
});
test("service providers persist in the owner's workspace", async () => {
  const [saved] = (
    await asUser(
      a,
      "INSERT INTO public.home_items(section,title) VALUES('services','Staging provider') RETURNING id",
    )
  ).rows;
  const owned = await asUser(a, "SELECT title FROM public.home_items WHERE id=$1", [saved.id]);
  assert.equal(owned.rows[0].title, "Staging provider");
  const foreign = await asUser(b, "SELECT id FROM public.home_items WHERE id=$1", [saved.id]);
  assert.equal(foreign.rows.length, 0);
});
test("service reservations enforce identity, monthly quotas and emergency ceilings", async () => {
  await assert.rejects(
    asUser(a, `SELECT public.reserve_operation($1,NULL,'capture',1)`, [a]),
    /permission denied/,
  );
  await assert.rejects(
    db.query(`SELECT public.reserve_operation($1,NULL,'capture',1)`, [a]),
    /Service temporarily unavailable/,
  );
  await db.exec("UPDATE public.runtime_limits SET ai_enabled=true");
  await assert.rejects(
    db.query(`SELECT public.reserve_operation($1,$2,'capture',1)`, [a, workspace]),
    /Workspace unavailable/,
  );
  for (let i = 0; i < 5; i++)
    await db.query(`SELECT public.reserve_operation($1,NULL,'capture',1)`, [a]);
  await assert.rejects(
    db.query(`SELECT public.reserve_operation($1,NULL,'speech',1)`, [a]),
    /Monthly quota reached/,
  );
  await db.exec("UPDATE public.runtime_limits SET daily_ai_budget_usd=0.05");
  await assert.rejects(
    db.query(`SELECT public.reserve_operation($1,NULL,'sera',1)`, [a]),
    /Platform AI budget reached/,
  );
  await db.exec("UPDATE public.runtime_limits SET daily_ai_budget_usd=100, requests_per_minute=5");
  await assert.rejects(
    db.query(`SELECT public.reserve_operation($1,NULL,'sera',1)`, [a]),
    /Rate limit reached/,
  );
});

test("billing updates are bound, atomic, idempotent and isolated by environment", async () => {
  await db.exec("UPDATE public.runtime_limits SET billing_environment='sandbox'");
  await db.query(
    "INSERT INTO public.billing_customers(user_id,environment,customer_id) VALUES($1,'sandbox','cus_owner')",
    [a],
  );
  const subscription = {
    id: "sub_owner",
    customer: "cus_owner",
    product: "prod_home",
    price: "price_home",
    interval: "month",
    trial_start: "2026-01-01T00:00:00Z",
    trial_end: "2026-01-15T00:00:00Z",
    status: "active",
    period_start: new Date().toISOString(),
    period_end: new Date(Date.now() + 86400000).toISOString(),
    cancel_at_period_end: false,
  };
  const apply = (event, created, environment = "sandbox", sub = subscription, paid = true) =>
    db.query("SELECT public.apply_billing_event($1,$2,$3,$4::jsonb,$5,$6) AS changed", [
      event,
      created,
      environment,
      JSON.stringify(sub),
      "home",
      paid,
    ]);
  await assert.rejects(apply("evt_wrong", 1, "live"), /Billing environment mismatch/);
  await assert.rejects(
    apply("evt_unknown", 1, "sandbox", { ...subscription, customer: "cus_unknown" }),
    /Unknown billing customer/,
  );
  assert.equal((await apply("evt_paid", 10)).rows[0].changed, true);
  const persisted = (
    await db.query(
      "SELECT plan_key,billing_interval,trial_start,trial_end FROM public.subscriptions WHERE stripe_subscription_id=$1",
      [subscription.id],
    )
  ).rows[0];
  assert.equal(persisted.plan_key, "home");
  assert.equal(persisted.billing_interval, "month");
  assert.equal(
    new Date(persisted.trial_start).toISOString(),
    new Date(subscription.trial_start).toISOString(),
  );
  assert.equal(
    new Date(persisted.trial_end).toISOString(),
    new Date(subscription.trial_end).toISOString(),
  );
  assert.equal((await apply("evt_paid", 10)).rows[0].changed, false);
  assert.equal(
    (await db.query("SELECT plan FROM public.profiles WHERE id=$1", [a])).rows[0].plan,
    "home",
  );
  assert.equal(
    (await apply("evt_old", 5, "sandbox", { ...subscription, status: "canceled" }, false)).rows[0]
      .changed,
    false,
  );
  assert.equal(
    (await db.query("SELECT plan FROM public.profiles WHERE id=$1", [a])).rows[0].plan,
    "home",
  );
  await apply("evt_failed", 20, "sandbox", { ...subscription, status: "past_due" }, false);
  assert.equal(
    (await db.query("SELECT plan FROM public.profiles WHERE id=$1", [a])).rows[0].plan,
    "business_free",
  );
  await assert.rejects(
    asUser(
      a,
      "SELECT public.apply_billing_event('evt_attack',30,'sandbox',$1::jsonb,'business_scale',true)",
      [JSON.stringify(subscription)],
    ),
    /permission denied/,
  );
});

test("record field validation applies to updates too", async () => {
  await db.query("UPDATE public.profiles SET suspended=false WHERE id=$1", [b]);
  await assert.rejects(
    asUser(b, `UPDATE public.home_items SET fields='{}' WHERE id=$1`, [item]),
    /Invalid record fields/,
  );
  await assert.rejects(
    asUser(b, `UPDATE public.home_items SET fields=$2::jsonb WHERE id=$1`, [
      item,
      JSON.stringify([{ value: "x".repeat(66000) }]),
    ]),
    /Invalid record fields/,
  );
});

test("expired Stripe periods fail closed without waiting for webhooks", async () => {
  await db.query("UPDATE public.profiles SET plan='home',plan_source='stripe' WHERE id=$1", [a]);
  await db.query(
    "UPDATE public.subscriptions SET status='active',current_period_end=now()-interval '1 second' WHERE user_id=$1",
    [a],
  );
  const actual = (await db.query("SELECT public.account_entitlements($1) AS ent", [a])).rows[0].ent;
  const free = (
    await db.query(
      "SELECT entitlements AS ent FROM public.effective_plan_catalogue() WHERE plan_key='business_free'",
    )
  ).rows[0].ent;
  assert.deepEqual(actual, free);
});

test("storage metadata enforces item ownership, type, size and account quota", async () => {
  const insert = (path, metadata) =>
    db.query(
      "INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('evidence',$1,$2::jsonb)",
      [path, JSON.stringify(metadata)],
    );
  await assert.rejects(
    insert(`${a}/${item}/wrong.pdf`, { size: 10, mimetype: "application/pdf" }),
    /Upload record unavailable/,
  );
  await assert.rejects(
    insert(`${b}/${item}/bad.html`, { size: 10, mimetype: "text/html" }),
    /Unsupported upload/,
  );
  await assert.rejects(
    insert(`${b}/${item}/large.pdf`, { size: 20971521, mimetype: "application/pdf" }),
    /Unsupported upload/,
  );
  const pending = `${b}/${item}/pending.pdf`;
  await insert(pending, { mimetype: "application/pdf" });
  await assert.rejects(
    db.query("UPDATE storage.objects SET metadata=metadata WHERE name=$1", [pending]),
    /Upload size unavailable/,
  );
  await assert.rejects(
    db.query("UPDATE storage.objects SET metadata=$2::jsonb WHERE name=$1", [
      pending,
      JSON.stringify({ contentLength: 20971521, mimetype: "application/pdf" }),
    ]),
    /Unsupported upload/,
  );
  await db.query("UPDATE storage.objects SET metadata=$2::jsonb WHERE name=$1", [
    pending,
    JSON.stringify({ contentLength: 5, mimetype: "application/pdf" }),
  ]);
  await db.exec("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
  await db.query("UPDATE public.profiles SET limit_overrides='{\"storage\":100}' WHERE id=$1", [b]);
  await insert(`${b}/${item}/first.pdf`, { size: 60, mimetype: "application/pdf" });
  await assert.rejects(
    insert(`${b}/${item}/next.pdf`, { size: 60, mimetype: "application/pdf" }),
    /Storage quota reached/,
  );
});

test("Passport shares require owned paid records and revoke guest access", async () => {
  await db.query(
    "UPDATE public.profiles SET plan='home',plan_source='admin',suspended=false WHERE id=$1",
    [b],
  );
  await db.exec("UPDATE public.runtime_limits SET requests_per_minute=60");
  await assert.rejects(
    asUser(
      a,
      `INSERT INTO public.passport_shares(item_id,workspace_id,title,html,expires_at) VALUES($1,$2,'Wrong','<p>no</p>',now()+interval '1 day')`,
      [item, workspace],
    ),
    /Share record unavailable/,
  );
  await assert.rejects(
    asUser(
      b,
      `INSERT INTO public.passport_shares(item_id,workspace_id,title,html,expires_at) VALUES($1,$2,'Long','<p>no</p>',now()+interval '31 days')`,
      [item, workspace],
    ),
    /Invalid share/,
  );
  const share = (
    await asUser(
      b,
      `INSERT INTO public.passport_shares(item_id,workspace_id,title,html,expires_at) VALUES($1,$2,'Saved','<p>Shared fields</p>',now()+interval '1 day') RETURNING id,token`,
      [item, workspace],
    )
  ).rows[0];
  assert.equal(
    (await asUser(a, "SELECT * FROM public.passport_shares WHERE id=$1", [share.id])).rows.length,
    0,
  );
  await assert.rejects(
    asUser(b, "UPDATE public.passport_shares SET html='<p>changed</p>' WHERE id=$1", [share.id]),
    /permission denied/,
  );
  assert.equal(
    (await db.query("SELECT * FROM public.open_passport_share($1)", [share.token])).rows.length,
    1,
  );
  await asUser(b, "UPDATE public.passport_shares SET revoked=true WHERE id=$1", [share.id]);
  assert.equal(
    (await db.query("SELECT * FROM public.open_passport_share($1)", [share.token])).rows.length,
    0,
  );
  await asUser(b, "UPDATE public.passport_shares SET revoked=false WHERE id=$1", [share.id]);
  await db.query(
    "UPDATE public.passport_shares SET expires_at=now()-interval '1 second' WHERE id=$1",
    [share.id],
  );
  assert.equal(
    (await db.query("SELECT * FROM public.open_passport_share($1)", [share.token])).rows.length,
    0,
  );
});

test("feature switches are enforced by the reservation RPC", async () => {
  await db.exec("UPDATE public.feature_flags SET enabled=false WHERE key='sera_text'");
  await assert.rejects(
    db.query("SELECT public.reserve_operation($1,NULL,'sera',1)", [b]),
    /Feature temporarily unavailable/,
  );
  assert.equal(
    (await db.query("SELECT public.feature_enabled($1,'missing') AS allowed", [b])).rows[0].allowed,
    false,
  );
  await assert.rejects(
    asUser(b, "SELECT public.feature_enabled($1,'sera_text')", [b]),
    /permission denied/,
  );
});

test("a location passport lists only records linked to that location", async () => {
  const owner = "66c10142-0000-4000-8000-000000000001";
  await db.query("INSERT INTO auth.users(id,email) VALUES ($1,'locations@example.test')", [owner]);
  await db.query(
    "UPDATE public.profiles SET account_type='business', plan='business_scale' WHERE id=$1",
    [owner],
  );
  const locations = await asUser(
    owner,
    "INSERT INTO public.home_items(section,title) VALUES ('locations','North'),('locations','South') RETURNING id",
  );
  for (const { id } of locations.rows) {
    await asUser(
      owner,
      "INSERT INTO public.home_items(section,title,property_id) VALUES ('assets','Shared model name',$1)",
      [id],
    );
  }
  const north = locations.rows[0].id;
  const records = await asUser(owner, "SELECT property_id FROM public.passport_records($1)", [
    north,
  ]);
  assert.deepEqual(records.rows, [{ property_id: north }]);
  assert.deepEqual(
    (await asUser(a, "SELECT id FROM public.passport_records($1)", [north])).rows,
    [],
  );
});

test("QA retries isolate fixture emails and recorded outcomes", async () => {
  const executions = ["1", "2", "2"].map((attempt) => createExecutionIdentity("42", attempt));
  const outcomes = ["PASS", "FAIL", "TIMEOUT"];
  for (const [index, { executionId, email }] of executions.entries()) {
    await db.query("INSERT INTO auth.users(id,email) VALUES(gen_random_uuid(),$1)", [email]);
    await db.query(
      "INSERT INTO release_qa_checks(run_id,check_name,outcome) VALUES($1,'checkout',$2)",
      [executionId, outcomes[index]],
    );
  }
  assert.equal(new Set(executions.map((execution) => execution.email)).size, 3);
  for (const [index, { executionId }] of executions.entries()) {
    const result = await db.query("SELECT outcome FROM release_qa_checks WHERE run_id=$1", [
      executionId,
    ]);
    assert.deepEqual(result.rows, [{ outcome: outcomes[index] }]);
  }
});

test("same-tenant AI requests coalesce and cached results require current access", async () => {
  await db.exec("UPDATE runtime_limits SET ai_enabled=true");
  const key = "a".repeat(64),
    lease = crypto.randomUUID(),
    other = crypto.randomUUID();
  const sql = "select public.claim_ai_request($1,$2,null,'capture',$3) as claim";
  const claim = async (id, l) => (await db.query(sql, [key, id, l])).rows[0].claim;
  await assert.rejects(asUser(a, sql, [key, a, lease]), /permission denied/);
  assert.equal((await claim(a, lease)).state, "owner");
  assert.equal((await claim(a, other)).state, "pending");
  await db.query("select public.finish_ai_request($1,$2,$3)", [key, lease, '{"records":[]}']);
  assert.deepEqual((await claim(a, other)).result, { records: [] });
  await assert.rejects(claim(b, other), /scope mismatch/);
  await db.exec("UPDATE runtime_limits SET ai_enabled=false");
  await assert.rejects(claim(a, other), /Service temporarily unavailable/);
  await db.exec("UPDATE runtime_limits SET ai_enabled=true");
});
test("usage accounting prices cache reads, writes and audio from current rate rows", async () => {
  const { rows } = await db.query(
    `insert into ai_usage_log(user_id,feature,model,input_tokens,output_tokens,usage_details)
 values($1,'capture','gpt-6-luna',10000,1000,'{"accounting_version":1,"cached_tokens":5000,"cache_write_tokens":2000}') returning cost_usd`,
    [a],
  );
  assert.equal(Number(rows[0].cost_usd), 0.0011);
  const audio = await db.query(
    `insert into ai_usage_log(user_id,feature,model,audio_seconds,usage_details)
 values($1,'speak-transcribe','gpt-transcribe',30,'{"accounting_version":1}') returning cost_usd`,
    [a],
  );
  assert.equal(Number(audio.rows[0].cost_usd), 0.00225);
});
test("settled provider usage releases only its own reservation and records economic cache reuse", async () => {
  await db.exec("UPDATE feature_flags SET enabled=true WHERE key='sera_text'");
  await db.exec(
    "UPDATE runtime_limits SET daily_ai_budget_usd=100,requests_per_minute=60,ai_enabled=true",
  );
  const key = "f".repeat(64),
    lease = crypto.randomUUID();
  await db.query("select claim_ai_request($1,$2,null,'sera',$3)", [key, b, lease]);
  await db.query("select reserve_ai_operation($1,null,'sera',1,0)", [b]);
  const id = (await db.query("select reserve_ai_operation($1,null,'sera',1,0.02) as id", [b]))
    .rows[0].id;
  await db.query(
    "insert into ai_usage_log(user_id,model,feature,input_tokens,output_tokens,usage_details,reservation_id) values($1,'gpt-6-luna','sera',1000,100,'{\"accounting_version\":1}',$2)",
    [b, id],
  );
  await db.query("select settle_ai_operation($1,$2,2)", [id, b]);
  assert.equal(
    (await db.query("select settled_usd from operation_reservations where id=$1", [id])).rows[0]
      .settled_usd,
    null,
  );
  await db.query("select settle_ai_operation($1,$2,1)", [id, b]);
  assert.equal(
    Number(
      (await db.query("select settled_usd from operation_reservations where id=$1", [id])).rows[0]
        .settled_usd,
    ),
    0.00015,
  );
  await db.query("select finish_metered_request($1,$2,$3,$4)", [key, lease, '{"reply":"ok"}', id]);
  await db.query("select claim_ai_request($1,$2,null,'sera',$3)", [key, b, crypto.randomUUID()]);
  const { rows } = await db.query("select savings_usd from ai_reuse_days where user_id=$1", [b]);
  assert.equal(Number(rows[0].savings_usd), 0.00015);
  await assert.rejects(
    asUser(b, "select ai_cost_summary(now()-interval '1 day',now())"),
    /permission denied/,
  );
});

test("Sera counts the exact scope, follows approved links and filters upcoming records", async () => {
  const ins = async (user, section, title, fields = [], ws = null) =>
    (
      await db.query(
        "insert into home_items(user_id,section,title,fields,workspace_id) values($1,$2,$3,$4,$5) returning id",
        [user, section, title, JSON.stringify(fields), ws],
      )
    ).rows[0].id;
  const asset = await ins(a, "assets", "RagProbe Bosch dishwasher");
  const doc = await ins(a, "documents", "Purchase voucher", [["Source", "Gmail"]]);
  await ins(b, "assets", "RagProbe Other tenant");
  await db.query(
    "insert into record_links(user_id,source_item_id,target_item_id,relationship_type) values($1,$2,$3,'EXTRACTED_FROM')",
    [a, asset, doc],
  );
  const ask = async (intent) =>
    (await asUser(a, "select sera_retrieve(null,null,$1) r", [JSON.stringify(intent)])).rows[0].r;
  assert.equal((await ask({ mode: "count", section: "assets", words: ["ragprobe"] })).total, 1);
  const related = await ask({ mode: "related", words: ["ragprobe"] });
  assert.deepEqual(new Set(related.rows.map((r) => r.id)), new Set([asset, doc]));
  assert.equal(
    (await ask({ mode: "list", section: "documents", source: "Gmail", words: [] })).rows.some(
      (r) => r.id === doc,
    ),
    true,
  );
  assert.equal((await ask({ mode: "search", words: ["xyznonexistent"] })).total, 0);
});
test("connector proposal stays outside normal records until approval, then retries reuse saved IDs", async () => {
  const key = "reviewFixture",
    prep = [
      { title: "Test kettle", section: "assets", subtitle: "", fields: [], relates_to: "Receipt" },
      { title: "Receipt", section: "documents", subtitle: "", fields: [], relates_to: "" },
    ];
  const id = (
    await db.query(
      "insert into connector_reviews(user_id,provider,external_key,title,source,proposals) values($1,'google_mail',$2,'Test receipt',$3,$4) returning id",
      [a, key, JSON.stringify([["Source", "Gmail"]]), JSON.stringify(prep)],
    )
  ).rows[0].id;
  assert.equal(
    (await asUser(b, "select id from connector_reviews where id=$1", [id])).rows.length,
    0,
  );
  const sql = "select confirm_connector_review($1,$2,null,null,'',$3,null) r";
  await assert.rejects(asUser(b, sql, [id, a, JSON.stringify(prep)]));
  assert.equal(
    (await db.query("select count(*) from home_items where title='Test kettle'")).rows[0].count,
    0,
  );
  const commit = async () => (await db.query(sql, [id, a, JSON.stringify(prep)])).rows[0].r;
  const saved = await commit();
  assert.deepEqual(await commit(), saved);
  assert.equal(saved.length, 2);
  assert.ok(
    (
      await db.query("select 1 from record_links where source_item_id=$1 and target_item_id=$2", [
        saved[0].id,
        saved[1].id,
      ])
    ).rows.length,
  );
});
test("connector worker claims one authorised schedule and disconnect removes future checks", async () => {
  await db.query(
    "insert into app_user_connections(user_id,connector_id,connection_key_ciphertext) values($1,'onedrive','test-fixture')",
    [a],
  );
  await db.query("insert into connector_checks(user_id,provider) values($1,'onedrive')", [a]);
  assert.equal((await db.query("select id from claim_connector_check()")).rows.length, 0);
  await assert.rejects(asUser(a, "select id from claim_connector_check()"));
  await db.query(
    "update connector_checks set auto_check=true where user_id=$1 and provider='onedrive'",
    [a],
  );
  assert.equal((await db.query("select id from claim_connector_check()")).rows.length, 1);
  assert.equal((await db.query("select id from claim_connector_check()")).rows.length, 0);
  await db.query("delete from app_user_connections where user_id=$1 and connector_id='onedrive'", [
    a,
  ]);
  assert.equal(
    (
      await db.query("select id from connector_checks where user_id=$1 and provider='onedrive'", [
        a,
      ])
    ).rows.length,
    0,
  );
  await assert.rejects(asUser(b, "select * from connector_operations()"));
  const results = await db.query("select provider from connector_operations()");
  assert.equal(results.rows.length, 4);
});
test("Sera totals explicit currencies separately and never infers a currency", async () => {
  for (const v of ["£65.00", "€12.50", "65"])
    await db.query(
      "insert into home_items(user_id,section,title,fields) values($1,'assets','CurrencyProbe',$2)",
      [a, JSON.stringify([["Price", v]])],
    );
  const intent = JSON.stringify({ mode: "sum", section: "assets", words: ["currencyprobe"] });
  const r = (await asUser(a, "select sera_retrieve(null,null,$1) r", [intent])).rows[0].r;
  assert.equal(r.total, 3);
  assert.deepEqual(Object.fromEntries(r.sums.map((s) => [s.currency, s.amount])), {
    GBP: 65,
    EUR: 12.5,
  });
});
test("connector evidence is tied to the approved document, with idempotent attachment and tenant-scoped metadata", async () => {
  const hash = "f".repeat(64);
  const draft = (
    await db.query(
      "insert into connector_reviews(user_id,provider,external_key,title,source,proposals,attachment) values($1,'google_mail','synthetic-evidence','Fixture receipt','[]','[]',$2) returning id",
      [a, JSON.stringify({ name: "receipt.pdf", mime: "application/pdf", size: 12, hash })],
    )
  ).rows[0].id;
  const proposal = JSON.stringify([
    { section: "documents", title: "Evidence fixture", subtitle: "", relates_to: "", fields: [] },
  ]);
  const saved = (
    await db.query("select confirm_connector_review($1,$2,null,null,'',$3,null) r", [
      draft,
      a,
      proposal,
    ])
  ).rows[0].r;
  const id = saved[0].id,
    path = a + "/" + id + "/" + hash;
  await assert.rejects(
    db.query("select complete_connector_evidence($1,$2,null,'wrong')", [draft, a]),
  );
  await assert.rejects(
    asUser(b, "select complete_connector_evidence($1,$2,null,$3)", [draft, a, path]),
  );
  for (let i = 0; i < 2; i++)
    await db.query("select complete_connector_evidence($1,$2,null,$3)", [draft, a, path]);
  const find = "select name,mime,size,connector_source from evidence_files where item_id=$1";
  assert.equal((await asUser(b, find, [id])).rows.length, 0);
  assert.deepEqual((await asUser(a, find, [id])).rows, [
    { name: "receipt.pdf", mime: "application/pdf", size: 12, connector_source: "Gmail" },
  ]);
});

test("record email reminders require an enabled rollout, owner consent and a current due date", async () => {
  const row = "99999999-2222-4123-8123-123456789abc";
  await db.query(
    "UPDATE public.profiles SET account_type='individual', plan='family', plan_source='admin' WHERE id=$1",
    [a],
  );
  await db.query(`UPDATE auth.users SET email_confirmed_at=now() WHERE id=$1`, [a]);
  await db.query(
    `INSERT INTO public.home_items(id,user_id,section,title,fields) VALUES($1,$2,'maintenance','Annual service',
    jsonb_build_array(jsonb_build_array('Due date',to_char(current_date + 5,'YYYY-MM-DD'))))`,
    [row, a],
  );
  const opt = (owner, enabled) =>
    asUser(owner, "SELECT public.record_email_reminder($1,$2) AS enabled", [row, enabled]);
  const due = () =>
    db.query("SELECT kind FROM matrixkeep_mail.due_reminders WHERE source_id=$1", [row]);
  assert.equal((await opt(a, null)).rows[0].enabled, null);
  assert.equal((await due()).rows.length, 0);
  await assert.rejects(opt(b, true), { code: "42501" });
  await db.exec("UPDATE public.feature_flags SET enabled=true WHERE key='record_email_reminders'");
  assert.equal((await opt(a, null)).rows[0].enabled, false);
  for (const [kind, section, label] of [
    ["maintenance", "maintenance", "Due date"],
    ["warranty", "warranties", "Expiry date"],
    ["document", "documents", "Expiry date"],
    ["insurance", "insurance", "Renewal date"],
  ]) {
    await db.query("DELETE FROM public.home_items WHERE id=$1", [row]);
    await db.query(
      `INSERT INTO public.home_items(id,user_id,section,title,fields) VALUES($1,$2,$3,'QA reminder',jsonb_build_array(jsonb_build_array($4::text,to_char(current_date + 5,'YYYY-MM-DD'))))`,
      [row, a, section, label],
    );
    assert.equal((await opt(a, true)).rows[0].enabled, true);
    assert.deepEqual((await due()).rows, [{ kind }]);
    assert.equal((await opt(a, false)).rows[0].enabled, false);
    assert.equal((await due()).rows.length, 0);
  }
  await opt(a, true);
  await db.query(
    'UPDATE public.home_items SET fields=\'[["Renewal date","2026-02-31"]]\' WHERE id=$1',
    [row],
  );
  assert.equal((await due()).rows.length, 0);
  await db.query("DELETE FROM public.home_items WHERE id=$1", [row]);
  await db.exec("UPDATE public.feature_flags SET enabled=false WHERE key='record_email_reminders'");
});

test("approved capture allowance reaches the catalogue and shared receipt/speech meter", async () => {
  const user = crypto.randomUUID();
  await db.query("insert into auth.users(id,email) values($1,'plan-propagation@example.test')", [
    user,
  ]);
  await db.query("update profiles set plan='home',plan_source='admin' where id=$1", [user]);
  const reserve = (feature) =>
    db.query("select reserve_ai_operation($1,null,$2,1,0.001)", [user, feature]);
  await db.exec("update runtime_limits set ai_enabled=false");
  for (const feature of ["capture", "speech"])
    await assert.rejects(reserve(feature), /Service temporarily unavailable/);
  await db.exec("update runtime_limits set ai_enabled=true");
  const version =
    await db.query(`insert into plan_versions(plan_key,version,name,audience,monthly,yearly,capacity,benefits,status,entitlements)
    values('home',999,'QA Home','individual',4.99,49,'{}','{}','draft','{"ai_captures":{"on":true,"limit":2},"connected_apps":{"on":true,"limit":3,"unit":"count"}}') returning id`);
  await db.query("select approve_catalogue_version($1,$2)", [version.rows[0].id, b]);
  const published = await db.query(
    "select name,entitlements->'ai_captures' as capture from effective_plan_catalogue() where plan_key='home'",
  );
  assert.deepEqual(published.rows, [{ name: "QA Home", capture: { on: true, limit: 2 } }]);
  await reserve("capture");
  await reserve("speech");
  await assert.rejects(reserve("capture"), /Monthly quota reached/);
});

test("Business Free permits exactly one location and Individual Free retains its property allowance", async () => {
  for (const [id, audience] of [
    [a, "business"],
    [b, "individual"],
  ]) {
    await db.query(
      "UPDATE profiles SET plan='free',plan_source='self',account_type=$2,suspended=false WHERE id=$1",
      [id, audience],
    );
  }
  const ent = async (id) =>
    (await db.query("SELECT account_entitlements($1) ent", [id])).rows[0].ent;
  assert.equal((await ent(a)).locations.limit, 1);
  assert.equal((await ent(b)).properties.limit, 1);
  await asUser(
    a,
    "INSERT INTO home_items(user_id,section,title) VALUES($1,'locations','First location')",
    [a],
  );
  await assert.rejects(
    asUser(
      a,
      "INSERT INTO home_items(user_id,section,title) VALUES($1,'locations','Second location')",
      [a],
    ),
    /capacity/,
  );
});

test("voucher reservations enforce eligibility, release abandonment and finalise once", async () => {
  await db.exec("UPDATE runtime_limits SET billing_environment='sandbox' WHERE singleton");
  for (const [user, audience, plan] of [
    [a, "business", "business"],
    [b, "individual", "family"],
  ]) {
    for (const type of ["discount_percent", "discount_fixed", "free_period", "plan"]) {
      const code = (audience + type).toUpperCase();
      await db.query(
        "INSERT INTO vouchers(code,plan,max_uses,benefit_type,benefit_value,duration_months,audiences) VALUES($1,$2,1,$3,$4,3,ARRAY[$5::text])",
        [code, plan, type, type === "discount_percent" ? 90 : 10, audience],
      );
      const apply = () => asUser(user, "SELECT redeem_voucher($1)", [code]);
      const uses = async () =>
        (await db.query("SELECT uses FROM vouchers WHERE code=$1", [code])).rows[0].uses;
      await assert.rejects(
        asUser(user === a ? b : a, "SELECT redeem_voucher($1)", [code]),
        /unavailable/,
      );
      for (const [bad, restore] of [
        ["active=false", "active=true"],
        ["valid_until=now()-interval '1 day'", "valid_until=null"],
        ["assigned_email='other@example.test'", "assigned_email=null"],
        ["uses=1", "uses=0"],
      ]) {
        await db.query("UPDATE vouchers SET " + bad + " WHERE code=$1", [code]);
        await assert.rejects(apply(), /unavailable/);
        await db.query("UPDATE vouchers SET " + restore + " WHERE code=$1", [code]);
      }
      await apply();
      if (type !== "plan") {
        assert.equal(await uses(), 0);
        const reserve = async () =>
          (
            await db.query("SELECT reserve_checkout_voucher($1,$2,'monthly','sandbox') h", [
              user,
              plan,
            ])
          ).rows[0].h;
        const settle = (id, state) =>
          db.query("SELECT settle_checkout_voucher($1,'sandbox',$2,$3,'sub_test',$5,$4)", [
            id,
            user,
            "cs_" + id,
            state,
            "coupon_" + id,
          ]);
        const abandoned = await reserve();
        assert.equal(abandoned.type, type);
        if (type === "discount_percent") {
          await db.query(
            "UPDATE checkout_voucher_holds SET target_subscription='sub_test', coupon_id=$2 WHERE id=$1",
            [abandoned.id, "coupon_" + abandoned.id],
          );
          const reopen = () =>
            db.query("SELECT reserve_upgrade_voucher($1,$2,'monthly','sandbox','sub_test') AS h", [
              user,
              plan,
            ]);
          assert.equal((await reopen()).rows[0].h.id, abandoned.id);
          assert.equal((await reopen()).rows[0].h.coupon, "coupon_" + abandoned.id);
          await db.query("UPDATE vouchers SET active=false WHERE code=$1", [code]);
          await assert.rejects(reopen(), /unavailable/);
          await db.query("UPDATE vouchers SET active=true WHERE code=$1", [code]);
          assert.equal(await uses(), 0);
        }
        await settle(abandoned.id, "expired");
        assert.equal(await uses(), 0);
        const h = await reserve();
        await settle(h.id, "final");
        await settle(h.id, "final");
      }
      assert.equal(await uses(), 1);
      await assert.rejects(apply(), /unavailable/);
    }
  }
});

test("subscription confirmation, renewal links and audit are atomic and tenant scoped", async () => {
  const id = await db.query(
    "insert into spend_candidates(user_id,source,evidence_key,facts) values($1,'documents','qa-proof','{}') returning id",
    [a],
  );
  const candidate = id.rows[0].id;
  const args = [
    a,
    null,
    null,
    "Broadband",
    "Provider",
    '[["Currency","GBP"],["Amount","29"],["Frequency","monthly"]]',
    candidate,
    [],
    "2027-01-31",
  ];
  const rpc = "select save_spend_passport($1,$2,$3,$4,$5,$6,$7,$8,$9) as id";
  await assert.rejects(asUser(a, rpc, args), /permission denied/);
  const saved = (await db.query(rpc, args)).rows[0].id;
  assert.equal((await db.query(rpc, args)).rows[0].id, saved);
  assert.equal(
    (await asUser(b, "select * from spend_events where passport_id=$1", [saved])).rows.length,
    0,
  );
  assert.equal(
    (await asUser(a, "select * from spend_events where passport_id=$1", [saved])).rows.length,
    1,
  );
  assert.equal(
    (
      await db.query(
        "select count(*)::int as n from record_links where source_item_id=$1 and relationship_type='SUBSCRIPTION_RENEWAL'",
        [saved],
      )
    ).rows[0].n,
    1,
  );
  await assert.rejects(
    db.query(rpc, [a, workspace, null, "Other", "Provider", "[]", null, [], null]),
    /Workspace unavailable/,
  );
  await assert.rejects(
    db.query(rpc, [a, null, saved, "Other", "Provider", "[]", null, [item], null]),
    /Related record unavailable/,
  );
  assert.equal(
    (await asUser(b, "select * from spend_candidates where id=$1", [candidate])).rows.length,
    0,
  );
  await assert.rejects(
    asUser(a, "insert into home_items(section,title) values ('subscriptions','Bypass')"),
  );
});
test("passport and connected app allowances are independent and a consent lease expires", async () => {
  const who = "77777777-7777-4777-8777-777777777777";
  await db.query("insert into auth.users(id,email) values($1,'spend-cap@example.test')", [who]);
  for (const key of ["test-one", "test-two"])
    await db.query(
      "insert into spend_providers(key,name,config_key,tier,visible,capabilities) values($1,$1,$1,'Beta',true,'{AUTH}')",
      [key],
    );
  await db.query("select reserve_spend_connection($1,null,'test-one')", [who]);
  await assert.rejects(
    db.query("select reserve_spend_connection($1,null,'test-two')", [who]),
    /allowance reached/,
  );
  await db.query(
    "update spend_connections set expires_at=now()-interval '1 minute' where user_id=$1",
    [who],
  );
  await db.query("select reserve_spend_connection($1,null,'test-two')", [who]);
  for (let i = 0; i < 10; i++)
    await db.query("select save_spend_passport($1,null,null,'Test','Vendor','[]',null,'{}',null)", [
      who,
    ]);
  await assert.rejects(
    db.query("select save_spend_passport($1,null,null,'Test','Vendor','[]',null,'{}',null)", [who]),
    /capacity reached/,
  );
});

test("household and business seats reserve once, require the verified recipient, rotate, expire and release", async () => {
  for (const [plan, ws] of [
    ["home", null],
    ["business_starter", workspace],
  ]) {
    const owner = ws ? b : a;
    const email = (ws ? "office" : "family") + "@example.test";
    await db.query("update profiles set plan=$1,plan_source='admin' where id=$2", [plan, owner]);
    const invitee = (
      await db.query("insert into auth.users(id,email) values(gen_random_uuid(),$1) returning id", [
        email,
      ])
    ).rows[0].id;
    const token = "1".repeat(64),
      replacement = "2".repeat(64);
    const issue = (hash, address = email) =>
      db.query("select issue_member_invitation($1,$1,$2,$3,'Guest','member',null,$4) as id", [
        owner,
        ws,
        address,
        hash,
      ]);
    const id = (await issue(token)).rows[0].id;
    const dispatch = async () =>
      (
        await db.query(
          "select dispatch_id,token_hash from workspace_invitations where member_id=$1",
          [id],
        )
      ).rows[0];
    const firstDispatch = await dispatch();
    await db.query("select issue_member_invitation($1,$1,$2,$3,'Guest','member',null,$4,false)", [
      owner,
      ws,
      email,
      replacement,
    ]);
    assert.deepEqual(await dispatch(), firstDispatch);
    assert.equal(
      (
        await db.query(
          "select has_function_privilege('authenticated','public.member_email_matches(uuid,text,boolean)','execute') allowed",
        )
      ).rows[0].allowed,
      false,
    );
    const usage = async () =>
      Number((await db.query("select member_seats($1) as n", [owner])).rows[0].n);
    assert.equal(await usage(), 2);
    assert.equal((await issue(replacement)).rows[0].id, id);
    assert.equal(await usage(), 2);
    await assert.rejects(asUser(invitee, "select token_hash from workspace_invitations"));
    assert.equal(
      (await asUser(invitee, "select id from workspace_members where id=$1", [id])).rows.length,
      0,
    );
    await assert.rejects(
      db.query("select accept_member_invitation($1,$2)", [invitee, replacement]),
      /Invitation unavailable/,
    );
    await db.query("update auth.users set email_confirmed_at=now() where id=$1", [invitee]);
    const accept = (actor, hash) =>
      db.query("select accept_member_invitation($1,$2)", [actor, hash]);
    await assert.rejects(accept(owner, replacement), /Invitation unavailable/);
    await assert.rejects(accept(invitee, token), /Invitation unavailable/);
    await db.query(
      "update workspace_invitations set expires_at=now()-interval '1 second' where member_id=$1",
      [id],
    );
    assert.equal(await usage(), 1);
    await assert.rejects(accept(invitee, replacement), /Invitation unavailable/);
    await issue(token);
    const reference = (await db.query("select membership_link_reference($1) as ref", [token]))
      .rows[0].ref;
    const join = async (actor) =>
      (
        await db.query("select join_member_invitation($1,$2)->>'state' as state", [
          actor,
          reference,
        ])
      ).rows[0].state;
    assert.equal(await join(owner), "wrong_account");
    assert.equal(await join(invitee), "joined");
    assert.equal(await join(invitee), "already_joined");
    assert.equal(
      (await db.query("select membership_link_reference($1) as ref", [token])).rows[0].ref,
      reference,
    );
    await assert.rejects(accept(invitee, token), /Invitation unavailable/);
    assert.equal(await usage(), 2);
    const cap = Number(
      (await db.query("select account_entitlements($1)->'users'->>'limit' as cap", [owner])).rows[0]
        .cap,
    );
    for (let n = 2; n < cap; n++) await issue(n.toString(16).padStart(64, "0"), n + "-" + email);
    await assert.rejects(issue(replacement, "limit-" + email), /allowance reached/);
    const manage = (actor, action) =>
      db.query("select manage_workspace_member($1,$2,$3)", [actor, id, action]);
    await assert.rejects(manage(invitee, "edit"), /Administrator required/);
    await manage(owner, "deactivate");
    assert.equal(await usage(), cap - 1);
    await manage(owner, "reactivate");
    assert.equal(await usage(), cap);
    await manage(owner, "remove");
    assert.equal(await usage(), cap - 1);
    assert.equal(
      (await db.query("select id from auth.users where id=$1", [invitee])).rows.length,
      1,
    );
    await db.query("delete from workspace_members where owner_id=$1", [owner]);
  }
});

test("member writes draw on the owner's document allowance and survive access revocation", async () => {
  for (const [audience, plan] of [
    ["individual", "home"],
    ["business", "business_starter"],
  ]) {
    const makeUser = async (name) =>
      (
        await db.query(
          "insert into auth.users(id,email,email_confirmed_at) values(gen_random_uuid(),$1,now()) returning id",
          [audience + name + "@example.test"],
        )
      ).rows[0].id;
    const owner = await makeUser("owner"),
      guest = await makeUser("guest");
    await db.query(
      "update profiles set account_type=$2,plan=$3,plan_source='admin',limit_overrides=$4 where id=$1",
      [owner, audience, plan, '{"docs":3}'],
    );
    const ws =
      audience === "business"
        ? (
            await db.query("insert into workspaces(owner_id,name) values($1,'QA') returning id", [
              owner,
            ])
          ).rows[0].id
        : null;
    const id = (
      await db.query(
        "select issue_member_invitation($1,$1,$2,$3,'QA','member',null,repeat('3',64)) id",
        [owner, ws, audience + "guest@example.test"],
      )
    ).rows[0].id;
    await db.query("select accept_member_invitation($1,repeat('3',64))", [guest]);
    const add = (actor) =>
      asUser(
        actor,
        "insert into home_items(user_id,workspace_id,section,title) values($1,$2,'documents','Shared') returning id,created_by",
        [owner, ws],
      );
    await add(owner);
    const written = await add(guest);
    assert.equal(written.rows[0].created_by, guest);
    await add(guest);
    for (const actor of [owner, guest]) await assert.rejects(add(actor), /Plan capacity reached/);
    const list = (actor) =>
      asUser(actor, "select id from home_items where user_id=$1 and section='documents'", [owner]);
    assert.equal((await list(owner)).rows.length, 3);
    assert.equal((await list(guest)).rows.length, 3);
    assert.equal((await list(a)).rows.length, 0);
    await db.query("select manage_workspace_member($1,$2,'deactivate')", [owner, id]);
    assert.equal((await list(guest)).rows.length, 0);
    await db.query("select manage_workspace_member($1,$2,'reactivate')", [owner, id]);
    assert.equal((await list(guest)).rows.length, 3);
    await db.query("select manage_workspace_member($1,$2,'remove')", [owner, id]);
    assert.equal((await list(guest)).rows.length, 0);
    assert.equal((await list(owner)).rows.length, 3);
  }
});

test("owner and accepted members share one Sera ledger, with scope changes and revocation", async () => {
  for (const business of [false, true]) {
    const make = async () =>
      (
        await db.query(
          "insert into auth.users(id,email,email_confirmed_at) values(gen_random_uuid(),gen_random_uuid()::text||'@example.test',now()) returning id,email",
        )
      ).rows[0];
    const owner = await make(),
      guest = await make();
    const plan = business ? "business_starter" : "home";
    await db.query("update profiles set plan_source='admin',plan=$2,account_type=$3 where id=$1", [
      owner.id,
      plan,
      business ? "business" : "individual",
    ]);
    const ws = business
      ? (
          await db.query(
            "insert into workspaces(owner_id,name) values($1,'Sera QA') returning id",
            [owner.id],
          )
        ).rows[0].id
      : null;
    await db.query("begin");
    try {
      await db.query(
        "update plan_defaults set entitlements=jsonb_set(entitlements,'{sera_questions}',jsonb_build_object('on',true,'limit',2)) where plan_key=$1",
        [plan],
      );
      await db.query(
        "update plan_versions set entitlements=jsonb_set(entitlements,'{sera_questions}',jsonb_build_object('on',true,'limit',2)) where plan_key=$1 and status='approved'",
        [plan],
      );
      const grant = (
        await db.query(
          "select issue_member_invitation($1,$1,$2,$3,'Guest','member',null,repeat('a',64)) id",
          [owner.id, ws, guest.email],
        )
      ).rows[0].id;
      await db.query("select accept_member_invitation($1,repeat('a',64))", [guest.id]);
      const passport = await db.query(
        "select save_workspace_passport($1,$2,$3,null,'QA service','QA provider','[]'::jsonb,null,'{}'::uuid[],null) as id",
        [guest.id, owner.id, ws],
      );
      const record = await db.query("select user_id,created_by from home_items where id=$1", [
        passport.rows[0].id,
      ]);
      assert.deepEqual(record.rows[0], { user_id: owner.id, created_by: guest.id });
      const charge = (actor, account, space) =>
        db.query("select reserve_workspace_operation($1,$2,$3,'sera',1,0)", [
          actor,
          account,
          space,
        ]);
      const used = async (account) =>
        (await db.query("select membership_usage($1) usage", [account])).rows[0].usage.sera_used;
      // A native OAuth request holds capacity through code exchange. Consent remains user-bound.
      const hold = (actor, provider) =>
        db.query(
          "insert into connector_oauth_requests(state_hash,user_id,account_id,workspace_id,provider,verifier,redirect_uri) values(gen_random_uuid()::text,$1,$2,$3,$4,'qa-only','https://example.test/return')",
          [actor, owner.id, ws, provider],
        );
      await db.query("savepoint missing_policy");
      for (const table of ["plan_defaults", "plan_versions"])
        await db.query(
          `update ${table} set entitlements=entitlements-'connected_apps' where plan_key=$1`,
          [plan],
        );
      await assert.rejects(hold(guest.id, "onedrive"), { code: "MK001" });
      await db.query("rollback to savepoint missing_policy");
      for (const table of ["plan_defaults", "plan_versions"]) {
        await db.query(
          `update ${table} set entitlements=jsonb_set(entitlements,'{connected_apps}',jsonb_build_object('on',true,'limit',2)) where plan_key=$1` +
            (table === "plan_versions" ? " and status='approved'" : ""),
          [plan],
        );
      }
      await hold(owner.id, "outlook");
      await hold(guest.id, "onedrive");
      const capacity = async (id) =>
        Number((await db.query("select connected_app_usage($1) n", [id])).rows[0].n);
      assert.equal(await capacity(owner.id), 2);
      assert.equal(await capacity(guest.id), 0);
      for (const [actor, provider] of [
        [owner.id, "onedrive"],
        [guest.id, "outlook"],
      ]) {
        await db.query("savepoint cap");
        await assert.rejects(hold(actor, provider), /Connected app allowance reached/);
        await db.query("rollback to savepoint cap");
      }
      await db.query(
        "update connector_oauth_requests set claimed=true where user_id=$1 and account_id=$2",
        [guest.id, owner.id],
      );
      await db.query(
        "insert into app_user_connections(user_id,account_id,workspace_id,connector_id,connection_key_ciphertext) values($1,$2,$3,'onedrive','qa-only')",
        [guest.id, owner.id, ws],
      );
      assert.equal(await capacity(owner.id), 2);
      await db.query("select disconnect_connector($1,'onedrive')", [guest.id]);
      assert.equal(await capacity(owner.id), 1);
      await db.query("delete from connector_oauth_requests where account_id=$1", [owner.id]);
      assert.equal(await capacity(owner.id), 0);
      await charge(owner.id, owner.id, ws);
      await charge(guest.id, owner.id, ws);
      assert.equal(await used(owner.id), 2);
      assert.equal(await used(guest.id), 0);
      // Use savepoints because a rejected SQL statement aborts the current transaction.
      const denied = async (fn, message) => {
        await db.query("savepoint denied");
        await assert.rejects(fn(), message);
        await db.query("rollback to savepoint denied");
      };
      await db.query(
        "update plan_versions set entitlements=jsonb_set(entitlements,'{connected_apps}',jsonb_build_object('on',true,'limit',2)) where plan_key=$1 and status='approved'",
        [plan],
      );
      await db.query(
        "update plan_defaults set entitlements=jsonb_set(entitlements,'{connected_apps}',jsonb_build_object('on',true,'limit',2)) where plan_key=$1",
        [plan],
      );
      const reserve = (actor, account, space, provider) =>
        db.query("select reserve_workspace_connection($1,$2,$3,$4) id", [
          actor,
          account,
          space,
          provider,
        ]);
      const apps = async (account) =>
        Number((await db.query("select connected_app_usage($1) total", [account])).rows[0].total);
      const first = await reserve(owner.id, owner.id, ws, "test-one");
      await reserve(guest.id, owner.id, ws, "test-one");
      assert.equal(await apps(owner.id), 2);
      assert.equal(await apps(guest.id), 0);
      for (const actor of [owner.id, guest.id])
        await denied(
          () => reserve(actor, owner.id, ws, "test-two"),
          /Connected app allowance reached/,
        );
      await db.query("delete from spend_connections where id=$1", [first.rows[0].id]);
      assert.equal(await apps(owner.id), 1);
      await reserve(guest.id, guest.id, null, "test-one");
      assert.equal(await apps(guest.id), 1);
      await reserve(owner.id, owner.id, ws, "test-two");
      for (const actor of [owner.id, guest.id])
        await denied(() => charge(actor, owner.id, ws), /Monthly quota reached/);
      await charge(guest.id, guest.id, null);
      assert.equal(await used(guest.id), 1);
      assert.equal(await used(owner.id), 2);
      for (const action of ["deactivate", "reactivate", "remove"]) {
        await db.query("select manage_workspace_member($1,$2,$3)", [owner.id, grant, action]);
        if (action !== "reactivate") {
          await denied(() => charge(guest.id, owner.id, ws), /Workspace unavailable/);
          await denied(() => reserve(guest.id, owner.id, ws, "test-two"), /Workspace unavailable/);
        }
      }
    } finally {
      await db.query("rollback");
    }
  }
});

test("temporary credentials rotate only for the provisioned account and retire atomically on private password change", async () => {
  const owner = (
    await db.query(
      "insert into auth.users(id,email) values(gen_random_uuid(),'password-owner@example.test') returning id",
    )
  ).rows[0].id;
  await db.query("update profiles set plan='family',plan_source='admin' where id=$1", [owner]);
  const email = "password-member@example.test";
  let ref = crypto.randomUUID();
  const verifier = "a".repeat(64),
    link = "e".repeat(64),
    envelope = "Q".repeat(80);
  async function issue(resend) {
    return (
      await db.query(
        "select prepare_member_delivery($1,$1,null,$2,'QA','member',null,$3,$4,$5,$6,$7) issued",
        [
          owner,
          email,
          resend,
          ref,
          crypto.randomUUID().replaceAll("-", "").repeat(2),
          envelope,
          verifier,
        ],
      )
    ).rows[0].issued;
  }
  const first = await issue(false);
  assert.equal(first.provision, true);
  assert.equal(
    (await db.query("select * from matrixkeep_mail.claim_invitation_delivery($1,$2)", [ref, link]))
      .rows.length,
    0,
  );
  const user = (
    await db.query(
      "insert into auth.users(id,email,raw_app_meta_data,encrypted_password) values(gen_random_uuid(),$1,jsonb_build_object('mk_onboarding_member',$2::text),'bootstrap') returning id",
      [email, first.member],
    )
  ).rows[0].id;
  await db.query("select finish_member_provisioning($1)", [first.member]);
  const old = ref;
  ref = crypto.randomUUID();
  assert.equal((await issue(true)).member, first.member);
  await db.query("select finish_member_provisioning($1)", [first.member]);
  assert.equal(
    (
      await db.query(
        "select count(*)::int n from matrixkeep_mail.invitation_credentials where dispatch_id=$1",
        [old],
      )
    ).rows[0].n,
    0,
  );
  assert.equal(
    (await db.query("select * from matrixkeep_mail.claim_invitation_delivery($1,$2)", [ref, link]))
      .rows[0].envelope,
    envelope,
  );
  await db.query("select matrixkeep_mail.finish_membership_message($1,true)", [ref]);
  assert.equal(
    (
      await db.query(
        "select count(*)::int n from matrixkeep_mail.invitation_credentials where dispatch_id=$1",
        [ref],
      )
    ).rows[0].n,
    0,
  );
  const check = async (proof, change) =>
    (
      await db.query("select check_member_password($1,$2,$3,$4,$5) result", [
        ref,
        email,
        proof,
        link,
        change,
      ])
    ).rows[0].result;
  assert.equal((await check("b".repeat(64), false)).state, "invalid");
  const challenge = await check(verifier, true);
  assert.equal(challenge.identity, user);
  const change = async (nonce) =>
    db.transaction(async (tx) => {
      await tx.query("update auth.users set encrypted_password='private' where id=$1", [user]);
      await tx.query(
        "update auth.users set raw_app_meta_data=jsonb_build_object('mk_onboarding_member',$2::text,'mk_password_change',$3::text) where id=$1",
        [user, first.member, nonce],
      );
    });
  await assert.rejects(change(crypto.randomUUID()), /setup unavailable/);
  await change(challenge.nonce);
  assert.equal((await check(verifier, true)).state, "ordinary");
  assert.equal(
    (await db.query("select raw_app_meta_data as meta from auth.users where id=$1", [user])).rows[0]
      .meta.mk_onboarding_member,
    undefined,
  );
  ref = crypto.randomUUID();
  assert.equal((await issue(true)).provision, false);
  assert.equal(
    (await db.query("select * from matrixkeep_mail.claim_invitation_delivery($1,$2)", [ref, link]))
      .rows[0].envelope,
    null,
  );
});

test("Help CMS restricts editing and customer reads by publication and audience", async () => {
  const {
    rows: [category],
  } = await asUser(
    b,
    "insert into help_categories(name,slug,published) values('Help QA','help-qa',true) returning id",
  );
  const {
    rows: [article],
  } = await asUser(
    b,
    "insert into help_articles(category_id,title,slug,summary,body,audience,published) values($1,'Guide','guide-qa','Summary','Body','business',false) returning id,updated_by",
    [category.id],
  );
  assert.equal(article.updated_by, b);
  const read = () => asUser(a, "select title from help_articles where id=$1", [article.id]);
  assert.equal((await read()).rows.length, 0);
  await assert.rejects(
    asUser(a, "insert into help_categories(name,slug) values('Forbidden','forbidden-qa')"),
    /row-level security/,
  );
  assert.equal(
    (
      await asUser(a, "update help_articles set published=true where id=$1 returning id", [
        article.id,
      ])
    ).rows.length,
    0,
  );
  await db.query("update profiles set account_type='business' where id=$1", [a]);
  await asUser(b, "update help_articles set title='Updated',published=true where id=$1", [
    article.id,
  ]);
  assert.equal((await read()).rows[0].title, "Updated");
  await asUser(b, "update help_articles set audience='individual' where id=$1", [article.id]);
  assert.equal((await read()).rows.length, 0);
  await asUser(b, "update help_articles set audience='all' where id=$1", [article.id]);
  await asUser(b, "update help_categories set published=false where id=$1", [category.id]);
  assert.equal((await read()).rows.length, 0);
  await assert.rejects(
    asUser(b, "delete from help_categories where id=$1", [category.id]),
    /foreign key/,
  );
  await asUser(b, "delete from help_articles where id=$1", [article.id]);
  await asUser(b, "delete from help_categories where id=$1", [category.id]);
});
