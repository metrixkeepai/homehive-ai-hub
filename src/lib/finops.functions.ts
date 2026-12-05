import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { sections, report } from "./finops";
const scope = z.object({
  workspaceId: z.uuid().nullable(),
  provider: z.string().regex(/^[\w.-]{1,100}$/),
});
export const finance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) =>
    scope.extend({ provider: scope.shape.provider.nullable() }).parse(v),
  )
  .handler(async ({ data, context }) =>
    (await import("./finops.server")).snapshot(context.userId, data.workspaceId, data.provider),
  );
export const recordFinance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) =>
    scope.extend({ source: z.enum(["Manual", "FOCUS"]), json: z.string().max(750000) }).parse(v),
  )
  .handler(async ({ data, context }) => {
    const items = z.array(z.unknown()).min(1).max(500).parse(JSON.parse(data.json));
    return (await import("./finops.server")).confirmRows(
      context.userId,
      data.workspaceId,
      data.provider,
      data.source,
      items,
    );
  });
export const changeFinance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) =>
    scope
      .extend({
        action: z.enum(["once", "monitor", "stop", "retire"]),
        locator: z.string().max(300).optional(),
        id: z.uuid().optional(),
      })
      .parse(v),
  )
  .handler(async ({ data: d, context: c }) => {
    const server = await import("./finops.server");
    if (d.action === "retire")
      return server.retire(c.userId, d.workspaceId, d.provider, z.uuid().parse(d.id));
    await server.consent(c.userId, d.workspaceId, d.provider, d.action, d.locator);
  });
export const anchors = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => scope.parse(v))
  .handler(async ({ data: d, context: c }) => {
    await (await import("./finops.server")).access(c.userId, d.workspaceId, d.provider);
    let q = c.supabase
      .from("home_items")
      .select("id,title")
      .eq("user_id", c.userId)
      .eq("section", "subscriptions")
      .order("title")
      .limit(250);
    q = d.workspaceId ? q.eq("workspace_id", d.workspaceId) : q.is("workspace_id", null);
    const res = await q;
    if (res.error) throw Error("Unable to load subscription passports");
    return res.data;
  });
export const financialReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) =>
    scope
      .extend({ selected: z.array(z.enum(sections)).min(1).max(5), anchor: z.uuid().nullable() })
      .parse(v),
  )
  .handler(async ({ data: d, context: c }) => {
    const server = await import("./finops.server");
    const snap = await server.snapshot(c.userId, d.workspaceId, d.provider);
    if (!snap.exportable || (!snap.insights && d.selected.includes("Insights")))
      throw Error("Export unavailable on this plan");
    const { spendDb } = await import("./spend.server");
    const provider = await spendDb
      .from("spend_providers")
      .select("name")
      .eq("key", d.provider)
      .single();
    if (!provider.data) throw Error("Provider unavailable");
    const html = report(String(provider.data.name), snap.rows, d.selected);
    if (!d.anchor) {
      await server.event(c.userId, d.workspaceId, d.provider, "Financial passport generated");
      return { html, token: "" };
    }
    const permitted = await c.supabase.rpc("can_share_passport");
    if (permitted.data !== true) throw Error("Sharing unavailable on this plan");
    const check = await c.supabase
      .from("home_items")
      .select("workspace_id")
      .eq("id", d.anchor)
      .eq("section", "subscriptions")
      .eq("user_id", c.userId)
      .single();
    if (!check.data || check.data.workspace_id !== d.workspaceId)
      throw Error("Choose an owned subscription");
    const result = await c.supabase
      .from("passport_shares")
      .insert({
        item_id: d.anchor,
        workspace_id: d.workspaceId,
        title: "Financial passport · " + provider.data.name,
        html,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
      })
      .select("token")
      .single();
    if (!result.data) throw Error("Check your sharing allowance or select fewer sections");
    await server.event(c.userId, d.workspaceId, d.provider, "Financial passport shared");
    return { token: result.data.token, html: "" };
  });
