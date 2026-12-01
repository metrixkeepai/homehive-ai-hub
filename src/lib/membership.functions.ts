import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { SupabaseClient } from "@supabase/supabase-js";

const scope = z.object({ workspaceId: z.uuid().nullable(), ownerId: z.uuid().optional() });
const details = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.email().max(254),
  role: z.enum(["member", "admin"]),
  assignment: z.uuid().nullable(),
  resend: z.boolean().optional(),
  temporaryPassword: z
    .string()
    .min(8)
    .max(72)
    .refine((value) =>
      Array.from(value).every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127),
    )
    .optional(),
});
async function database(): Promise<SupabaseClient> {
  return (await import("@/integrations/supabase/client.server")).supabaseAdmin;
}

export const inviteMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => scope.extend(details.shape).parse(v))
  .handler(async ({ context, data }) => {
    const { randomBytes } = await import("node:crypto");
    const db = await database();
    const { prepareCredential } = await import("./member-password.server");
    const { data: issued, error } = await db.rpc("prepare_member_delivery", {
      ...prepareCredential(data.email, data.resend ? undefined : data.temporaryPassword),
      _actor: context.userId,
      _owner: data.ownerId ?? context.userId,
      _workspace: data.workspaceId,
      _email: data.email,
      _name: data.name,
      _role: data.role,
      _assignment: data.assignment,
      _resend: data.resend === true,
      _hash: randomBytes(32).toString("hex"),
    });
    if (error)
      throw Error(
        /allowance reached/i.test(error.message)
          ? "Your plan’s member limit has been reached."
          : /already exists|occupies a seat/.test(error.message)
            ? "This person already has a seat."
            : "Invitation could not be created.",
      );
    if (issued.provision) {
      // This inaccessible bootstrap password never leaves the server. The emailed
      // credential can authenticate only to the invitation password-change endpoint.
      const created = await db.auth.admin.createUser({
        email: data.email.trim().toLowerCase(),
        password: randomBytes(48).toString("base64url"),
        email_confirm: false,
        app_metadata: { mk_onboarding_member: issued.member },
      });
      if (
        created.error &&
        !["email_exists", "user_already_exists"].includes(created.error.code ?? "")
      )
        throw Error("Account provisioning could not complete. Retry the invitation.");
      const released = await db.rpc("finish_member_provisioning", { _member: issued.member });
      if (released.error)
        throw Error("Invitation delivery could not be released. Retry the invitation.");
    }
    return String(issued.member);
  });

export const manageMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) =>
    z
      .object({
        id: z.uuid(),
        action: z.enum(["edit", "deactivate", "reactivate", "remove"]),
        name: z.string().trim().min(1).max(120).optional(),
        role: z.enum(["member", "admin"]).optional(),
      })
      .parse(v),
  )
  .handler(async ({ context, data }) => {
    const { error } = await (
      await database()
    ).rpc("manage_workspace_member", {
      _actor: context.userId,
      _id: data.id,
      _action: data.action,
      _name: data.name ?? null,
      _role: data.role ?? null,
    });
    if (error)
      throw Error(
        /allowance reached/.test(error.message)
          ? "Your plan’s member limit has been reached."
          : "Membership could not be changed.",
      );
    return true;
  });

export const resolveMembershipLink = createServerFn({ method: "POST" })
  .inputValidator((v: unknown) =>
    z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).parse(v),
  )
  .handler(async ({ data }) => {
    const { createHash } = await import("node:crypto");
    const db = await database();
    const hash = createHash("sha256").update(data.token).digest("hex");
    const result = await db.rpc("membership_link_reference", { _hash: hash });
    if (result.error) throw Error("The invitation could not be checked. Please try again.");
    const reference = result.data as string | null;
    if (!reference) return { reference, email: null };
    // Only the original email link can prefill the address. The resume reference alone cannot.
    const invitation = await db
      .from("workspace_invitations")
      .select("workspace_members!inner(email)")
      .eq("dispatch_id", reference)
      .eq("token_hash", hash)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (invitation.error) throw Error("The invitation could not be checked. Please try again.");
    if (invitation.data) {
      const { setCookie } = await import("@tanstack/react-start/server");
      setCookie("__Host-mk-invite", hash, {
        secure: true,
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 604800,
      });
    }
    const member = invitation.data?.workspace_members;
    return {
      reference,
      email: ((Array.isArray(member) ? member[0] : member)?.email as string | undefined) ?? null,
    };
  });

export const acceptMembership = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => z.object({ reference: z.uuid() }).parse(v))
  .handler(async ({ context, data }) => {
    const result = await (
      await database()
    ).rpc("join_member_invitation", { _actor: context.userId, _reference: data.reference });
    if (result.error)
      throw Error(
        /allowance reached/i.test(result.error.message)
          ? "The workspace has reached its member limit."
          : "The invitation could not be accepted. Please try again.",
      );
    return result.data as {
      state: "joined" | "already_joined" | "revoked" | "expired" | "wrong_account";
      id?: string;
    };
  });
export type DirectoryEntry = {
  id: string;
  display_name: string;
  email: string;
  role: "member" | "admin";
  state: string;
  temporarySetup: boolean;
  invited_at: string;
  joined_at: string | null;
  assignment_id: string | null;
};
export const membershipDirectory = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => scope.parse(v))
  .handler(async ({ context, data }) => {
    const db = await database(),
      owner = data.ownerId ?? context.userId;
    const filter = data.workspaceId ? "eq" : "is";
    if (data.workspaceId) {
      const ws = await db
        .from("workspaces")
        .select("id")
        .eq("owner_id", owner)
        .eq("id", data.workspaceId)
        .maybeSingle();
      if (ws.error || !ws.data) throw Error("Workspace unavailable.");
    }
    let directory = db
      .from("workspace_members")
      .select(
        "id,display_name,email,role,state,invited_at,joined_at,assignment_id,workspace_invitations(expires_at,delivery_state)",
      )
      .eq("owner_id", owner)
      .filter("workspace_id", filter, data.workspaceId);
    let canManage = owner === context.userId;
    if (!canManage) {
      const grant = await db
        .from("workspace_members")
        .select("id,role,assignment_id")
        .eq("owner_id", owner)
        .eq("user_id", context.userId)
        .eq("state", "active")
        .filter("workspace_id", filter, data.workspaceId)
        .maybeSingle();
      if (grant.error || !grant.data) throw Error("Workspace unavailable.");
      canManage = grant.data.role === "admin";
      if (!canManage) directory = directory.eq("id", grant.data.id);
      else if (grant.data.assignment_id)
        directory = directory.eq("assignment_id", grant.data.assignment_id);
    }
    const [rows, seats, ent] = await Promise.all([
      directory.order("invited_at", { ascending: false }),
      db.rpc("member_seats", { _owner: owner }),
      db.rpc("account_entitlements", { _user: owner }),
    ]);
    if (rows.error || seats.error || ent.error) throw Error("Membership directory unavailable.");
    const setup =
      rows.data.length && canManage
        ? await db.rpc("member_setup_pending", { _members: rows.data.map((m) => m.id) })
        : { error: null, data: [] };
    if (setup.error) throw Error("Membership directory unavailable.");
    const pendingSetup = new Set(setup.data.map((m: { id: string }) => m.id));
    const entries = rows.data.map(({ workspace_invitations, ...m }) => {
      const invite = Array.isArray(workspace_invitations)
        ? workspace_invitations[0]
        : workspace_invitations;
      const state =
        m.state !== "invited"
          ? m.state
          : Date.parse(invite?.expires_at) <= Date.now()
            ? "expired"
            : invite?.delivery_state === "uncertain"
              ? "delivery uncertain"
              : "invited";
      return { ...m, state, temporarySetup: pendingSetup.has(m.id) } as DirectoryEntry;
    });
    return {
      canManage,
      entries,
      used: Number(seats.data),
      limit: ent.data.users?.on ? (ent.data.users.limit as number | null) : 0,
    };
  });

export const joinedWorkspaces = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = await database();
    const { data, error } = await db
      .from("workspace_members")
      .select("id,owner_id,workspace_id,role,assignment_id")
      .eq("user_id", context.userId)
      .eq("state", "active");
    if (error) throw Error("Shared workspaces unavailable.");
    if (!data.length) return [];
    const workspaceIds = data.map((m) => m.workspace_id).filter(Boolean);
    const [profiles, workspaces] = await Promise.all([
      db
        .from("profiles")
        .select("id,org_name,household,display_name,account_type,plan")
        .in("id", [...new Set(data.map((m) => m.owner_id))])
        .eq("suspended", false),
      workspaceIds.length
        ? db.from("workspaces").select("id,name,type,owner_id").in("id", workspaceIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (profiles.error || workspaces.error) throw Error("Shared workspaces unavailable.");
    return data.flatMap((m) => {
      const owner = profiles.data.find((p) => p.id === m.owner_id);
      const ws = workspaces.data.find((w) => w.id === m.workspace_id && w.owner_id === m.owner_id);
      if (!owner || (m.workspace_id && !ws)) return [];
      return [
        {
          selection: "member-" + m.id,
          id: m.workspace_id as string | null,
          ownerId: String(m.owner_id),
          role: m.role as "admin" | "member",
          name: String(
            ws?.name ||
              owner.org_name ||
              owner.household ||
              owner.display_name ||
              "Shared workspace",
          ),
          type: (ws?.type ?? owner.account_type) as "individual" | "business" | "enterprise",
          assignment: m.assignment_id as string | null,
          plan: String(owner.plan),
        },
      ];
    });
  });

export const memberUsage = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => scope.parse(v))
  .handler(async ({ data, context }) => {
    const db = await database(),
      owner = data.ownerId ?? context.userId;
    if (owner !== context.userId) {
      const g = await db
        .from("workspace_members")
        .select("id")
        .eq("user_id", context.userId)
        .eq("owner_id", owner)
        .eq("state", "active")
        .filter("workspace_id", data.workspaceId ? "eq" : "is", data.workspaceId)
        .maybeSingle();
      if (g.error || !g.data) throw Error("Workspace unavailable.");
    }
    const result = await db.rpc("membership_usage", { _owner: owner });
    if (result.error) throw Error("Seat usage unavailable.");
    return result.data as {
      meters: Record<string, { used: number; limit: number | null; unit: string | null }>;
      sera_used: number;
      sera_limit: number | null;
      used: number;
      limit: number | null;
      active: number;
      pending: number;
    };
  });

export const onboardingPassword = createServerFn({ method: "POST" })
  .inputValidator((v: unknown) =>
    z
      .object({
        reference: z.uuid(),
        email: z.email().max(254),
        password: z.string().min(8).max(72),
        replacement: z.string().min(8).max(72).optional(),
      })
      .parse(v),
  )
  .handler(async ({ data }) => {
    const { getCookie } = await import("@tanstack/react-start/server");
    const link = getCookie("__Host-mk-invite");
    if (!link) return "ordinary";
    const { verifier } = await import("./member-password.server");
    if (data.replacement === data.password) throw Error("Choose a different private password.");
    const db = await database();
    const result = await db.rpc("check_member_password", {
      _dispatch: data.reference,
      _email: data.email,
      _link_hash: link,
      _verifier: verifier(data.reference, data.password),
      _change: !!data.replacement,
    });
    if (result.error) throw Error("Invitation sign-in could not be checked.");
    if (result.data.state === "ordinary") return "ordinary";
    if (result.data.state !== "change")
      throw Error("Invalid invitation credentials. Please try again later.");
    if (!data.replacement) return "change";
    const updated = await db.auth.admin.updateUserById(result.data.identity, {
      password: data.replacement,
      email_confirm: true,
      app_metadata: { mk_password_change: result.data.nonce },
    });
    if (updated.error)
      throw Error("Password change could not complete. Reopen the latest invitation.");
    return "changed";
  });

export const sendMemberRecovery = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => z.object({ id: z.uuid() }).parse(v))
  .handler(async ({ context, data }) => {
    const db = await database();
    const origin =
      process.env["APP_ENV"] === "staging"
        ? "https://matrixkeep-staging-web-893477687403.europe-west2.run.app"
        : process.env["APP_ENV"] === "production"
          ? "https://matrixkeep.com"
          : null;
    if (!origin) throw Error("Recovery is unavailable.");
    const result = await db.rpc("member_recovery_recipient", {
      _id: data.id,
      _actor: context.userId,
    });
    if (result.error || !result.data)
      throw Error("Recovery could not be requested. Check the member status and try again later.");
    const recovery = await db.auth.resetPasswordForEmail(result.data, {
      redirectTo: origin + "/reset-password",
    });
    if (recovery.error)
      throw Error("Recovery email could not be requested. Please try again later.");
    return true;
  });
