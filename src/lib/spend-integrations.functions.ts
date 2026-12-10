import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { adminClient, audit, type Ctx } from "./admin.functions";
const native = [
  "google-mail",
  "google-drive",
  "google-calendar",
  "gmail",
  "outlook",
  "outlook-mail",
  "one-drive",
  "onedrive",
  "microsoft-one-drive",
];

const scope = z.object({ workspaceId: z.uuid().nullable(), ownerId: z.uuid().optional() });
const filters = z.object({
  search: z.string().regex(/^[\p{L}\p{N} ._-]{0,80}$/u),
  category: z.string().max(50),
  page: z.number().int().min(0).max(10000),
  featured: z.boolean(),
  tier: z.enum(["Available", "Beta", "Coming soon", "MatrixKeep Certified"]).optional(),
  visibility: z.boolean().optional(),
  managed: z.boolean().optional(),
  configured: z.boolean().optional(),
  featuredOnly: z.boolean().optional(),
  evidenceOnly: z.boolean().optional(),
  connectedOnly: z.boolean().optional(),
});
export type Provider = {
  key: string;
  name: string;
  categories: string[];
  tier: string;
  capabilities: string[];
  summary: string | null;
  logo_path: string | null;
  config_key: string | null;
  auth_setup?: string | null;
  visible: boolean;
  featured: boolean;
};
async function list(
  f: z.infer<typeof filters>,
  admin = false,
  connectedKeys?: string[],
  business = false,
  expanded = true,
) {
  const { spendDb } = await import("./spend.server");
  let q = spendDb
    .from("finops_catalogue")
    .select(
      "key,name,categories,tier,capabilities,summary,logo_path,config_key,visible,featured,auth_setup",
      {
        count: "exact",
      },
    );
  if (!admin && !connectedKeys) q = q.eq("visible", true).eq("absent", false);
  if (!expanded && !connectedKeys) q = q.eq("expanded", false);
  if (f.search) q = q.ilike("search_text", "%" + f.search.replaceAll("_", "\\_") + "%");
  if (f.category === "other") q = q.or("categories.eq.{},categories.cs.{other}");
  else if (f.category) q = q.contains("categories", [f.category]);
  if (connectedKeys?.length === 0) return { providers: [] as Provider[], total: 0 };
  if (connectedKeys) q = q.in("key", connectedKeys);
  if (admin && f.tier) q = q.eq("tier", f.tier);
  if (admin && f.managed !== undefined)
    q = f.managed
      ? q.eq("auth_setup", "managed")
      : q.or("auth_setup.is.null,auth_setup.neq.managed");
  if (admin && f.visibility !== undefined) q = q.eq("visible", f.visibility);
  if (admin && f.configured !== undefined)
    q = f.configured ? q.not("config_key", "is", null) : q.is("config_key", null);
  if (admin && f.featuredOnly !== undefined) q = q.eq("featured", f.featuredOnly);
  if (f.featured) q = q.eq("featured", true);
  if (f.featured) q = q.order(business ? "business_rank" : "individual_rank");
  if (!admin && !f.search && !f.featured) q = q.order("featured", { ascending: false });
  const r = await q
    .order("name")
    .order("key")
    .range(f.page * 24, f.page * 24 + 23);
  if (r.error) throw Error("Catalogue unavailable.");
  return { providers: (r.data ?? []) as Provider[], total: r.count ?? 0 };
}
async function connectionAllowance(
  user: string,
  quota: { on: boolean; limit: number | null } | undefined,
) {
  const used = await usedConnections(user);
  const limit = quota?.on ? quota.limit : 0;
  return { canAdd: limit === null || used < limit, appUsage: used, appLimit: limit };
}
async function usedConnections(user: string) {
  const { spendDb } = await import("./spend.server");
  const result = await spendDb.rpc("connected_app_usage", { _account: user });
  if (result.error) throw Error("Could not verify connected-app allowance.");
  return Number(result.data);
}
export const spendQuotaUsage = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => scope.parse(d))
  .handler(async ({ data, context }) => {
    const { spendDb, spendAccess } = await import("./spend.server");
    const account = data.ownerId ?? context.userId;
    const ent = await spendAccess(context.userId, data.workspaceId, null, account);
    const [passports, apps] = await Promise.all([
      spendDb
        .from("home_items")
        .select("id", { count: "exact", head: true })
        .eq("user_id", account)
        .eq("section", "subscriptions"),
      usedConnections(account),
    ]);
    if (passports.error) throw Error("Usage unavailable.");
    const limit = (k: string): number | null => (ent[k]?.on === true ? (ent[k].limit ?? null) : 0);
    return {
      subscriptions: passports.count ?? 0,
      apps,
      subscriptionLimit: limit("subscriptions"),
      appLimit: limit("connected_apps"),
    };
  });
export const hub = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => scope.extend(filters.shape).parse(d))
  .handler(async ({ data, context }) => {
    const { spendDb, spendAccess } = await import("./spend.server");
    const account = data.ownerId ?? context.userId;
    const entitlements = await spendAccess(context.userId, data.workspaceId, null, account);
    let q = spendDb
      .from("spend_connections")
      .select("id,provider,status,created_at,synced_at,records_found")
      .or("status.neq.pending,expires_at.gt." + new Date().toISOString())
      .eq("account_id", account)
      .eq("user_id", context.userId);
    q = data.workspaceId ? q.eq("workspace_id", data.workspaceId) : q.is("workspace_id", null);
    const connections = await q;
    if (connections.error) throw Error("Connections unavailable.");
    const active = (connections.data ?? []).filter((c) => c.status !== "pending");
    const workspace = data.workspaceId
      ? await spendDb
          .from("workspaces")
          .select("type")
          .eq("id", data.workspaceId)
          .eq("owner_id", account)
          .single()
      : await spendDb.from("profiles").select("type:account_type").eq("id", account).single();
    if (workspace.error) throw Error("Workspace unavailable.");
    const expanded = await (
      await import("./finops.server")
    ).flag(context.userId, "catalogue", data.workspaceId, account);
    let inventory = spendDb
      .from("finops_catalogue")
      .select("key")
      .eq("absent", false)
      .eq("visible", true)
      .contains("capabilities", ["AUTH"])
      .neq("tier", "Coming soon")
      .not("config_key", "is", null);
    if (!expanded) inventory = inventory.eq("expanded", false);
    const enabled = await inventory;
    if (enabled.error) throw Error("Readiness unavailable");
    const group = (k: string) => (k === "github-pat" ? "github" : k);
    const ready = new Map<string, string>();
    if (entitlements.connected_apps?.on)
      for (const r of enabled.data) {
        if (!ready.has(group(r.key)) || r.key === group(r.key)) ready.set(group(r.key), r.key);
      }
    const shown = new Map(data.connectedOnly ? [] : ready);
    for (const c of connections.data) shown.set(group(c.provider), c.provider);
    for (const c of active.filter((v) => v.status === "connected"))
      shown.set(group(c.provider), c.provider);
    const [catalog, facets] = await Promise.all([
      list(
        data,
        false,
        data.evidenceOnly ? undefined : [...shown.values()],
        workspace.data.type === "business",
        expanded,
      ),
      spendDb
        .from("spend_catalogue_facets")
        .select("category")
        .eq("visible", true)
        .order("category"),
    ]);
    if (facets.error) throw Error("Categories unavailable");
    return {
      ...(await connectionAllowance(account, entitlements.connected_apps)),
      ...catalog,
      categories: (facets.data ?? []).map((v) => String(v.category)),
      available: ready.size,
      healthy: new Set(active.filter((c) => c.status === "connected").map((c) => group(c.provider)))
        .size,
      connections: connections.data ?? [],
    };
  });
export const connectApp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => scope.extend({ provider: z.string().max(100) }).parse(d))
  .handler(async ({ data, context }) =>
    (await import("./spend-nango.server")).startConsent(
      context.userId,
      data.workspaceId,
      data.provider,
      data.ownerId,
    ),
  );
export const manageApp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    scope.extend({ id: z.uuid(), action: z.enum(["disconnect", "sync", "reconnect"]) }).parse(d),
  )
  .handler(async ({ data, context }) =>
    (await import("./spend-nango.server")).connectionAction(
      context.userId,
      data.workspaceId,
      data.id,
      data.action,
      data.ownerId,
    ),
  );
export const adminCatalogue = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => filters.parse(d))
  .handler(async ({ data, context }) => {
    await adminClient(context as Ctx);
    if (process.env["APP_ENV"] !== "staging") throw Error("Staging only.");
    const { spendDb } = await import("./spend.server");
    const base = await list(data, true);
    const counts = await Promise.all(
      [
        ["home_items", "id", "section", "subscriptions"],
        ["spend_connections", "id", "status", "connected"],
        ["spend_candidates", "id", "", ""],
        ["spend_connections", "id", "status", "attention"],
      ].map(async ([table, col, key, value]) => {
        let q = spendDb.from(table!).select(col!, { count: "exact", head: true });
        if (key) q = q.eq(key, value);
        const r = await q;
        return r.error ? null : r.count;
      }),
    );
    const now = new Date(),
      month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
    const syncs = await spendDb
      .from("spend_connection_events")
      .select("id", { count: "exact", head: true })
      .eq("action", "sync")
      .gte("created_at", month);
    const enabled = await spendDb
      .from("spend_providers")
      .select("key", { count: "exact", head: true })
      .eq("visible", true)
      .contains("capabilities", ["AUTH"])
      .neq("tier", "Coming soon")
      .not("config_key", "is", null);
    return {
      ...base,
      finance: await (await import("./finops.server")).health(),
      counts,
      monthlySyncs: syncs.error ? null : syncs.count,
      enabledProviders: enabled.error ? null : enabled.count,
    };
  });
export const governApp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("ingest") }),
        z.object({
          action: z.literal("activateRead"),
          key: z.enum([
            "aws-sigv4",
            "azure-blob-storage",
            "google-cloud-storage",
            "xero",
            "digitalocean",
          ]),
        }),
        z.object({
          action: z.literal("bulk"),
          keys: z.array(z.string().max(100)).min(1).max(24),
          change: z.enum(["Enable", "Mark Available", "Mark Coming soon", "Feature", "Hide"]),
        }),
        z.object({
          action: z.literal("update"),
          key: z.string(),
          visible: z.boolean(),
          featured: z.boolean(),
          tier: z.enum(["Available", "Beta", "Coming soon", "MatrixKeep Certified"]),
          config: z.string().max(128),
        }),
      ])
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const db = await adminClient(context as Ctx);
    if (process.env["APP_ENV"] !== "staging") throw Error("Staging only.");
    const { spendDb } = await import("./spend.server");
    if (data.action === "activateRead") {
      const { nango, stagingNango } = await import("./spend-nango.server");
      if (!stagingNango() || process.env["NANGO_ENVIRONMENT"] !== "dev")
        throw Error("Development only");
      const config = "matrixkeep-" + data.key + "-staging";
      const result = await (await nango("/integrations/" + config)).json();
      z.object({
        data: z.object({
          provider: z.literal(data.key),
          unique_key: z.literal(config),
          missing_fields: z.array(z.unknown()).length(0),
        }),
      }).parse(result);
      const prior = await spendDb
        .from("spend_providers")
        .select("config_key,capabilities")
        .eq("key", data.key)
        .eq("visible", true)
        .single();
      if (!prior.data || (prior.data.config_key && prior.data.config_key !== config))
        throw Error("Existing mapping protected");
      if (prior.data.capabilities.includes("AUTH")) return;
      await audit(db, context.userId, "finops_scope_review", data.key, null, { config });
      const q = spendDb
        .from("spend_providers")
        .update({
          config_key: config,
          tier: "Beta",
          capabilities: [...prior.data.capabilities, "AUTH"],
        })
        .eq("key", data.key)
        .eq("visible", true);
      const updated = await (
        prior.data.config_key ? q.eq("config_key", config) : q.is("config_key", null)
      )
        .select("key")
        .single();
      if (updated.error) throw Error("Mapping unavailable");
      return;
    }
    if (data.action === "ingest") {
      const n = await (await import("./spend-nango.server")).syncCatalogue();
      await audit(db, context.userId, "sync_provider_catalogue", null, null, { count: n });
      return;
    }
    if (data.action === "bulk") {
      if (data.keys.some((k) => native.includes(k)))
        throw Error("Native providers are managed separately.");
      const patch =
        data.change === "Feature"
          ? { featured: true }
          : data.change === "Hide"
            ? { visible: false }
            : data.change === "Enable"
              ? { visible: true }
              : { tier: data.change === "Mark Available" ? "Available" : "Coming soon" };
      const updated = await spendDb
        .from("spend_providers")
        .update(patch)
        .in("key", data.keys)
        .select("key");
      if (updated.error) throw Error("Bulk update failed.");
      await audit(db, context.userId, "bulk_govern_providers", null, null, {
        change: data.change,
        keys: updated.data.map((p) => p.key),
      });
      return;
    }
    if (native.includes(data.key)) throw Error("Use the existing native connector.");
    if (data.tier !== "Coming soon" && !data.config.trim())
      throw Error("A configured staging integration is required.");
    if (data.config.trim() && data.tier !== "Coming soon") {
      const { verifyConfig } = await import("./spend-nango.server");
      await verifyConfig(data.key, data.config.trim());
    }
    const existing = await spendDb
      .from("spend_providers")
      .select("config_key,capabilities")
      .eq("key", data.key)
      .single();
    if (existing.error) throw Error("Provider unavailable.");
    const r = await spendDb
      .from("spend_providers")
      .update({
        tier: data.tier,
        config_key: data.config.trim() || null,
        visible: data.visible,
        featured: data.featured,
        capabilities: data.config
          ? existing.data.config_key === data.config.trim()
            ? existing.data.capabilities
            : data.key === "github"
              ? ["AUTH", "SUBSCRIPTIONS"]
              : []
          : [],
      })
      .eq("key", data.key)
      .select("key")
      .single();
    if (r.error) throw Error("Catalogue update failed.");
    await audit(db, context.userId, "govern_provider", data.key, null, { tier: data.tier });
  });
export const getProvider = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => scope.extend({ provider: z.string().max(100) }).parse(d))
  .handler(async ({ data, context }) => {
    const { spendDb, spendAccess } = await import("./spend.server");
    const account = data.ownerId ?? context.userId;
    const entitlements = await spendAccess(context.userId, data.workspaceId, null, account);
    let c = spendDb
      .from("spend_connections")
      .select("id,status,synced_at,created_at,records_found")
      .or("status.neq.pending,expires_at.gt." + new Date().toISOString())
      .eq("account_id", account)
      .eq("user_id", context.userId)
      .eq("provider", data.provider);
    c = data.workspaceId ? c.eq("workspace_id", data.workspaceId) : c.is("workspace_id", null);
    const conn = await c.maybeSingle();
    let p = spendDb
      .from("finops_catalogue")
      .select(
        "key,name,categories,tier,summary,logo_path,capabilities,config_key,visible,featured,auth_setup",
      )
      .eq("key", data.provider);
    if (!conn.data) {
      p = p.eq("visible", true).eq("absent", false);
      if (
        !(await (
          await import("./finops.server")
        ).flag(context.userId, "catalogue", data.workspaceId, account))
      )
        p = p.eq("expanded", false);
    }
    const r = await p.single();
    if (r.error || conn.error) throw Error("Provider unavailable.");
    let events = spendDb
      .from("spend_connection_events")
      .select("id,action,created_at")
      .eq("user_id", context.userId)
      .eq("provider", data.provider)
      .order("created_at", { ascending: false })
      .limit(40);
    let candidates = spendDb
      .from("spend_candidates")
      .select("id,state,passport_id,facts,created_at")
      .eq("user_id", context.userId)
      .eq("source", "provider")
      .like("evidence_key", data.provider.replaceAll("_", "\\_") + ":%")
      .order("created_at", { ascending: false })
      .limit(50);
    events = data.workspaceId
      ? events.eq("workspace_id", data.workspaceId)
      : events.is("workspace_id", null);
    candidates = data.workspaceId
      ? candidates.eq("workspace_id", data.workspaceId)
      : candidates.is("workspace_id", null);
    // Legacy event rows have no account ID for a shared primary workspace.
    if (account !== context.userId && !data.workspaceId) {
      events = events.limit(0);
      candidates = candidates.limit(0);
    }
    const [history, evidence] = await Promise.all([events, candidates]);
    if (history.error || evidence.error) throw Error("Provider history unavailable.");
    const passports = [
      ...new Set(evidence.data.flatMap((e) => (e.passport_id ? [String(e.passport_id)] : []))),
    ];
    let related: { id: string; section: string; title: string }[] = [];
    if (passports.length) {
      let links = spendDb
        .from("record_links")
        .select("source_item_id,target_item_id")
        .eq("user_id", context.userId)
        .eq("confirmed", true)
        .or(
          "source_item_id.in.(" +
            passports.join(",") +
            "),target_item_id.in.(" +
            passports.join(",") +
            ")",
        )
        .limit(200);
      links = data.workspaceId
        ? links.eq("workspace_id", data.workspaceId)
        : links.is("workspace_id", null);
      const rows = await links;
      if (rows.error) throw Error("Provider relationships unavailable.");
      const targets = [
        ...new Set(
          rows.data
            .flatMap((row) => [row.source_item_id, row.target_item_id])
            .filter((id) => !passports.includes(id)),
        ),
      ];
      if (targets.length) {
        let records = spendDb
          .from("home_items")
          .select("id,section,title")
          .eq("user_id", context.userId)
          .in("id", targets);
        records = data.workspaceId
          ? records.eq("workspace_id", data.workspaceId)
          : records.is("workspace_id", null);
        const found = await records;
        if (found.error) throw Error("Provider relationships unavailable.");
        related = found.data;
      }
    }
    return {
      ...(await connectionAllowance(account, entitlements.connected_apps)),
      provider: r.data as Provider,
      connection: conn.data,
      related,
      history: history.data ?? [],
      evidence: (evidence.data ?? []).map((e) => ({
        id: String(e.id),
        state: String(e.state),
        passport: e.passport_id as string | null,
        title: String(e.facts?.product || r.data.name),
        date: String(e.created_at),
      })),
    };
  });
