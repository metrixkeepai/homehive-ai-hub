import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
const provider = z.enum(["outlook", "onedrive"]);
export const msStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ ownerId: z.uuid().optional(), workspaceId: z.uuid().nullable() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const account = data.ownerId ?? context.userId;
    const { db: authDb } = await import("./connector-review.server");
    const scope = await authDb.rpc("workspace_allowance_account", {
      _actor: context.userId,
      _owner: account,
      _workspace: data.workspaceId,
    });
    if (scope.error || scope.data !== account) throw Error("Workspace unavailable.");
    const { listConnectionsForUser } = await import("@/server/appUserConnections.server");
    const { db, connectorAllowed } = await import("./connector-review.server");
    const ent = await db.rpc("account_entitlements", { _user: account });
    if (ent.error) throw Error("Connector status unavailable");
    return {
      eligible: {
        outlook: connectorAllowed(ent.data, "outlook"),
        onedrive: connectorAllowed(ent.data, "onedrive"),
      },
      configured: !!(
        process.env["MICROSOFT_CONNECTOR_CLIENT_ID"] &&
        process.env["MICROSOFT_CONNECTOR_CLIENT_SECRET"] &&
        process.env["APP_USER_CONNECTION_KEY_SECRET"]
      ),
      connections: (await listConnectionsForUser(context.userId, account, data.workspaceId)).filter(
        (c) => provider.safeParse(c.connector_id).success,
      ),
    };
  });
export const msStart = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        provider,
        origin: z.string().url(),
        ownerId: z.uuid().optional(),
        workspaceId: z.uuid().nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    (await import("./ms-connector.server")).start(
      context.userId,
      data.provider,
      data.origin,
      data.ownerId,
      data.workspaceId,
    ),
  );
export const msFinish = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({ provider, state: z.string().min(32).max(100), code: z.string().min(1).max(8192) })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    (await import("./ms-connector.server")).finish(
      context.userId,
      data.provider,
      data.state,
      data.code,
    ),
  );
export const msDisconnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => provider.parse(d))
  .handler(async ({ data, context }) => {
    await (
      await import("@/server/appUserConnections.server")
    ).deleteConnectionForUser(context.userId, data);
  });
export const msBrowse = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.string().max(90).parse(d))
  .handler(async ({ data, context }) =>
    (await import("./ms-connector.server")).browse(context.userId, data),
  );
export const msImport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        provider,
        workspaceId: z.string().uuid().nullable(),
        fileId: z.string().min(1).max(300).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    if (data.workspaceId) {
      const r = await context.supabase.rpc("can_access_workspace", {
        _workspace: data.workspaceId,
      });
      if (r.error || !r.data) throw Error("Workspace unavailable");
    }
    const s = { user: context.userId, ws: data.workspaceId, provider: data.provider };
    const m = await import("./ms-connector.server");
    if (data.provider !== "onedrive") throw Error("Use Sync now to queue an Outlook check.");
    if (!data.fileId) throw Error("Select a file");
    return m.importMsFile(s, data.fileId);
  });
