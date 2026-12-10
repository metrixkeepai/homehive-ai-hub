import { createHmac, timingSafeEqual } from "node:crypto";
import { readProvider } from "./spend-provider-read";
import wave from "../../scripts/nango/staging-wave.json";
import { z } from "zod";
import { spendDb, spendAccess } from "./spend.server";
export const stagingNango = () =>
  process.env["APP_ENV"] === "staging" &&
  process.env["EXPECTED_SUPABASE_REF"] === "cdfpupivjjamhvmfcvry";
export class NangoThrottle extends Error {
  constructor(
    category: string,
    readonly retryAfterMs: number,
  ) {
    super("Provider request failed (429). " + category);
  }
}
export async function nango(path: string, init: RequestInit = {}) {
  const key = process.env["NANGO_API_KEY"];
  if (!stagingNango() || !key) throw Error("Staging provider configuration required.");
  const headers = new Headers(init.headers);
  headers.set("authorization", "Bearer " + key);
  headers.set("content-type", "application/json");
  const r = await fetch("https://api.nango.dev" + path, {
    ...init,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(path.startsWith("/proxy/v1/organization/") ? 45000 : 15000),
  });
  if (r.status === 429 && path.startsWith("/proxy/v1/organization/")) {
    const payload = await r.json().catch(() => null);
    const reported = [payload?.error?.code, payload?.error?.type, payload?.code, payload?.type];
    const known = [
      "insufficient_quota",
      "organization_spend_limit_exceeded",
      "rate_limit_exceeded",
    ];
    const category = known.find((code) => reported.includes(code)) ?? "rate_or_quota_limit";
    const delay = r.headers.get("retry-after");
    const ms =
      delay && /^\d+$/.test(delay) ? Number(delay) * 1000 : Date.parse(delay || "") - Date.now();
    throw new NangoThrottle(
      category,
      Number.isFinite(ms) ? Math.min(7 * 86400000, Math.max(0, ms)) : 0,
    );
  }
  if (!r.ok && !(init.method === "DELETE" && r.status === 404))
    throw Error("Provider request failed (" + r.status + ").");
  return r;
}
const provider = z.object({
  name: z.string().regex(/^[\w.-]+$/),
  display_name: z.string(),
  categories: z.array(z.string()).optional(),
  auth_mode: z.string(),
});
export async function syncCatalogue() {
  const result = z
    .object({ data: z.array(provider) })
    .parse(await (await nango("/providers")).json());
  result.data = result.data.filter(
    (p) =>
      !/(^|[-_.])(gmail|outlook|google-mail|microsoft-mail|google-drive|google-calendar|onedrive|one-drive)([-_.]|$)/i.test(
        p.name,
      ),
  );
  for (let i = 0; i < result.data.length; i += 100) {
    const r = await spendDb.from("spend_providers").upsert(
      result.data.slice(i, i + 100).map((v) => ({
        key: v.name,
        name: v.display_name,
        categories: v.categories ?? [],
        auth_type: v.auth_mode,
        updated_at: new Date().toISOString(),
      })),
      { onConflict: "key" },
    );
    if (r.error) throw Error("Catalogue update failed.");
  }
  return result.data.length;
}
export async function verifyConfig(provider: string, config: string) {
  const reply = await (await nango("/integrations/" + encodeURIComponent(config))).json();
  const data = z
    .object({ data: z.object({ unique_key: z.literal(config), provider: z.literal(provider) }) })
    .safeParse(reply);
  if (!data.success) throw Error("This staging integration belongs to a different provider.");
}
function consentDefaults(provider: string, config: string) {
  const scope =
    provider === "digitalocean"
      ? "billing:read"
      : provider === "google-cloud-storage"
        ? "https://www.googleapis.com/auth/devstorage.read_only"
        : provider === "azure-blob-storage"
          ? "offline_access https://storage.azure.com/.default"
          : (wave.scopes as Record<string, string>)[provider];
  if (!scope) return {};
  return {
    integrations_config_defaults: {
      [config]: { connection_config: { oauth_scopes_override: scope } },
    },
  };
}
function consentUrl(response: unknown) {
  const result = z.object({ data: z.object({ connect_link: z.url() }) }).parse(response);
  const url = new URL(result.data.connect_link);
  if (url.origin !== "https://connect.nango.dev" || url.username || url.password)
    throw Error("Invalid consent destination.");
  return url.href;
}
export async function startConsent(user: string, ws: string | null, key: string, account = user) {
  await spendAccess(user, ws, "connected_apps", account);
  const permission = await spendDb
    .from("finops_catalogue")
    .select("expanded,absent")
    .eq("key", key)
    .single();
  if (
    !permission.data ||
    permission.data.absent ||
    key === "anthropic-admin" ||
    (permission.data.expanded &&
      !(await (await import("./finops.server")).flag(user, "catalogue", ws, account)))
  )
    throw Error("Provider unavailable");

  const p = await spendDb
    .from("spend_providers")
    .select("config_key")
    .eq("key", key)
    .eq("visible", true)
    .single();
  if (p.error || !p.data?.config_key) throw Error("Provider is not configured.");
  const { data: lease, error } = await spendDb.rpc("reserve_workspace_connection", {
    _actor: user,
    _account: account,
    _workspace: ws,
    _provider: key,
  });
  if (error?.message.includes("Connected app allowance reached"))
    throw Error(
      "Your connected-app allowance is full. Disconnect an app or upgrade your plan to connect another.",
    );
  if (error)
    throw Error("This connection could not be reserved. Check for an existing connection.");
  try {
    const result = await (
      await nango("/connect/sessions", {
        method: "POST",
        body: JSON.stringify({
          allowed_integrations: [p.data.config_key],
          ...consentDefaults(key, p.data.config_key),
          tags: { end_user_id: user, organization_id: ws ?? account, matrixkeep_lease: lease },
        }),
      })
    ).json();
    return consentUrl(result);
  } catch (e) {
    await spendDb.from("spend_connections").delete().eq("id", lease).eq("status", "pending");
    throw e;
  }
}
export function signedEvent(raw: string, signature: string | null, secret: string) {
  if (!secret || !signature || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  return timingSafeEqual(
    createHmac("sha256", secret).update(raw).digest(),
    Buffer.from(signature, "hex"),
  );
}
const event = z.object({
  type: z.literal("auth"),
  operation: z.enum(["creation", "override", "refresh", "deletion"]),
  success: z.boolean(),
  environment: z.string(),
  connectionId: z.string().min(1).max(255),
  providerConfigKey: z.string(),
  tags: z.object({ end_user_id: z.uuid(), organization_id: z.uuid(), matrixkeep_lease: z.uuid() }),
});
export async function handleEvent(request: Request) {
  if (!stagingNango()) return new Response(null, { status: 404 });
  const secret = process.env["NANGO_WEBHOOK_SIGNING_KEY"];
  if (!secret) return new Response(null, { status: 503 });
  if (Number(request.headers.get("content-length")) > 65536)
    return new Response(null, { status: 413 });
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.length;
    if (size > 65536) {
      await reader.cancel();
      return new Response(null, { status: 413 });
    }
    chunks.push(part.value);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!signedEvent(raw, request.headers.get("x-nango-hmac-sha256"), secret))
    return new Response(null, { status: 401 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 400 });
  }
  const parsed = event.safeParse(body);
  if (!parsed.success) return new Response(null, { status: 204 });
  const e = parsed.data;
  if (e.environment.toLowerCase() !== (process.env["NANGO_ENVIRONMENT"] ?? "dev").toLowerCase())
    return new Response(null, { status: 403 });
  const q = spendDb
    .from("spend_connections")
    .select("*")
    .eq("id", e.tags.matrixkeep_lease)
    .eq("user_id", e.tags.end_user_id)
    .eq("config_key", e.providerConfigKey);
  const r = await q.maybeSingle();
  if (r.error) return new Response(null, { status: 503 });
  const c = r.data;
  if (!c || (c.workspace_id ?? c.account_id) !== e.tags.organization_id)
    return new Response(null, { status: 204 });
  if (c.remote_id && c.remote_id !== e.connectionId) return new Response(null, { status: 403 });
  if (
    !c.remote_id &&
    (c.status !== "pending" || e.operation !== "creation" || Date.parse(c.expires_at) < Date.now())
  )
    return new Response(null, { status: 204 });
  let update =
    e.operation === "deletion"
      ? spendDb.from("spend_connections").delete().eq("remote_id", e.connectionId)
      : spendDb
          .from("spend_connections")
          .update({ remote_id: e.connectionId, status: e.success ? "connected" : "attention" })
          .neq("status", "disconnecting");
  update = c.remote_id ? update.eq("remote_id", e.connectionId) : update.is("remote_id", null);
  const u = await update.eq("id", c.id);
  if (u.error) return new Response(null, { status: 503 });
  const audit = await spendDb.from("spend_connection_events").upsert(
    {
      user_id: c.user_id,
      workspace_id: c.workspace_id,
      provider: c.provider,
      action: e.operation,
      event_key: request.headers.get("x-nango-hmac-sha256"),
    },
    { onConflict: "event_key", ignoreDuplicates: true },
  );
  return new Response(null, { status: audit.error ? 503 : 204 });
}
export async function connectionAction(
  user: string,
  ws: string | null,
  id: string,
  action: "sync" | "disconnect" | "reconnect",
  account = user,
) {
  await spendAccess(
    user,
    ws,
    action === "disconnect" ? "subscriptions" : "connected_apps",
    account,
  );
  let q = spendDb
    .from("spend_connections")
    .select("*")
    .eq("user_id", user)
    .eq("account_id", account)
    .eq("id", id);
  q = ws ? q.eq("workspace_id", ws) : q.is("workspace_id", null);
  const c = (await q.single()).data;
  if (!c?.remote_id) throw Error("Connection unavailable.");
  if (action === "reconnect") {
    const provider = await spendDb
      .from("spend_providers")
      .select("config_key")
      .eq("key", c.provider)
      .eq("visible", true)
      .neq("tier", "Coming soon")
      .single();
    if (c.status === "disconnecting" || provider.error || provider.data.config_key !== c.config_key)
      throw Error("This connection is unavailable.");
    const reply = await nango("/connect/sessions/reconnect", {
      method: "POST",
      body: JSON.stringify({
        connection_id: c.remote_id,
        integration_id: c.config_key,
        ...consentDefaults(c.provider, c.config_key),
        tags: { end_user_id: user, organization_id: ws ?? account, matrixkeep_lease: c.id },
      }),
    });
    return consentUrl(await reply.json());
  }
  if (action === "disconnect") {
    const start = await spendDb
      .from("spend_connections")
      .update({ status: "disconnecting" })
      .eq("id", id);
    if (start.error) throw Error("Disconnect unavailable.");
    await nango(
      "/connection/" +
        encodeURIComponent(c.remote_id) +
        "?provider_config_key=" +
        encodeURIComponent(c.config_key),
      { method: "DELETE" },
    );
    const end = await spendDb.from("spend_connections").delete().eq("id", id);
    if (end.error) throw Error("Disconnect pending.");
  } else {
    if (!Object.hasOwn(wave.reads, c.provider) || c.status !== "connected")
      throw Error("Sync is unavailable for this provider.");
    const p = await spendDb
      .from("spend_providers")
      .select("capabilities,visible")
      .eq("key", c.provider)
      .single();
    if (
      !p.data?.visible ||
      !p.data.capabilities.some((cap: string) => cap === "ACCOUNT" || cap === "SUBSCRIPTIONS")
    )
      throw Error("Provider reads are disabled.");
    const evidence = await readProvider(c.provider, async (path, extraHeaders) => {
      const response = await nango("/proxy" + path, {
        headers: {
          "Provider-Config-Key": c.config_key,
          "Connection-Id": c.remote_id,
          Accept: "application/json",
          ...extraHeaders,
        },
      });
      return response.json();
    });
    if (evidence.length) {
      const rows = evidence.map((e) => ({
        user_id: user,
        workspace_id: ws,
        source: "provider",
        evidence_key: e.key,
        facts: e.facts,
        state: "likely",
      }));
      const result = await spendDb.from("spend_candidates").upsert(rows, {
        onConflict: "user_id,workspace_id,source,evidence_key",
        ignoreDuplicates: true,
      });
      if (result.error) throw Error("Could not queue provider evidence.");
    }
    const saved = await spendDb
      .from("spend_connections")
      .update({ synced_at: new Date().toISOString(), records_found: evidence.length })
      .eq("id", id);
    if (saved.error) throw Error("Could not record sync.");
  }
  const audit = await spendDb.from("spend_connection_events").insert({
    user_id: user,
    workspace_id: ws,
    provider: c.provider,
    action,
    event_key: crypto.randomUUID(),
  });
  if (audit.error) throw Error("Could not record connector activity.");
  return null;
}
