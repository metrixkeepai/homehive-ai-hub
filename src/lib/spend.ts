import { z } from "zod";

const optionalText = z.string().trim().max(240).default("");
const money = z
  .string()
  .trim()
  .regex(/^(?:\d{1,10}(?:\.\d{1,4})?)?$/)
  .default("");
const date = z.union([z.iso.date(), z.literal("")]).default("");
export const commitment = z
  .object({
    provider: z.string().trim().min(1).max(150),
    product: z.string().trim().min(1).max(200),
    plan: optionalText,
    category: optionalText,
    amount: money,
    currency: z.union([z.string().regex(/^[A-Z]{3}$/), z.literal("")]).default(""),
    frequency: z.enum(["", "weekly", "monthly", "quarterly", "yearly"]).default(""),
    status: z.enum(["active", "trial", "unknown", "cancelled", "archived"]).default("unknown"),
    start: date,
    due: date,
    trialEnd: date,
    contractEnd: date,
    paymentHint: optionalText,
    seatPrice: money,
    usageDate: date,
    removableSeats: z.enum(["", "yes", "no"]).default(""),
    owner: optionalText,
    department: optionalText,
    costCentre: optionalText,
    seats: z
      .string()
      .regex(/^\d{0,7}$/)
      .default(""),
    activeSeats: z
      .string()
      .regex(/^\d{0,7}$/)
      .default(""),
    cancellationUrl: z.union([z.url({ protocol: /^https$/ }), z.literal("")]).default(""),
    notes: z.string().trim().max(1200).default(""),
  })
  .refine(
    (v) => v.activeSeats === "" || v.seats === "" || Number(v.activeSeats) <= Number(v.seats),
    { message: "Active licences exceed the licence count." },
  );
export type Commitment = z.infer<typeof commitment>;
export const labels: Record<keyof Commitment, string> = {
  provider: "Provider",
  product: "Product",
  plan: "Plan",
  category: "Category",
  amount: "Amount",
  currency: "Currency",
  frequency: "Frequency",
  status: "Status",
  start: "Start date",
  due: "Renewal date",
  trialEnd: "Trial end",
  contractEnd: "Contract end",
  paymentHint: "Payment method hint",
  seatPrice: "Price per licence per billing interval",
  usageDate: "Licence usage verified on",
  removableSeats: "Can unused licences be removed at renewal?",
  owner: "Owner",
  department: "Department",
  costCentre: "Cost centre",
  seats: "Licences",
  activeSeats: "Active licences",
  cancellationUrl: "Cancellation URL",
  notes: "Notes",
};
export const keys = Object.keys(labels) as (keyof Commitment)[];
export const fieldsFor = (v: Commitment) =>
  keys.filter((k) => v[k] !== "").map((k) => [labels[k], v[k]]);
export function fromFields(fields: unknown) {
  const rows = Array.isArray(fields)
    ? fields.filter((f) => Array.isArray(f) && typeof f[0] === "string" && typeof f[1] === "string")
    : [];
  const values = Object.fromEntries(rows);
  return commitment.safeParse(Object.fromEntries(keys.map((k) => [k, values[labels[k]]])));
}
export const amountText = (n: number, c: string) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: c }).format(n);
export function totals(rows: Commitment[], today = new Date().toISOString().slice(0, 10)) {
  const end = new Date(today + "T00:00:00Z");
  end.setUTCDate(end.getUTCDate() + 30);
  const monthly: Record<string, number> = {};
  let active = 0,
    renewals = 0,
    unpriced = 0,
    seats = 0;
  for (const v of rows) {
    if (!["active", "trial"].includes(v.status)) continue;
    const due = v.status === "trial" ? v.trialEnd || v.due : v.due;
    if (due && due >= today && due <= end.toISOString().slice(0, 10)) renewals++;
    if (v.status !== "active") continue;
    active++;
    seats += Number(v.seats);
    if (!v.currency || v.amount === "" || !v.frequency) {
      unpriced++;
      continue;
    }
    const factor = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3, yearly: 1 / 12 }[v.frequency];
    monthly[v.currency] = (monthly[v.currency] ?? 0) + Number(v.amount) * factor;
  }
  return { monthly, active, renewals, unpriced, seats };
}

export function discover(title: string, input: unknown): Partial<Commitment> | null {
  if (!Array.isArray(input)) return null;
  const fields = new Map<string, string>();
  for (const row of input) {
    const [k, v] = Array.isArray(row) ? row : [row?.label, row?.value];
    if (typeof k === "string" && typeof v === "string" && v.length <= 240)
      fields.set(k.trim().toLowerCase(), v.trim());
  }
  const text = [title, ...fields.values()].join(" ");
  if (
    !/\b(subscription|licen[cs]es?|membership|trial|recurring|renewal|auto[- ]renew|monthly|yearly|annually|quarterly)\b/i.test(
      text,
    )
  )
    return null;
  const facts: Partial<Commitment> = { product: (fields.get("product") || title).slice(0, 200) };
  const provider =
    fields.get("provider") ||
    fields.get("vendor") ||
    fields.get("merchant") ||
    fields.get("retailer");
  if (provider) facts.provider = provider;
  const period = text.match(/\b(weekly|monthly|quarterly|yearly|annually)\b/i)?.[1]?.toLowerCase();
  if (period)
    facts.frequency = (period === "annually" ? "yearly" : period) as Commitment["frequency"];
  const raw =
    fields.get("recurring amount") ||
    fields.get("recurring price") ||
    fields.get("subscription amount");
  if (raw) {
    const m = /^(?:(GBP|USD|EUR|£|€)\s*)?(\d+(?:\.\d{1,4})?)$/i.exec(raw);
    if (m) {
      facts.amount = m[2]!;
      const c = m[1]?.toUpperCase() || fields.get("currency")?.toUpperCase();
      if (c) facts.currency = c === "£" ? "GBP" : c === "€" ? "EUR" : c;
    }
  }
  for (const [field, k] of [
    ["renewal date", "due"],
    ["trial end", "trialEnd"],
  ] as const) {
    const d = fields.get(field);
    if (d && z.iso.date().safeParse(d).success) facts[k] = d;
  }
  if (facts.trialEnd) facts.status = "trial";
  return facts;
}
export function similar(a: Partial<Commitment>, b: Partial<Commitment>) {
  const norm = (x: string | undefined) => x?.normalize("NFKC").trim().toLowerCase();
  return (
    !!a.provider &&
    norm(a.provider) === norm(b.provider) &&
    !!a.product &&
    norm(a.product) === norm(b.product)
  );
}
