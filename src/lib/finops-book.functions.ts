import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { project, primary, type Entry, type Event } from "./finops-views";
import { sections, report, escapeHtml, units, today } from "./finops";
import { fromFields, type Commitment } from "./spend";
import type { SupabaseClient } from "@supabase/supabase-js";
const scope = z.object({ w: z.uuid().nullable(), owner: z.uuid().optional() });
async function read(db: SupabaseClient, u: string, d: z.infer<typeof scope>) {
  const { spendDb, spendAccess } = await import("./spend.server");
  const owner = d.owner ?? u,
    privateAccess = owner === u,
    w = d.w;
  const plan = await spendAccess(u, w, "subscriptions", owner);
  const server = await import("./finops.server");
  const external =
    privateAccess && (await server.flag(u, "ledger"))
      ? (await server.snapshot(u, w, null)).rows
      : [];
  const subs: { id: string; value: Commitment }[] = [],
    entries: Entry[] = [],
    events: Event[] = [];
  for (let i = 0; ; i += 100) {
    const q = db
      .from("home_items")
      .select("id,fields")
      .eq("section", "subscriptions")
      .eq("user_id", owner)
      .order("id")
      .range(i, i + 99);
    const res = await (w ? q.eq("workspace_id", w) : q.is("workspace_id", null));
    if (!res.data) throw Error("Cannot read commitments");
    for (const row of res.data) {
      const v = fromFields(row.fields);
      if (v.success) subs.push({ id: row.id, value: v.data });
    }
    if (res.data.length)
      for (let j = 0; ; j += 500) {
        const t = await db
          .from("spend_events")
          .select("passport_id,id,kind,facts,event_date")
          .in(
            "passport_id",
            res.data.map((r) => r.id),
          )
          .order("id")
          .range(j, j + 499);
        if (!t.data) throw Error("History unavailable");
        events.push(...(t.data as Event[]));
        if (t.data.length < 500) break;
      }
    if (res.data.length < 100) break;
  }
  if (privateAccess)
    for (let i = 0; ; i += 500) {
      const q = spendDb
        .from("finops_entries")
        .select("id,bill,item,posted")
        .eq("user_id", u)
        .order("posted")
        .order("id")
        .range(i, i + 499);
      const r = await (w ? q.eq("workspace_id", w) : q.is("workspace_id", null));
      if (!r.data) throw Error("Bills unavailable");
      entries.push(...(r.data as Entry[]));
      if (r.data.length < 500) break;
    }
  const keys = [
    ...new Set([
      ...external.map((r) => r.provider),
      ...subs.map((r) => r.value.provider.toLowerCase().replace(/ /g, "-")),
      ...entries.map((r) => r.item.supplier.toLowerCase().replace(/ /g, "-")),
    ]),
  ].filter((k) => /^[a-z0-9.-]+$/.test(k));
  const brands: Parameters<typeof project>[4] = [];
  for (let i = 0; i < keys.length; i += 60) {
    const b = await spendDb
      .from("spend_providers")
      .select("key,name,logo_path,categories")
      .in("key", keys.slice(i, i + 60));
    brands.push(...(b.data ?? []));
  }
  const cq = spendDb
    .from("spend_connections")
    .select("provider,created_at")
    .eq("user_id", u)
    .eq("status", "connected");
  const connections = privateAccess
    ? ((await (w ? cq.eq("workspace_id", w) : cq.is("workspace_id", null))).data ?? [])
    : [];
  return {
    subs,
    entries,
    events,
    external,
    brands,
    connections: connections as { provider: string; created_at: string }[],
    privateAccess,
    insights: plan.subscription_spend_insights?.on === true,
    exportable:
      privateAccess &&
      (plan.asset_passport?.on === true || plan.equipment_digital_passports?.on === true),
  };
}
export const book = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => scope.parse(v))
  .handler(({ context: c, data: d }) => read(c.supabase, c.userId, d));
const text = z.string().trim().max(150);
const amount = z.string().regex(/^\d{1,10}(\.\d{1,4})?$/);
const entry = z.object({
  kind: z.enum(["Payment", "Refund", "Outstanding", "Budget"]),
  supplier: text.min(1),
  title: text.min(1),
  category: text,
  subscription: z.union([z.uuid(), z.literal("")]),
  cycle: z.enum(["", "monthly", "quarterly", "yearly", "variable"]),
  period: text,
  origin: z.enum(["Manual confirmation", "Statement reviewed", "Receipt reviewed"]),
  ref: text.min(1),
  amount,
  currency: z.string().regex(/^[A-Z]{3}$/),
  day: z.iso.date(),
  tax: z.union([amount, z.literal("")]),
});
export const postEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => scope.extend({ bill: z.uuid().nullable(), item: entry }).parse(v))
  .handler(async ({ context: c, data: d }) => {
    const { spendDb, spendAccess } = await import("./spend.server");
    const u = c.userId,
      v = d.item,
      plan = await spendAccess(u, d.w);
    if (
      (d.owner && d.owner !== u) ||
      (v.kind === "Budget" && !plan.subscription_spend_insights?.on)
    )
      throw Error("Owner access required");
    if (
      units(v.amount) <= 0n ||
      (v.tax && units(v.tax) > units(v.amount)) ||
      !!d.bill !== ["Payment", "Refund"].includes(v.kind) ||
      (d.bill && v.day > today())
    )
      throw Error("Check date, tax and amount.");
    if (v.subscription) {
      const res = await c.supabase
        .from("home_items")
        .select("workspace_id")
        .eq("section", "subscriptions")
        .eq("user_id", u)
        .eq("id", v.subscription)
        .single();
      if (!res.data || res.data.workspace_id !== d.w) throw Error("Subscription unavailable");
    }
    if (d.bill) {
      const b = await spendDb
        .from("finops_entries")
        .select("item,workspace_id")
        .eq("id", d.bill)
        .eq("user_id", u)
        .single();
      if (!b.data || b.data.workspace_id !== d.w || b.data.item.supplier !== v.supplier)
        throw Error("Bill unavailable");
    }
    const identity_key = JSON.stringify([v.supplier.toLowerCase(), v.kind, v.ref.toLowerCase()]);
    const r = await spendDb
      .from("finops_entries")
      .insert({ item: v, user_id: u, workspace_id: d.w, bill: d.bill, identity_key });
    if (!r.error) return "Recorded";
    const q = spendDb
      .from("finops_entries")
      .select("bill,item")
      .eq("user_id", u)
      .eq("identity_key", identity_key);
    const old = (await (d.w ? q.eq("workspace_id", d.w) : q.is("workspace_id", null)).maybeSingle())
      .data;
    if (
      old &&
      old.bill === d.bill &&
      Object.entries(v).every(([k, val]) => k === "origin" || old.item[k] === val)
    )
      return "Already recorded";
    throw Error(
      "Check for a conflicting reference, currency or an amount exceeding the remaining balance.",
    );
  });
export const spendReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) =>
    scope
      .extend({
        section: z.enum(["subscriptions", "bills", "apps"]),
        id: z.string().max(600),
        anchor: z.uuid().nullable(),
        selected: z
          .array(z.enum([...sections, "Account"]))
          .min(1)
          .max(6),
      })
      .parse(v),
  )
  .handler(async ({ context: c, data: d }) => {
    const b = await read(c.supabase, c.userId, d);
    if (!b.exportable || (!b.insights && (d.section === "apps" || d.selected.includes("Insights"))))
      throw Error("Export unavailable");
    const p = project(
      b.subs,
      b.entries,
      b.events,
      b.external,
      b.brands,
      b.connections.map((x) => x.provider),
    );
    const card = p[d.section].find((x) => x.id === d.id);
    if (!card && (d.section !== "apps" || d.id)) throw Error("Record unavailable");
    const title = card?.title ?? "Spend insights";
    const details =
      card && d.selected.includes("Account")
        ? [
            card.supplier,
            card.category,
            card.status,
            card.sub?.plan,
            card.entry?.item.ref,
            card.due,
          ]
            .filter(Boolean)
            .join(" · ")
        : "";
    const metrics =
      card && d.selected.includes("Overview")
        ? primary(card)
            .filter(([k]) => !k.includes("forecast") || d.selected.includes("Forecast"))
            .map((x) => x.join(" · "))
            .join(" / ")
        : "";
    const html = report(title, card?.rows ?? p.all, d.selected).replace(
      "</h1>",
      () => "</h1><p>" + escapeHtml(details) + "</p><p>" + escapeHtml(metrics) + "</p>",
    );
    if (!d.anchor) return { html, token: "" };
    if (
      !b.subs.some((x) => x.id === d.anchor) ||
      (await c.supabase.rpc("can_share_passport")).data !== true
    )
      throw Error("Choose an owned subscription on a plan that permits sharing");
    const result = await c.supabase
      .from("passport_shares")
      .insert({
        item_id: d.anchor,
        workspace_id: d.w,
        title,
        html,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
      })
      .select("token")
      .single();
    if (!result.data) throw Error("Cannot share this report");
    return { html: "", token: result.data.token };
  });
