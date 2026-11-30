import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { commitment, fieldsFor, fromFields, totals, type Commitment } from "./spend";
const scope = z.object({ workspaceId: z.uuid().nullable(), ownerId: z.uuid().optional() });
export const savePassport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    scope
      .extend({
        value: commitment,
        id: z.uuid().optional(),
        candidate: z.uuid().optional(),
        related: z.array(z.uuid()).max(30),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { spendDb, spendAccess } = await import("./spend.server");
    const owner = data.ownerId ?? context.userId;
    await spendAccess(context.userId, data.workspaceId, "subscriptions", owner);
    const v = data.value;
    const { data: id, error } = await spendDb.rpc("save_workspace_passport", {
      _actor: context.userId,
      _owner: owner,
      _workspace: data.workspaceId,
      _id: data.id ?? null,
      _title: v.product,
      _subtitle: v.provider,
      _fields: fieldsFor(v),
      _candidate: data.candidate ?? null,
      _related: data.related,
      _due: ["cancelled", "archived"].includes(v.status)
        ? null
        : (v.status === "trial" ? v.trialEnd || v.due : v.due) || null,
    });
    if (error)
      throw Error(
        error.code === "42501"
          ? "Plan capacity or workspace access prevents saving."
          : "Subscription could not be saved.",
      );
    return String(id);
  });
export const findCommitments = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => scope.parse(d))
  .handler(async ({ data, context }) =>
    (await import("./spend.server")).evidenceDiscovery(context.userId, data.workspaceId),
  );
export const reviewCandidates = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    scope
      .extend({
        state: z.enum(["likely", "needs_review", "ignored", "confirmed"]),
        page: z.number().int().min(0),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { spendAccess, spendDb } = await import("./spend.server");
    await spendAccess(context.userId, data.workspaceId, "subscription_email_discovery");
    let q = spendDb
      .from("spend_candidates")
      .select("id,source,facts,state,created_at,passport_id")
      .eq("user_id", context.userId)
      .eq("state", data.state);
    q = data.workspaceId ? q.eq("workspace_id", data.workspaceId) : q.is("workspace_id", null);
    const r = await q
      .order("created_at", { ascending: false })
      .order("id")
      .range(data.page * 25, data.page * 25 + 24);
    if (r.error) throw Error("Discovery unavailable.");
    return (r.data ?? []) as {
      id: string;
      source: string;
      facts: Partial<Commitment> & {
        confidence?: string;
        suggestedRelated?: { id: string; title: string };
      };
      created_at: string;
      passport_id: string | null;
    }[];
  });
export const dismissCandidate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => scope.extend({ id: z.uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { spendAccess, spendDb } = await import("./spend.server");
    await spendAccess(context.userId, data.workspaceId, "subscription_email_discovery");
    let q = spendDb
      .from("spend_candidates")
      .update({ state: "ignored", reviewed_at: new Date().toISOString() })
      .eq("user_id", context.userId)
      .eq("id", data.id)
      .in("state", ["likely", "needs_review"]);
    q = data.workspaceId ? q.eq("workspace_id", data.workspaceId) : q.is("workspace_id", null);
    const r = await q.select("id").single();
    if (r.error) throw Error("Discovery could not be dismissed.");
  });
export const listPassports = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => scope.parse(d))
  .handler(async ({ data, context }) => {
    const { spendAccess } = await import("./spend.server");
    const owner = data.ownerId ?? context.userId;
    const ent = await spendAccess(context.userId, data.workspaceId, "subscriptions", owner);
    const reader: import("@supabase/supabase-js").SupabaseClient = context.supabase;
    const rows: { id: string; value: Commitment }[] = [];
    let last = "";
    for (;;) {
      let q = reader
        .from("home_items")
        .select("id,fields")
        .eq("user_id", owner)
        .eq("section", "subscriptions")
        .order("id")
        .limit(500);
      q = data.workspaceId ? q.eq("workspace_id", data.workspaceId) : q.is("workspace_id", null);
      if (last) q = q.gt("id", last);
      const r = await q;
      if (r.error) throw Error("Subscriptions unavailable.");
      for (const row of r.data ?? []) {
        const v = fromFields(row.fields);
        if (v.success) rows.push({ id: row.id, value: v.data });
      }
      if (!r.data || r.data.length < 500) break;
      last = r.data.at(-1)!.id;
    }
    return {
      rows,
      summary: totals(rows.map((r) => r.value)),
      canDiscover: ent.subscription_email_discovery?.on === true,
      canInsights: ent.subscription_spend_insights?.on === true,
      canCancel: ent.subscription_cancellation?.on === true,
      canUsage: ent.saas_usage_intelligence?.on === true,
    };
  });
export const passportHistory = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => scope.extend({ id: z.uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { spendAccess } = await import("./spend.server");
    await spendAccess(context.userId, data.workspaceId);
    const db: import("@supabase/supabase-js").SupabaseClient = context.supabase;
    let p = db.from("home_items").select("id").eq("id", data.id).eq("section", "subscriptions");
    p = data.workspaceId ? p.eq("workspace_id", data.workspaceId) : p.is("workspace_id", null);
    if (!(await p.maybeSingle()).data) throw Error("Passport unavailable.");
    const r = await db
      .from("spend_events")
      .select("id,kind,facts,event_date,evidence_id")
      .eq("passport_id", data.id)
      .order("event_date", { ascending: false });
    if (r.error) throw Error("History unavailable.");
    return (r.data ?? []) as {
      id: string;
      kind: string;
      facts: Record<string, string>;
      event_date: string;
      evidence_id: string | null;
    }[];
  });
export const addRecordedPayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    scope
      .extend({
        passport: z.uuid(),
        request: z.uuid(),
        date: z.iso.date(),
        amount: z.string().regex(/^\d{1,10}(?:\.\d{1,4})?$/),
        currency: z.string().regex(/^[A-Z]{3}$/),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { spendDb, spendAccess } = await import("./spend.server");
    await spendAccess(context.userId, data.workspaceId);
    let q = spendDb
      .from("home_items")
      .select("id")
      .eq("user_id", context.userId)
      .eq("section", "subscriptions")
      .eq("id", data.passport);
    q = data.workspaceId ? q.eq("workspace_id", data.workspaceId) : q.is("workspace_id", null);
    if (!(await q.maybeSingle()).data) throw Error("Passport unavailable.");
    const r = await spendDb.from("spend_events").upsert(
      {
        id: data.request,
        passport_id: data.passport,
        kind: "payment",
        event_date: data.date,
        facts: {
          amount: data.amount,
          currency: data.currency,
          source: "manual",
          status: "recorded",
        },
      },
      { onConflict: "id", ignoreDuplicates: true },
    );
    if (r.error) throw Error("Payment could not be recorded.");
  });

export const loadInsights = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => scope.parse(d))
  .handler(
    async ({ data, context }) =>
      (await (await import("./spend.server")).scopedInsights(context.userId, data.workspaceId))
        .insights,
  );
export const analyseCandidate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => scope.extend({ id: z.uuid() }).parse(d))
  .handler(async ({ data, context }) =>
    (await import("./spend-discovery.server")).analyseDiscovery(
      context.userId,
      data.workspaceId,
      data.id,
    ),
  );
