import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import wave from "./staging-wave.json" with { type: "json" };

export async function provisionStaging() {
  const env = process.env;
  assert.equal(env.APP_ENV, "staging");
  assert.equal(env.NANGO_ENVIRONMENT, "dev");
  assert.equal(new URL(env.SUPABASE_URL).origin, "https://cdfpupivjjamhvmfcvry.supabase.co");
  const project = await fetch(
    "http://metadata.google.internal/computeMetadata/v1/project/project-id",
    { headers: { "Metadata-Flavor": "Google" } },
  );
  assert.equal(await project.text(), "matrixkeep-staging");
  assert.ok(env.NANGO_API_KEY);
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });
  const call = async (path, body, attempt = 0) => {
    const response = await fetch("https://api.nango.dev" + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: { Authorization: "Bearer " + env.NANGO_API_KEY, "Content-Type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    });
    if (response.status === 429 && attempt < 4) {
      const wait = Number(response.headers.get("retry-after")) || 2 ** attempt;
      await new Promise((resolve) => setTimeout(resolve, Math.min(60, Math.max(1, wait)) * 1000));
      return call(path, body, attempt + 1);
    }
    const payload = await response.json();
    return { status: response.status, data: payload.data, error: payload.error?.message };
  };
  const ok = (result, action) => {
    if (result.status !== 200 && result.status !== 201)
      throw Error(action + " HTTP " + result.status);
    return result.data;
  };
  const reference = ok(
    await call("/integrations/matrixkeep-github-staging"),
    "Verify staging environment",
  );
  assert.equal(reference.provider, "github");
  assert.equal(reference.unique_key, "matrixkeep-github-staging");
  const catalogue = new Map(ok(await call("/providers"), "Load providers").map((p) => [p.name, p]));
  const definitions = new Map(
    ok(await call("/integrations"), "List definitions").map((d) => [d.unique_key, d]),
  );
  const selection = await db
    .from("spend_providers")
    .select("key,name,visible,config_key,tier,auth_type,auth_setup,capabilities")
    .in("key", wave.providers.split(" "));
  assert.ifError(selection.error);
  const counts = { created: 0, verified: 0, ready: 0, setup: 0 };
  for (const row of selection.data) {
    const p = catalogue.get(row.key);
    if (!p || !row.visible) continue;
    const id = "matrixkeep-" + row.key + "-staging";
    if (row.config_key && row.config_key !== id) continue;
    const mode = p.auth_mode ?? p.authMode;
    const oauth = ["OAUTH1", "OAUTH2", "APP"].includes(mode);
    let managed = row.auth_setup === "managed" || row.key === "github";
    if (!definitions.has(id)) {
      const body = {
        unique_key: id,
        provider: row.key,
        display_name: "MatrixKeep " + row.name + " Staging",
        forward_webhooks: false,
      };
      let result = await call(
        "/integrations",
        oauth ? { ...body, credentials: { type: "NANGO_MANAGED" } } : body,
      );
      managed = oauth && [200, 201].includes(result.status);
      if (
        oauth &&
        result.status === 400 &&
        /no nango.provided developer app|missing credentials|no shared credentials/i.test(
          result.error ?? "",
        )
      )
        result = await call("/integrations", body);
      if (
        result.status === 400 &&
        /missing credentials|integration.config|developer app/i.test(result.error ?? "")
      ) {
        const pending = await db
          .from("spend_providers")
          .update({ auth_setup: "custom", tier: "Available" })
          .eq("key", row.key)
          .is("config_key", null)
          .eq("tier", "Coming soon");
        assert.ifError(pending.error);
        counts.setup++;
        continue;
      }
      if (![200, 201].includes(result.status)) {
        const raced = await call("/integrations/" + id);
        if (raced.status !== 200) throw Error("Provision " + row.key + " HTTP " + result.status);
      } else counts.created++;
    }
    const actual = ok(await call("/integrations/" + id), "Verify " + row.key);
    assert.equal(actual.unique_key, id);
    assert.equal(actual.provider, row.key);
    counts.verified++;
    if (row.key === "github") {
      assert.ifError(
        (
          await db
            .from("spend_providers")
            .update({ auth_setup: "managed", tier: "MatrixKeep Certified" })
            .eq("key", row.key)
            .eq("config_key", id)
        ).error,
      );
      continue;
    }
    managed ||= actual.credentials?.type === "NANGO_MANAGED";
    const missing = actual.missing_fields;
    const perUser = ["API_KEY", "BASIC"].includes(mode);
    const ready =
      Array.isArray(missing) && !missing.length && (perUser || (managed && !!wave.scopes[row.key]));
    const setup = managed ? "managed" : perUser ? "per_user" : "custom";
    // A later governance decision survives subsequent provisioning runs.
    const patch = { auth_setup: setup, config_key: id };
    if (row.auth_setup === null && !row.config_key && row.tier === "Coming soon") {
      patch.tier = "Available";
      patch.capabilities = ready ? ["AUTH", ...(wave.reads[row.key] ?? [])] : [];
    }
    if (ready && row.capabilities.includes("AUTH") && wave.reads[row.key])
      patch.capabilities = [...new Set([...row.capabilities, ...wave.reads[row.key]])];
    let update = db
      .from("spend_providers")
      .update(patch)
      .eq("key", row.key)
      .eq("tier", row.tier)
      .eq("visible", true);
    update = row.config_key
      ? update.eq("config_key", row.config_key)
      : update.is("config_key", null);
    assert.ifError((await update).error);
    counts[ready ? "ready" : "setup"]++;
  }
  assert.ok(counts.verified > 0, "No staging mappings verified");
  console.info("Staging Nango definitions", counts);
  return counts;
}
