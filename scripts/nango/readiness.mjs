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
  if (!r.ok) {
    if (body?.provider === "aws-sigv4") {
      const details = (await r.text()).toLowerCase();
      const hints = [
        "invalid",
        "unsupported",
        "credentials",
        "service",
        "integration_config",
        "unrecognized",
        "aws_sigv4",
        "required",
        "sts",
        "plan",
        "unknown",
        "prohibited",
        "disabled",
        "unique_key",
        "provider",
      ].filter((k) => details.includes(k));
      throw Error("HTTP " + r.status + " " + hints.join(" "));
    }
    throw Error("HTTP " + r.status);
  }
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
// Explicit staging release check for the owner's live acceptance session.
// Log only configuration status and response shape. Financial amounts, identifiers,
// credentials, response bodies and upstream request identifiers never enter Actions logs.
if (env.PASS === "finops-source-check") {
  const checks = [];
  const record = (check_name, outcome) =>
    checks.push({ run_id: "source-" + env.QA_RUN, check_name, outcome });
  const definition = await nango("/integrations/matrixkeep-aws-sigv4-staging");
  assert.equal(definition.provider, "aws-sigv4");
  const config = definition.integration_config || {};
  const arn = config.trustedPrincipalArn || config.trusted_principal_arn;
  record(
    "AWS broker",
    JSON.stringify({
      mode: ["builtin", "custom"].includes(config.stsMode) ? config.stsMode : "unreported",
      s3: config.service === "s3",
      missing: Array.isArray(definition.missing_fields) ? definition.missing_fields.length : null,
      trustedPrincipal:
        typeof arn === "string" &&
        /^arn:aws:iam::[0-9]{12}:(role|user)\/[a-zA-Z0-9+=,.@_/-]+$/.test(arn)
          ? arn
          : "unreported",
    }),
  );
  const profiles = await db("profiles?select=id&account_type=eq.business&org_name=eq.zai%20Ltd");
  assert.equal(profiles.length, 1);
  const u = profiles[0].id;
  const connections = await db(
    "spend_connections?select=id,remote_id,config_key&workspace_id=is.null&user_id=eq." +
      u +
      "&account_id=eq." +
      u +
      "&status=eq.connected&provider=eq.openai-admin",
  );
  assert.equal(connections.length, 1);
  const c = connections[0];
  const jobs = await db(
    "finops_jobs?select=approved_remote,recurring,success,stats&connection=eq." + c.id,
  );
  assert.ok(jobs.length === 1 && jobs[0].recurring && jobs[0].approved_remote === c.remote_id);
  assert.equal(c.config_key, "matrixkeep-openai-admin-staging");
  const start = Math.floor(
    Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1) / 1000,
  );
  const compare = Boolean(jobs[0].success);
  const day = new Date(start * 1000).toISOString().slice(0, 10);
  const moneyUnits = (value) => {
    const str = Number(value).toFixed(12);
    if (!/^-?\d+\.\d{12}$/.test(str)) throw Error("Invalid currency value");
    return BigInt(str.replace(".", ""));
  };
  const sum = (map, key, amount) => map.set(key, (map.get(key) || 0n) + moneyUnits(amount));
  const currentJob = jobs[0];
  for (const [label, path] of [
    ["costs", "costs"],
    ["usage", "usage/completions"],
  ]) {
    try {
      const r = await fetch(
        "https://api.nango.dev/proxy/v1/organization/" +
          path +
          "?start_time=" +
          start +
          (compare
            ? label === "costs"
              ? "&limit=31&group_by=line_item&group_by=project_id"
              : "&limit=31&bucket_width=1d&group_by=model"
            : "&limit=1"),
        {
          headers: {
            Authorization: "Bearer " + env.NANGO_API_KEY,
            "Provider-Config-Key": c.config_key,
            "Connection-Id": c.remote_id,
          },
          signal: AbortSignal.timeout(45000),
          redirect: "error",
        },
      );
      const payload = await r.json().catch(() => null);
      const codes = [
        payload?.error?.code,
        payload?.error?.type,
        payload?.code,
        payload?.type,
        payload?.error?.payload?.error?.code,
      ];
      const known = [
        "insufficient_quota",
        "organization_spend_limit_exceeded",
        "rate_limit_exceeded",
        "invalid_api_key",
        "invalid_request_error",
        "invalid_connection",
        "proxy_request_failed",
        "permission_denied",
        "server_error",
      ];
      const retryAfter = r.headers.get("retry-after");
      record(
        "OpenAI " + label,
        JSON.stringify({
          status: r.status,
          code: known.find((x) => codes.includes(x)) || null,
          retrySeconds: retryAfter && /^\d{1,7}$/.test(retryAfter) ? Number(retryAfter) : null,
          buckets: Array.isArray(payload?.data) ? payload.data.length : null,
          records: Array.isArray(payload?.data)
            ? payload.data.reduce(
                (n, b) => n + (Array.isArray(b.results) ? b.results.length : 0),
                0,
              )
            : null,
        }),
      );
      if (!r.ok) break;
      if (compare && payload?.has_more === false && Array.isArray(payload?.data)) {
        if (label === "costs") {
          const fromProvider = new Map(),
            fromLedger = new Map();
          for (const bucket of payload.data) {
            const date = new Date(bucket.start_time * 1000).toISOString().slice(0, 10);
            for (const v of bucket.results)
              sum(fromProvider, date + "/" + v.amount.currency.toUpperCase(), v.amount.value);
          }
          let offset = 0;
          for (;;) {
            const rows = await db(
              "finops_rows?select=item&provider=eq.openai-admin&source=eq.Provider&retired=is.null&workspace_id=is.null&user_id=eq." +
                u +
                "&item->>day=gte." +
                day +
                "&item->>kind=eq.Incurred&order=id&limit=250&offset=" +
                offset,
            );
            for (const { item } of rows)
              sum(fromLedger, item.day + "/" + item.currency, item.amount);
            if (rows.length < 250) break;
            offset += rows.length;
          }
          const keys = new Set([...fromProvider.keys(), ...fromLedger.keys()]);
          record(
            "OpenAI daily incurred cost reconciliation",
            JSON.stringify({
              dateCurrencyGroups: keys.size,
              mismatched: [...keys].filter((key) => fromProvider.get(key) !== fromLedger.get(key))
                .length,
            }),
          );
        } else {
          const totals = { input_tokens: 0n, output_tokens: 0n, num_model_requests: 0n };
          for (const bucket of payload.data)
            for (const row of bucket.results)
              for (const name of Object.keys(totals)) totals[name] += BigInt(row[name]);
          const matches =
            currentJob.stats["Completion input tokens"] === String(totals.input_tokens) &&
            currentJob.stats["Completion output tokens"] === String(totals.output_tokens) &&
            currentJob.stats["Completion requests"] === String(totals.num_model_requests);
          record(
            "OpenAI completion usage reconciliation",
            matches ? "MATCH" : "CHANGED_OR_MISMATCH",
          );
        }
      }
    } catch (e) {
      record("OpenAI " + label, e.name === "TimeoutError" ? "Timed out" : "Transport unavailable");
      break;
    }
  }
  // Recover a historical throttling reason only from the same authorised connection.
  // Only recognised provider codes leave this process.
  try {
    let session;
    let rpcId = 0;
    async function rpc(method, params) {
      const r = await fetch("https://api.nango.dev/mcp", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + env.NANGO_API_KEY,
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          ...(session ? { "Mcp-Session-Id": session } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
        signal: AbortSignal.timeout(15000),
        redirect: "error",
      });
      if (!r.ok) throw Error("Observability unavailable");
      session = r.headers.get("mcp-session-id") || session;
      const body = await r.text();
      const response = JSON.parse(
        body.trim().startsWith("{")
          ? body
          : body
              .split("\n")
              .find((line) => line.startsWith("data:"))
              ?.slice(5) || "{}",
      );
      if (response.error || !response.result || response.result.isError)
        throw Error("Observability unavailable");
      return response.result;
    }
    await rpc("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "MatrixKeep staging verification", version: "1" },
    });
    const available = await rpc("tools/list", {});
    if (
      !["logs_list_operations", "logs_get_operation"].every((name) =>
        available.tools?.some((t) => t.name === name),
      )
    )
      throw Error("Observability unavailable");
    const data = await rpc("tools/call", {
      name: "logs_list_operations",
      arguments: {
        operations: [{ type: "proxy" }],
        integrations: [c.config_key],
        connections: [c.remote_id],
        period: { from: "2026-12-10T14:20:00Z", to: "2026-12-10T14:26:00Z" },
      },
    });
    const list = JSON.stringify(data);
    if (!list.includes(c.remote_id) || !list.includes(c.config_key))
      throw Error("Operation scope unverified");
    const id = list.match(/\b[0-9]{13}_[a-zA-Z0-9]+\b/)?.[0];
    if (!id) throw Error("No historical operation");
    const op = await rpc("tools/call", {
      name: "logs_get_operation",
      arguments: { operationId: id, messages: { limit: 12 } },
    });
    const decoded = JSON.stringify(op);
    const category = [
      "rate_limit_exceeded",
      "insufficient_quota",
      "organization_spend_limit_exceeded",
    ].find((x) => decoded.includes(x));
    record(
      "Historical OpenAI throttle",
      /\b429\b/.test(decoded)
        ? category || "HTTP 429; provider subtype unreported"
        : "No verified HTTP 429 detail",
    );
  } catch {
    record("Historical OpenAI throttle", "Historical reason unavailable");
  }
  await db("release_qa_checks", checks);
  console.log("Read-only staging source checks recorded.");
  process.exit(0);
}
assert.equal((await nango("/integrations/matrixkeep-github-staging")).provider, "github");
if (env.PASS === "openai-readiness") {
  const key = "openai-admin";
  const config = "matrixkeep-openai-admin-staging";
  const definition = await nango("/integrations/" + config);
  assert.equal(definition.provider, key);
  assert.equal(definition.unique_key, config);
  assert.deepEqual(definition.missing_fields, []);
  const session = await nango("/connect/sessions", {
    allowed_integrations: [config],
    tags: { end_user_id: "matrixkeep-staging-readiness" },
  });
  assert.equal(new URL(session.connect_link).origin, "https://connect.nango.dev");
  const target = "spend_providers?key=eq." + key + "&config_key=eq." + config + "&visible=eq.true";
  const [row] = await db(target + "&select=capabilities");
  assert.ok(row);
  if (!row.capabilities.includes("AUTH")) {
    assert.deepEqual(row.capabilities, []);
    await db(
      target + "&capabilities=eq." + encodeURIComponent("{}"),
      {
        capabilities: ["AUTH"],
        auth_setup: "per_user",
        tier: "Beta",
      },
      "PATCH",
    );
  }
  const [published] = await db(target + "&select=capabilities");
  assert.ok(published.capabilities.includes("AUTH"));
  console.log("Restricted OpenAI connection initiation verified. Billing awaits customer consent.");
  process.exit(0);
}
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
const wave = JSON.parse((await import("node:fs")).readFileSync("/wave.json"));
const apps = await scan("spend_providers", "key,capabilities,config_key,auth_setup");
for (const key of ["aws-sigv4", "azure-blob-storage", "google-cloud-storage"]) {
  const id = "matrixkeep-" + key + "-staging";
  if (!definitions.some((d) => d.unique_key === id)) {
    const body = {
      unique_key: id,
      provider: key,
      display_name: "MatrixKeep " + key + " staging",
      forward_webhooks: false,
      ...(key === "aws-sigv4" ? { integration_config: { service: "s3", stsMode: "builtin" } } : {}),
    };
    try {
      if (key !== "aws-sigv4")
        try {
          await nango("/integrations", { ...body, credentials: { type: "NANGO_MANAGED" } });
        } catch {
          await nango("/integrations", body);
        }
      else await nango("/integrations", body);
    } catch (e) {
      await db("release_qa_checks", [
        {
          run_id: "setup-" + env.QA_RUN,
          check_name: key,
          outcome: e.message.startsWith("HTTP ") ? e.message : "unavailable",
        },
      ]);
      continue;
    }
    definitions.push({ provider: key, unique_key: id });
  }
  apps.set(key, { config_key: id, capabilities: ["AUTH"], auth_setup: "custom" });
}
for (const d of definitions) {
  const key = d.provider,
    id = d.unique_key;
  const a = apps.get(key);
  const actual = await nango("/integrations/" + encodeURIComponent(id));
  const missing = (actual.missing_fields ?? ["unknown"]).map((x) =>
    typeof x === "string" ? x : "configuration",
  );
  const mode = actual.credentials?.type ?? a?.auth_setup;
  let probe = "blocked";
  if (
    a?.config_key === id &&
    !missing.length &&
    (a.capabilities.includes("AUTH") ||
      wave.scopes[key] ||
      ["posthog", "resend", "deepgram"].includes(key))
  ) {
    try {
      const r = await nango("/connect/sessions", {
        allowed_integrations: [id],
        tags: { end_user_id: "matrixkeep-staging-readiness" },
        ...(wave.scopes[key]
          ? {
              integrations_config_defaults: {
                [id]: { connection_config: { oauth_scopes_override: wave.scopes[key] } },
              },
            }
          : {}),
      });
      probe = new URL(r.connect_link).origin === "https://connect.nango.dev" ? "pass" : "invalid";
    } catch (e) {
      probe = String(e.message).match(/HTTP \d+/)?.[0] ?? "error";
    }
  }
  await db(
    "release_qa_checks?on_conflict=run_id,check_name",
    [
      {
        run_id: "readiness-" + env.QA_RUN,
        check_name: id,
        outcome: JSON.stringify({ key, missing, mode, probe }),
      },
    ],
    undefined,
    true,
  );
}
