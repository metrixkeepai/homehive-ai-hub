import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
const keys = z.object({
  workspaceId: z.string().uuid().nullable(),
  provider: z.enum(["google_mail", "google_drive", "onedrive", "outlook"]),
});
export const checkStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => keys.parse(d))
  .handler(async ({ data, context }) => {
    const { scoped } = await import("./connector-review.server");
    const r = await scoped("connector_checks", {
      user: context.userId,
      ws: data.workspaceId,
      provider: data.provider,
    }).maybeSingle();
    if (r.error) throw Error("Could not load scan status.");
    return {
      enabled: r.data?.auto_check === true,
      running: Date.parse(r.data?.leased_until) > Date.now(),
      pending: !!(r.data?.requested || Date.parse(r.data?.leased_until) > Date.now()),
      found: Number(r.data?.last_found ?? 0),
      last: r.data?.last_checked as string | null,
      problem: r.data?.last_problem as string | null,
    };
  });
export const setCheck = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    keys.extend({ action: z.enum(["enable", "disable", "scan"]) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { db, requireConnectorPlan } = await import("./connector-review.server");
    if (data.action !== "disable") await requireConnectorPlan(context.userId, data.provider);
    if (data.workspaceId) {
      const r = await context.supabase.rpc("can_access_workspace", {
        _workspace: data.workspaceId,
      });
      if (r.error || !r.data) throw Error("Workspace unavailable.");
    }
    if (data.action !== "scan") {
      const r = await db.from("connector_checks").upsert(
        {
          user_id: context.userId,
          workspace_id: data.workspaceId,
          provider: data.provider,
          auto_check: data.action === "enable",
        },
        { onConflict: "user_id,workspace_id,provider" },
      );
      if (r.error) throw Error("Connect first, then try again.");
      return;
    }
    (await import("./connector-environment.server")).connectorProject();
    const claimed = await db.rpc("enqueue_connector_check", {
      _user: context.userId,
      _workspace: data.workspaceId,
      _provider: data.provider,
    });
    if (claimed.error) throw Error("Connect first, then try again.");
    if (claimed.data) {
      await (await import("./start-connector-worker.server")).startWorker();
    }
  });
export const connectorInbox = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.string().uuid().nullable().parse(d))
  .handler(async ({ context, data }) => {
    const client: import("@supabase/supabase-js").SupabaseClient = context.supabase;
    const providers = [
      ["google_mail", "gmail", "Gmail"],
      ["google_drive", "drive", "Google Drive"],
      ["outlook", "outlook", "Outlook"],
      ["onedrive", "onedrive", "OneDrive"],
    ] as const;
    return (
      await Promise.all(
        providers.map(async ([provider, id, name]) => {
          let q = client
            .from("connector_reviews")
            .select("id", { count: "exact", head: true })
            .eq("user_id", context.userId)
            .eq("state", "pending")
            .eq("provider", provider);
          q = data ? q.eq("workspace_id", data) : q.is("workspace_id", null);
          const r = await q;
          if (r.error) throw Error("Review queue unavailable.");
          return { id, name, count: r.count ?? 0 };
        }),
      )
    ).filter((p) => p.count);
  });
export const connectionCount = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(
    async ({ context }) =>
      (
        await (
          await import("@/server/appUserConnections.server")
        ).listConnectionsForUser(context.userId)
      ).filter((c) => !c.reconnect_required).length,
  );
