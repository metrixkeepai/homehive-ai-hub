import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { adminClient, audit, type Ctx } from "./admin.functions";
const scope = z.object({ workspaceId: z.uuid().nullable() });
const filters = z.object({
  search: z.string().regex(/^[\p{L}\p{N} ._-]{0,80}$/u),
  category: z.string().max(50),
  page: z.number().int().min(0).max(10000),
  featured: z.boolean(),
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
  visible: boolean;
  featured: boolean;
};
async function list(f: z.infer<typeof filters>, admin = false) {
  const { spendDb } = await import("./spend.server");
  let q = spendDb
    .from("spend_providers")
    .select("key,name,categories,tier,capabilities,summary,logo_path,config_key,visible,featured", {
      count: "exact",
    });
  if (!admin) q = q.eq("visible", true);
  if (f.search) q = q.ilike("name", "%" + f.search.replaceAll("_", "\\_") + "%");
  if (f.category) q = q.contains("categories", [f.category]);
  if (f.featured) q = q.eq("featured", true);
  const r = await q
    .order("name")
    .order("key")
    .range(f.page * 24, f.page * 24 + 23);
  if (r.error) throw Error("Catalogue unavailable.");
  return { providers: (r.data ?? []) as Provider[], total: r.count ?? 0 };
}
export const hub = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => scope.extend(filters.shape).parse(d))
  .handler(async ({ data, context }) => {
    const { spendDb, spendAccess } = await import("./spend.server");
    await spendAccess(context.userId, data.workspaceId);
    let q = spendDb
      .from("spend_connections")
      .select("id,provider,status,created_at,synced_at,records_found")
      .or("status.neq.pending,expires_at.gt." + new Date().toISOString())
      .eq("user_id", context.userId);
    q = data.workspaceId ? q.eq("workspace_id", data.workspaceId) : q.is("workspace_id", null);
    const [catalog, connections] = await Promise.all([list(data), q]);
    if (connections.error) throw Error("Connections unavailable.");
    return { ...catalog, connections: connections.data ?? [] };
  });
export const connectApp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => scope.extend({ provider: z.string().max(100) }).parse(d))
  .handler(async ({ data, context }) =>
    (await import("./spend-nango.server")).startConsent(
      context.userId,
      data.workspaceId,
      data.provider,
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
      .neq("tier", "Coming soon")
      .not("config_key", "is", null);
    return {
      ...base,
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
    if (data.action === "ingest") {
      const n = await (await import("./spend-nango.server")).syncCatalogue();
      await audit(db, context.userId, "sync_provider_catalogue", null, null, { count: n });
      return;
    }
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
    if (native.includes(data.key)) throw Error("Use the existing native connector.");
    if (data.tier !== "Coming soon" && !data.config.trim())
      throw Error("A configured staging integration is required.");
    if (data.config.trim() && data.tier !== "Coming soon") {
      const { verifyConfig } = await import("./spend-nango.server");
      await verifyConfig(data.key, data.config.trim());
    }
    const r = await spendDb
      .from("spend_providers")
      .update({
        tier: data.tier,
        config_key: data.config.trim() || null,
        visible: data.visible,
        featured: data.featured,
        capabilities: data.config
          ? data.key === "github"
            ? ["AUTH", "SUBSCRIPTIONS"]
            : ["AUTH"]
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
    await spendAccess(context.userId, data.workspaceId);
    let c = spendDb
      .from("spend_connections")
      .select("id,status,synced_at,created_at,records_found")
      .or("status.neq.pending,expires_at.gt." + new Date().toISOString())
      .eq("user_id", context.userId)
      .eq("provider", data.provider);
    c = data.workspaceId ? c.eq("workspace_id", data.workspaceId) : c.is("workspace_id", null);
    const conn = await c.maybeSingle();
    let p = spendDb
      .from("spend_providers")
      .select("key,name,categories,tier,summary,logo_path,capabilities,config_key,visible,featured")
      .eq("key", data.provider);
    if (!conn.data) p = p.eq("visible", true);
    const r = await p.single();
    if (r.error || conn.error) throw Error("Provider unavailable.");
    return { provider: r.data as Provider, connection: conn.data };
  });
