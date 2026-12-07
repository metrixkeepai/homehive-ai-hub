import { flagOn } from "./features";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { discover } from "./spend";
export const spendDb: SupabaseClient = supabaseAdmin;
export async function spendRollout(user: string, ws: string | null = null, owner = user) {
  if (process.env["APP_ENV"] !== "staging") return false;
  if (owner !== user || ws) {
    const access = await spendDb.rpc("workspace_allowance_account", {
      _actor: user,
      _owner: owner,
      _workspace: ws,
    });
    if (access.data !== owner) return false;
  }
  if (ws) {
    const [{ data: workspace }, { data: rule }] = await Promise.all([
      spendDb.from("workspaces").select("type").eq("owner_id", owner).eq("id", ws).maybeSingle(),
      spendDb
        .from("feature_flags")
        .select("enabled,audiences,rollout")
        .eq("key", "subscription_intelligence")
        .maybeSingle(),
    ]);
    if (workspace?.type === "business" && rule && flagOn(rule, "business", owner)) return true;
  }
  const [flag, qa] = await Promise.all([
    spendDb.rpc("feature_enabled", { _user: owner, _key: "subscription_intelligence" }),
    spendDb.from("spend_qa_users").select("user_id").eq("user_id", owner).maybeSingle(),
  ]);
  return flag.data === true || !!qa.data;
}
export async function spendAccess(
  user: string,
  ws: string | null,
  key: string | null = "subscriptions",
  account = user,
) {
  if (account !== user) {
    const authorized = await spendDb.rpc("workspace_allowance_account", {
      _actor: user,
      _owner: account,
      _workspace: ws,
    });
    if (authorized.error || authorized.data !== account) throw Error("Workspace unavailable.");
  }
  if (!(await spendRollout(user, ws, account)))
    throw Error("Subscription intelligence is unavailable.");
  const [{ data: p, error }, owner] = await Promise.all([
    spendDb.rpc("account_entitlements", { _user: account }),
    ws
      ? spendDb.from("workspaces").select("id").eq("id", ws).eq("owner_id", account).maybeSingle()
      : Promise.resolve({ data: true, error: null }),
  ]);
  if (owner.error || !owner.data) throw Error("Workspace unavailable.");
  if (error || !p || (key !== null && p[key]?.on !== true))
    throw Error("Your plan does not include this feature.");
  return p;
}
export async function evidenceDiscovery(user: string, ws: string | null) {
  await spendAccess(user, ws, "subscription_email_discovery");
  for (const source of ["documents", "google_mail", "outlook"] as const) {
    const isDoc = source === "documents";
    let last = "";
    for (;;) {
      let q = isDoc
        ? spendDb.from("home_items").select("id,title,fields").eq("section", "documents")
        : spendDb
            .from("connector_reviews")
            .select("id,title,proposals")
            .eq("provider", source)
            .in("state", ["pending", "approved", "pending_evidence"]);
      q = q.eq("user_id", user).order("id").limit(150);
      q = ws ? q.eq("workspace_id", ws) : q.is("workspace_id", null);
      if (last) q = q.gt("id", last);
      const { data, error } = await q;
      if (error) throw Error("Subscription evidence could not be read.");
      const batch = (data ?? []).flatMap((raw) => {
        const row = raw as unknown as {
          id: string;
          title: string;
          fields?: unknown;
          proposals?: { title: string; fields: unknown }[];
        };
        const records = isDoc ? [{ title: row.title, fields: row.fields }] : (row.proposals ?? []);
        return records.flatMap((rec, i) => {
          const facts = discover(rec.title || row.title, rec.fields);
          return facts
            ? [
                {
                  user_id: user,
                  workspace_id: ws,
                  source,
                  evidence_key: row.id + ":" + i,
                  facts,
                  state: facts.provider && facts.frequency ? "likely" : "needs_review",
                },
              ]
            : [];
        });
      });
      if (batch.length) {
        const { error: saved } = await spendDb.from("spend_candidates").upsert(batch, {
          onConflict: "user_id,workspace_id,source,evidence_key",
          ignoreDuplicates: true,
        });
        if (saved) throw Error("Subscription evidence could not be queued.");
      }
      if (!data || data.length < 150) break;
      last = data[data.length - 1]!.id;
    }
  }
}

export async function scopedInsights(user: string, ws: string | null, property?: string | null) {
  const { fromFields } = await import("./spend");
  const { spendInsights } = await import("./spend-insights");
  const ent = await spendAccess(user, ws, "subscription_spend_insights");
  const rows: { id: string; value: import("./spend").Commitment }[] = [];
  const events: {
    passport_id: string;
    kind: string;
    event_date: string;
    facts: Record<string, string>;
  }[] = [];
  const limit = 300;
  let last = "";
  for (;;) {
    let q = spendDb
      .from("home_items")
      .select("id,fields")
      .eq("section", "subscriptions")
      .eq("user_id", user)
      .order("id")
      .limit(limit);
    q = ws ? q.eq("workspace_id", ws) : q.is("workspace_id", null);
    if (last) q = q.gt("id", last);
    const result = await q;
    if (result.error) throw Error("Could not load subscription evidence.");
    let page = result.data ?? [];
    if (property && page.length) {
      const links = await spendDb
        .from("record_links")
        .select("source_item_id")
        .eq("user_id", user)
        .eq("confirmed", true)
        .eq("target_item_id", property)
        .in(
          "source_item_id",
          page.map((r) => r.id),
        );
      if (links.error) throw Error("Could not load related subscriptions.");
      const ids = new Set(links.data.map((r) => r.source_item_id));
      page = page.filter((r) => ids.has(r.id));
    }
    for (const r of page) {
      const v = fromFields(r.fields);
      if (v.success) rows.push({ id: r.id, value: v.data });
    }
    if (page.length) {
      let after = "";
      for (;;) {
        let eq = spendDb
          .from("spend_events")
          .select("id,passport_id,kind,event_date,facts")
          .in(
            "passport_id",
            page.map((r) => r.id),
          )
          .in("kind", ["price_change", "payment"])
          .order("id")
          .limit(500);
        if (after) eq = eq.gt("id", after);
        const result = await eq;
        if (result.error) throw Error("Could not load recorded payments.");
        events.push(...result.data);
        if (result.data.length < 500) break;
        after = result.data.at(-1)!.id;
      }
    }
    if (!result.data || result.data.length < limit) break;
    last = result.data.at(-1)!.id;
  }
  const insights = spendInsights(rows, events, new Date().toISOString().slice(0, 10));
  const canOptimise =
    ent.subscription_optimization?.on === true && ent.saas_usage_intelligence?.on === true;
  if (!canOptimise) {
    insights.annualSavings = {};
    insights.opportunities = [];
  }
  return { rows, events, insights, canOptimise };
}
