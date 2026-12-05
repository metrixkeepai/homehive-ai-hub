import assert from "node:assert/strict";
const env = process.env;
assert.equal(env.APP_ENV, "staging");
assert.equal(env.NANGO_ENVIRONMENT, "dev");
assert.equal(new URL(env.SUPABASE_URL).origin, "https://cdfpupivjjamhvmfcvry.supabase.co");
const project = await fetch(
  "http://metadata.google.internal/computeMetadata/v1/project/project-id",
  { headers: { "Metadata-Flavor": "Google" } },
);
assert.equal(await project.text(), "matrixkeep-staging");
async function request(url, headers, body, method) {
  const r = await fetch(url, {
    method: method ?? (body ? "POST" : "GET"),
    body: body ? JSON.stringify(body) : undefined,
    headers: { "Content-Type": "application/json", ...headers },
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) throw Error("HTTP " + r.status);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
const nango = async (path, body) =>
  (
    await request(
      "https://api.nango.dev" + path,
      { authorization: "Bearer " + env.NANGO_API_KEY },
      body,
    )
  ).data;
const db = (path, body, method, replace = false) =>
  request(
    env.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/" + path,
    {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY,
      Prefer: method
        ? "return=minimal"
        : "resolution=" + (replace ? "merge" : "ignore") + "-duplicates",
    },
    body,
    method,
  );
assert.equal((await nango("/integrations/matrixkeep-github-staging")).provider, "github");
const list = await nango("/providers"),
  definitions = await nango("/integrations");
assert(
  Array.isArray(list) &&
    list.length > 1000 &&
    list.length < 20000 &&
    Array.isArray(definitions) &&
    definitions.length >= 76,
);
async function scan(table, fields) {
  const all = new Map();
  for (let offset = 0; offset < 25000; offset += 500) {
    const rows = await db(table + "?select=" + fields + "&order=key&limit=500&offset=" + offset);
    for (const row of rows) all.set(row.key, row);
    if (rows.length < 500) return all;
  }
  throw Error("Unexpected inventory size");
}
const prior = await scan("spend_providers", "key,visible,config_key,name"),
  registry = await scan("finops_registry", "key,expanded,metadata");
const native =
  /(^|[-_.])(gmail|outlook|google-mail|microsoft-mail|google-drive|google-calendar|onedrive|one-drive)([-_.]|$)/i;
const entries = new Map(),
  added = [],
  seen = new Set();
const date = new Date().toISOString();
for (const p of list) {
  const key = p.name;
  assert(typeof key === "string" && /^[a-zA-Z0-9_.-]{1,100}$/.test(key));
  if (seen.has(key)) continue;
  seen.add(key);
  if (native.test(key) || prior.get(key)?.visible === false) continue;
  const name = p.display_name ?? p.displayName ?? key;
  const auth = p.auth_mode ?? p.authMode ?? null;
  const categories = Array.isArray(p.categories)
    ? p.categories.filter((x) => typeof x === "string")
    : [];
  const metadata = {
    name,
    auth,
    categories,
    docs: typeof p.docs === "string" ? p.docs : null,
    deprecated: p.deprecated === true,
  };
  entries.set(key, {
    key,
    metadata,
    expanded: registry.get(key)?.expanded ?? !prior.has(key),
    reviewed_at: date,
    absent: metadata.deprecated,
  });
  if (!prior.has(key))
    added.push({ key, name, auth_type: auth, categories, visible: !metadata.deprecated });
}
for (const [key, name, category] of [
  ["mk-azure-billing", "Microsoft Azure", "cloud"],
  ["mk-google-cloud-billing", "Google Cloud", "cloud"],
  ["mk-vertex", "Vertex AI", "ai"],
  ["mk-bedrock", "Amazon Bedrock", "ai"],
  ["mk-azure-openai", "Azure OpenAI", "ai"],
  ["mk-huggingface", "Hugging Face", "ai"],
  ["mk-together", "Together AI", "ai"],
]) {
  if ([...entries.values()].some((e) => e.metadata.name.toLowerCase() === name.toLowerCase()))
    continue;
  entries.set(key, {
    key,
    expanded: true,
    metadata: { name, auth: null, categories: [category], evidenceOnly: true },
    reviewed_at: date,
    absent: false,
  });
  if (!prior.has(key))
    added.push({ key, name, categories: [category], auth_type: null, visible: true });
}
for (const [key, p] of registry)
  if (!entries.has(key) && !seen.has(key))
    entries.set(key, { ...p, absent: true, reviewed_at: date });
async function batch(name, rows, replace) {
  for (let i = 0; i < rows.length; i += 100)
    await db(name + "?on_conflict=key", rows.slice(i, i + 100), undefined, replace);
}
await batch("finops_registry", [...entries.values()], true);
await batch("spend_providers", added, false);
let created = 0;
for (const key of [
  "github-pat",
  "elevenlabs",
  "groqcloud",
  "mistral-ai",
  "openai-admin",
  "anthropic-admin",
  "render",
  "railway",
  "supabase",
  "together-ai",
  "hugging-face",
  "deepgram",
  "replicate",
  "cohere",
  "pinecone",
  "posthog",
  "resend",
  "digitalocean-api-key",
]) {
  const p = entries.get(key);
  if (!p || p.absent || p.metadata.auth !== "API_KEY" || prior.get(key)?.config_key) continue;
  const id = "matrixkeep-" + key + "-staging";
  if (definitions.some((d) => d.provider === key && d.unique_key !== id)) continue;
  if (!definitions.some((d) => d.unique_key === id)) {
    await nango("/integrations", {
      unique_key: id,
      provider: key,
      display_name: "MatrixKeep " + p.metadata.name + " Staging",
      forward_webhooks: false,
    });
    created++;
  }
  const actual = await nango("/integrations/" + id);
  assert.equal(actual.unique_key, id);
  assert.equal(actual.provider, key);
  const ready =
    ["elevenlabs", "github-pat"].includes(key) &&
    Array.isArray(actual.missing_fields) &&
    !actual.missing_fields.length;
  await db(
    "spend_providers?key=eq." + key + "&config_key=is.null&visible=eq.true&tier=eq.Coming%20soon",
    {
      config_key: id,
      auth_setup: "per_user",
      tier: "Available",
      capabilities: ready ? ["AUTH"] : [],
    },
    "PATCH",
  );
}
await db(
  "release_qa_checks?on_conflict=run_id,check_name",
  [
    {
      run_id: "finops-" + env.QA_RUN,
      check_name: "Catalogue " + env.PASS,
      outcome: JSON.stringify({
        discovered: list.length,
        unique: seen.size,
        added: added.length,
        created,
        definitions: definitions.length,
      }),
    },
  ],
  undefined,
  true,
);
