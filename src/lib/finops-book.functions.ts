import { documentFor, privacyOptions } from "./finops-document";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { project, type Entry, type Event } from "./finops-views";
import { units, today } from "./finops";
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
    privateAccess && (await server.flag(u, "ledger", w))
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
  const cq = spendDb
    .from("spend_connections")
    .select("provider,created_at,finops_jobs(recurring)")
    .eq("account_id", owner)
    .eq("user_id", u)
    .eq("status", "connected");
  const connections = privateAccess
    ? ((await (w ? cq.eq("workspace_id", w) : cq.is("workspace_id", null))).data ?? [])
    : [];
  const monitored =
    privateAccess && (await server.flag(u, "ledger", w))
      ? connections
          .filter((c) => [c.finops_jobs].flat().some((job) => job?.recurring))
          .map((c) => c.provider)
      : [];
  const keys = [
    ...new Set([
      ...monitored,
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
    brands.push(...(b.data ?? []).map((v) => ({ ...v, monitored: monitored.includes(v.key) })));
  }
  return {
    subs,
    entries,
    events,
    external,
    brands,
    connections: connections.map(({ provider, created_at }) => ({ provider, created_at })),
    privateAccess,
    optimise:
      plan.subscription_optimization?.on === true &&
      plan.saas_usage_intelligence?.on === true &&
      plan.subscription_spend_insights?.on === true,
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
const target = scope.extend({
  section: z.enum(["subscriptions", "bills", "apps"]),
  id: z.string().max(600),
});
async function resolveTarget(db: SupabaseClient, u: string, d: z.infer<typeof target>) {
  const { spendDb } = await import("./spend.server");
  const permission = await spendDb.rpc("workspace_allowance_account", {
    _actor: u,
    _owner: d.owner ?? u,
    _workspace: d.w,
  });
  if (permission.data !== u) throw Error("Only the current record owner may export or share");
  const b = await read(db, u, d);
  if (!b.exportable || (d.section === "apps" && !b.insights)) throw Error("Export unavailable");
  const p = project(
    b.subs,
    b.entries,
    b.events,
    b.external,
    b.brands,
    b.connections.map((x) => x.provider),
    today(),
    b.optimise,
  );
  const card = p[d.section].find((x) => x.id === d.id);
  if (!card && (d.section !== "apps" || d.id)) throw Error("Record unavailable");
  return { card, p, b };
}
export const spendReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) =>
    target
      .extend({
        days: z
          .number()
          .refine((n) => [1, 7, 30].includes(n))
          .nullable(),
        selected: z.array(z.string().max(40)).min(1).max(20),
        privacy: z.array(z.string().refine((k) => privacyOptions.some((o) => o === k))).max(3),
      })
      .strict()
      .parse(v),
  )
  .handler(async ({ context: c, data: d }) => {
    const { card, p, b } = await resolveTarget(c.supabase, c.userId, d);
    const { title, html } = documentFor(d.section, card, p, b.insights, d.selected, d.privacy);
    if (!d.days) return { html, token: "", expires: "" };
    if (!card || (await c.supabase.rpc("can_share_passport")).data !== true)
      throw Error("Sharing unavailable");
    const { spendDb } = await import("./spend.server");
    const r = await spendDb
      .from("finops_links")
      .insert({
        user_id: c.userId,
        workspace_id: d.w,
        section: d.section,
        record: card.id,
        subscription: card.group.startsWith("contract-") ? card.group.slice(9) : null,
        invoice: card.entry?.id ?? null,
        days: d.days,
        title,
        html,
      })
      .select("token,expires_at")
      .single();
    if (!r.data) throw Error("Sharing unavailable");
    return { html: "", token: String(r.data.token), expires: String(r.data.expires_at) };
  });
export const spendLinks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => target.extend({ revoke: z.uuid().nullable() }).strict().parse(v))
  .handler(async ({ context: c, data: d }) => {
    const { card } = await resolveTarget(c.supabase, c.userId, d);
    if (!card) throw Error("Record unavailable");
    const { spendDb } = await import("./spend.server");
    const match = { user_id: c.userId, section: d.section, record: d.id };
    if (d.revoke) {
      const q = spendDb
        .from("finops_links")
        .update({ revoked: true })
        .match(match)
        .eq("id", d.revoke);
      const result = await (d.w ? q.eq("workspace_id", d.w) : q.is("workspace_id", null))
        .select("id")
        .single();
      if (!result.data) {
        if (d.section !== "subscriptions") throw Error("Link unavailable");
        const old = c.supabase
          .from("passport_shares")
          .update({ revoked: true })
          .eq("user_id", c.userId)
          .eq("item_id", d.id)
          .eq("id", d.revoke);
        if (
          !(
            await (d.w ? old.eq("workspace_id", d.w) : old.is("workspace_id", null))
              .select("id")
              .single()
          ).data
        )
          throw Error("Link unavailable");
      }
    }
    const q = spendDb
      .from("finops_links")
      .select("id,title,token,created_at,expires_at,revoked,views")
      .match(match)
      .order("created_at", { ascending: false });
    const r = await (d.w ? q.eq("workspace_id", d.w) : q.is("workspace_id", null));
    if (!r.data) throw Error("History unavailable");
    const links = r.data as {
      id: string;
      title: string;
      token: string;
      created_at: string;
      expires_at: string;
      revoked: boolean;
      views: number;
    }[];
    // Old snapshots used subscriptions for permission, even for other records.
    // Keep revocation on the old permission anchor without returning content or tokens.
    if (d.section === "subscriptions") {
      const prev = c.supabase
        .from("passport_shares")
        .select("id,created_at,expires_at,revoked,views")
        .eq("user_id", c.userId)
        .eq("item_id", d.id)
        .order("created_at", { ascending: false });
      const old = await (d.w ? prev.eq("workspace_id", d.w) : prev.is("workspace_id", null));
      if (!old.data) throw Error("History unavailable");
      for (const link of old.data) links.push({ ...link, token: "", title: "Legacy permission" });
    }
    return links;
  });

export const billState = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) =>
    scope.extend({ id: z.uuid(), state: z.enum(["Cancelled", "Disputed", "Confirmed"]) }).parse(v),
  )
  .handler(async ({ context: c, data: d }) => {
    const { spendAccess, spendDb } = await import("./spend.server");
    await spendAccess(c.userId, d.w);
    const r = await spendDb
      .from("finops_entries")
      .select("workspace_id,item")
      .eq("user_id", c.userId)
      .eq("id", d.id)
      .single();
    if (!r.data || r.data.workspace_id !== d.w || r.data.item.kind !== "Outstanding")
      throw Error("Unavailable");
    const saved = await spendDb.from("finops_entries").insert({
      bill: d.id,
      user_id: c.userId,
      workspace_id: d.w,
      identity_key: crypto.randomUUID(),
      item: { ...r.data.item, kind: "Invoice", state: d.state },
    });
    if (saved.error) throw Error("Only unpaid obligations can be cancelled.");
  });
