import { type Row, type Item, units, decimal, today, summarise, month } from "./finops";
import type { Commitment } from "./spend";
export type EntryItem = Item & {
  supplier: string;
  title: string;
  category: string;
  subscription: string;
  cycle: string;
  period: string;
  origin: string;
  state?: string;
};
export type Entry = { id: string; bill: string | null; posted: string; item: EntryItem };
export type Event = {
  id: string;
  passport_id: string;
  kind: string;
  facts: Record<string, string>;
  event_date: string;
};
export type Card = {
  saving?: { amount: string; currency: string; reason: string };
  id: string;
  title: string;
  supplier: string;
  category: string;
  status: string;
  rows: Row[];
  due: string;
  group: string;
  logo?: string | undefined;
  connector?: string | undefined;
  sub?: Commitment | undefined;
  entry?: Entry;
  paid?: string;
  open?: string;
  invoice?: Row;
};
export const billCategory = (s: string) =>
  /^(utilities|telecom|home services|bill|electricity|gas|water|council tax|rent|mortgage|broadband|mobile phone|vehicle finance|supplier invoices|office rent)$/i.test(
    s,
  );
export function project(
  subs: { id: string; value: Commitment }[],
  entries: Entry[],
  events: Event[],
  external: Row[],
  brands: {
    key: string;
    name: string;
    logo_path: string | null;
    categories: string[];
    monitored?: boolean;
  }[],
  connected: string[],
  now = today(),
  optimise = false,
) {
  const subscriptions: Card[] = [],
    bills: Card[] = [],
    apps = new Map<string, Card>(),
    all: Row[] = [];
  const brand = (name: string) =>
    brands.find((b) => [b.key, b.name].some((x) => x.toLowerCase() === name.toLowerCase()));
  function track(c: Card) {
    const app = apps.get(c.group) ?? {
      id: c.group,
      title: c.supplier,
      supplier: c.supplier,
      category: c.category,
      logo: c.logo,
      status: c.connector && connected.includes(c.connector) ? "Connected" : "Evidence tracking",
      connector: c.connector,
      group: c.group,
      rows: [] as Row[],
      due: "",
    };
    app.rows.push(...c.rows);
    apps.set(c.group, app);
    all.push(...c.rows);
  }
  const schedule = (
    c: Card,
    cycle: string,
    amount: string,
    currency: string,
    day: string,
    end?: string,
  ) => {
    const kind =
      cycle === "monthly"
        ? "Monthly"
        : cycle === "yearly"
          ? "Annual"
          : cycle === "quarterly"
            ? "Quarterly"
            : null;
    if (kind && amount && currency && day)
      c.rows.push({
        provider: c.supplier,
        source: "Commitment",
        id: c.id,
        posted: "",
        item: { ref: c.id, day, kind, amount, currency, ...(end ? { end } : {}) },
      });
  };
  for (const { id, value: v } of subs) {
    const c: Card = {
      id,
      title: v.product,
      supplier: v.provider,
      category: v.category || "Subscription",
      status: v.status,
      rows: [],
      due: v.due,
      group: "contract-" + id,
      logo: brand(v.provider)?.key,
      sub: v,
    };
    if (v.status === "active")
      schedule(c, v.frequency, v.amount, v.currency, v.due || v.start, v.contractEnd);
    for (const e of events.filter((e) => e.passport_id === id && e.kind === "payment")) {
      const { amount, currency, status } = e.facts;
      if (
        amount &&
        currency &&
        (!status || ["recorded", "paid", "confirmed"].includes(status)) &&
        e.event_date <= now
      )
        c.rows.push({
          id: e.id,
          posted: e.event_date,
          source: "Subscription",
          provider: c.supplier,
          item: { ref: e.id, amount, currency, kind: "Payment", day: e.event_date },
        });
    }
    if (
      optimise &&
      v.status === "active" &&
      v.removableSeats === "yes" &&
      v.usageDate &&
      v.usageDate <= now &&
      Date.parse(now) - Date.parse(v.usageDate) <= 2592000000 &&
      v.seats &&
      v.activeSeats &&
      v.currency &&
      v.frequency &&
      v.amount &&
      v.seatPrice &&
      units(v.seatPrice) * BigInt(v.seats) <= units(v.amount)
    ) {
      const unused = BigInt(v.seats) - BigInt(v.activeSeats),
        periods = { weekly: 52, monthly: 12, quarterly: 4, yearly: 1 }[v.frequency];
      const annual = unused * units(v.seatPrice) * BigInt(periods);
      if (annual > 0n)
        c.saving = {
          currency: v.currency,
          amount: decimal(annual),
          reason:
            v.product +
            " · " +
            unused +
            " unused licences on " +
            date(v.usageDate) +
            " × " +
            cash(v.seatPrice, v.currency) +
            " × " +
            periods +
            " periods = " +
            cash(decimal(annual), v.currency) +
            " potential annual savings. Medium confidence. Verify removal terms at renewal.",
        };
    }
    track(c);
    if (c.saving) apps.get(c.group)!.saving = c.saving;
    if (billCategory(v.category)) bills.push(c);
    else subscriptions.push(c);
  }
  for (const b of entries.filter((e) => e.item.kind === "Outstanding")) {
    const v = b.item,
      sub = subscriptions.find((c) => c.id === v.subscription);
    const list = entries.filter((e) => e.bill === b.id);
    const paid = list.reduce(
      (a, e) => a + (e.item.kind === "Payment" ? units(e.item.amount) : 0n),
      0n,
    );
    const state = list.filter((e) => e.item.state).at(-1)?.item.state;
    const open = state === "Cancelled" ? 0n : units(v.amount) - paid;
    const c: Card = {
      id: b.id,
      entry: b,
      group: sub?.group ?? "supplier-" + v.supplier,
      title: v.title,
      supplier: v.supplier,
      logo: brand(v.supplier)?.key,
      category: v.category,
      status:
        state === "Cancelled" || state === "Disputed"
          ? state
          : !open
            ? "Paid"
            : v.day < now
              ? "Overdue"
              : paid
                ? "Partially paid"
                : "Upcoming",
      due: v.day,
      paid: decimal(paid),
      open: decimal(open),
      rows: list
        .filter((e) => !e.item.state)
        .map((e) => ({
          id: e.id,
          item: e.item,
          posted: e.posted,
          source: e.item.origin,
          provider: v.supplier,
        })),
    };
    c.rows.push({
      id: b.id,
      provider: v.supplier,
      posted: b.posted,
      source: "Invoice balance",
      item: { ...v, day: b.posted.slice(0, 10), amount: c.open! },
    });
    if (state !== "Cancelled" && !v.subscription) schedule(c, v.cycle, v.amount, v.currency, v.day);
    sub?.rows.push(...c.rows);
    track(c);
    bills.push(c);
  }
  const recorded = new Set(external.map((r) => r.provider));
  for (const b of brands) {
    if (!b.monitored || !connected.includes(b.key) || recorded.has(b.key)) continue;
    track({
      id: "connector-" + b.key,
      group: "connector-" + b.key,
      connector: b.key,
      logo: b.key,
      title: b.name,
      supplier: b.name,
      category: b.categories.join(" · ") || "Application",
      status: "Connected",
      rows: [],
      due: "",
    });
  }
  for (const r of external) {
    const b = brand(r.provider),
      v = r.item;
    const c: Card = {
      id: r.id,
      group: "connector-" + r.provider + (v.account ? "/" + v.account : ""),
      connector: r.provider,
      logo: r.provider,
      title: v.service || v.ref,
      supplier: (b?.name || r.provider) + (v.account ? " · " + v.account : ""),
      category: b?.categories?.join(" · ") || "Application",
      status: v.kind,
      rows: [r],
      due: "",
      invoice: r,
    };
    track(c);
    if (["Invoice", "Outstanding", "Payment"].includes(v.kind)) bills.push(c);
  }
  for (const c of subscriptions)
    for (const r of c.rows.filter((r) => r.source === "Subscription"))
      bills.push({
        ...c,
        id: r.id,
        rows: [r],
        sub: undefined,
        invoice: r,
        due: "",
        status: "Paid",
      });
  return { subscriptions, bills, apps: [...apps.values()], all };
}
export function cash(n: string, c: string) {
  if (!n || n === "Unavailable" || !c) return "—";
  const [a, d] = n.split(" · ");
  return (
    new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency: c,
      maximumFractionDigits: 8,
    }).format(Number(a)) + (d ? " · " + date(d) : "")
  );
}
export function date(d?: string | null) {
  return d
    ? new Date(d).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" })
    : "—";
}
export function metric(g: ReturnType<typeof summarise>, name: string) {
  return (
    g
      .map((v) => cash(v.metrics[name] ?? "", v.currency))
      .filter((x) => x !== "—")
      .join(" / ") || "—"
  );
}
export function primary(c: Card, g = summarise(c.rows)): [string, string][] {
  const m = (k: string) => metric(g, k);
  const v = c.entry?.item ?? c.invoice?.item;
  if (v)
    return [
      ["Invoice amount", v.kind === "Payment" ? "—" : cash(v.amount, v.currency)],
      ["Amount paid", cash(c.paid ?? (v.kind === "Payment" ? v.amount : ""), v.currency)],
      ["Outstanding balance", m("Outstanding")],
      ["Due date", date(c.due)],
      ["Last payment", m("Last payment")],
      ["Next recurring payment", m("Next expected")],
    ];
  return [
    ["Recorded spend", m("Recorded net cash")],
    [
      m("Month incurred") === "—" ? "Current month · paid" : "Current month · incurred",
      m("Month incurred") === "—" ? m("Month net cash") : m("Month incurred"),
    ],
    ["Last payment", m("Last payment")],
    ["Next expected payment", m("Next expected")],
    ["12-month fixed forecast", m("12-month fixed forecast")],
    ["Potential annual savings", c.saving ? cash(c.saving.amount, c.saving.currency) : "—"],
  ];
}
export function within(d: string, n: number) {
  return d >= today() && Date.parse(d) - Date.parse(today()) <= 86400000 * n;
}
export function period(n: number) {
  return month(today(), n).slice(0, 7);
}
