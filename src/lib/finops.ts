export const kinds = [
  "Payment",
  "Refund",
  "Outstanding",
  "Invoice",
  "Credit",
  "Incurred",
  "Monthly",
  "Quarterly",
  "Annual",
  "Budget",
] as const;
export type Kind = (typeof kinds)[number];
export type Item = {
  kind: Kind;
  amount: string;
  currency: string;
  ref: string;
  day: string;
  account?: string;
  service?: string;
  region?: string;
  project?: string;
  resource?: string;
  sku?: string;
  quantity?: string;
  unit?: string;
  end?: string;
  tax?: string;
  basis?: string;
};
export type Row = { provider: string; item: Item; source: string; id: string; posted: string };
export const cloud = ["aws", "mk-azure-billing", "mk-google-cloud-billing", "digitalocean"];
export const ai = [
  "openai",
  "openai-admin",
  "anthropic",
  "anthropic-admin",
  "google-gemini",
  "mk-vertex",
  "mk-bedrock",
  "mk-azure-openai",
  "mistral-ai",
  "groqcloud",
  "mk-together",
  "mk-huggingface",
  "elevenlabs",
];
export function sector(key: string) {
  return cloud.includes(key) ? "cloud" : ai.includes(key) ? "ai" : "apps";
}
export const operations: Record<string, string> = {
  github:
    "Weekly · personal metered usage and USD net charges. GitHub requires Plan read access. Existing OAuth grants may be insufficient.",
  xero: "Weekly · supplier invoice balances for one organisation. Requires read access to accounting transactions. No sales or bank transactions.",
  digitalocean:
    "Daily · latest 100 billing entries. Requires billing:read. US dollar payments and issued invoices only.",
  elevenlabs:
    "Daily · plan and character use. Supply only a restricted key with User read. No audio or billing transactions.",
  "openai-admin":
    "Daily · organisation costs by line item and project. Organisation admin access is broader than read access. Connection blocked pending restricted credentials.",
  "anthropic-admin":
    "Daily · organisation costs. Admin access is broader than read access. Connection blocked pending restricted credentials.",
};
export function operation(key: string) {
  return Object.hasOwn(operations, key) ? operations[key] : undefined;
}
export function today() {
  return new Date().toISOString().slice(0, 10);
}
const scale = 1000000000000n;
export function units(x: string) {
  if (!/^-?\d{1,18}(\.\d{1,12})?$/.test(x))
    throw Error("Use decimal amounts with at most 12 fractional digits.");
  const [major, minor = ""] = x.replace("-", "").split(".");
  return (x.startsWith("-") ? -1n : 1n) * (BigInt(major!) * scale + BigInt(minor.padEnd(12, "0")));
}
export function decimal(n: bigint) {
  const x = n < 0n ? -n : n;
  return (
    (n < 0n ? "-" : "") +
    String(x / scale) +
    "." +
    String(x % scale)
      .padStart(12, "0")
      .replace(/0+$/, "")
      .padEnd(2, "0")
  );
}
export function month(day: string, n: number) {
  const d = new Date(day + "T00:00:00Z"),
    a = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + n + 1, 0);
  d.setUTCDate(Math.min(a, d.getUTCDate()));
  return d.toISOString().slice(0, 10);
}
export function cadence(k: Kind) {
  return k === "Monthly" ? 1 : k === "Quarterly" ? 3 : k === "Annual" ? 12 : 0;
}
export function dates(v: Item, now: string) {
  const step = cadence(v.kind),
    until = month(now, 12),
    list: string[] = [];
  if (!step) return list;
  const gap =
    (Number(now.slice(0, 4)) - Number(v.day.slice(0, 4))) * 12 +
    Number(now.slice(5, 7)) -
    Number(v.day.slice(5, 7));
  for (let i = Math.max(0, Math.floor(gap / step) * step); ; i += step) {
    const day = month(v.day, i);
    if (day >= until || (v.end && day > v.end)) break;
    if (day >= now) list.push(day);
  }
  return list;
}
export function summarise(records: Row[], now = today()) {
  const unique = new Map<string, Row>();
  for (const r of records) {
    const k = JSON.stringify([r.provider, r.item.kind, r.item.ref]);
    if (unique.has(k) && JSON.stringify(unique.get(k)?.item) !== JSON.stringify(r.item))
      throw Error("Evidence conflict");
    unique.set(k, r);
  }
  const all = Array.from(unique.values()),
    mm = now.slice(0, 7),
    prev = month(now, -1).slice(0, 7),
    next = month(now, 1).slice(0, 7);
  return [...new Set(all.map((r) => r.item.currency))].sort().map((currency) => {
    const rows = all.filter((r) => r.item.currency === currency);
    const sums = new Map<string, bigint>();
    const add = (key: string, n: bigint) => sums.set(key, (sums.get(key) ?? 0n) + n);
    const fmt = (key: string) => (sums.has(key) ? decimal(sums.get(key)!) : "Unavailable");
    const changes: { day: string; amount: string; provider: string; ref: string }[] = [];
    const timeline = new Set<string>();
    let first = "",
      last = "",
      lastAmount = "";
    const notes: string[] = [];
    for (const { item: v, source, provider } of rows) {
      const m = v.day.slice(0, 7),
        amount = units(v.amount);
      if (cadence(v.kind)) {
        for (const day of dates(v, now)) {
          changes.push({ day, provider, amount: v.amount, ref: v.ref });
          add("forecast", amount);
          add("forward:" + day.slice(0, 7), amount);
          if (day.startsWith(next)) add("next", amount);
        }
        if (v.day <= now && (!v.end || v.end >= now))
          add("annual", amount * BigInt(12 / cadence(v.kind)));
        continue;
      }
      if (v.day > now) continue;
      if (v.kind === "Payment" || v.kind === "Refund") {
        const cash = v.kind === "Refund" ? -amount : amount;
        add("cash", cash);
        add(source === "Provider" ? "verified" : "attested", cash);
        add("cash:" + m, cash);
        add("Cash · " + provider, cash);
        timeline.add(m);
        if (!first || first > v.day) first = v.day;
        if (v.kind === "Payment" && last <= v.day) {
          last = v.day;
          lastAmount = v.amount;
        }
      }
      if (v.kind === "Outstanding") add("open", amount);
      if (v.kind === "Budget" && m === mm) add("budget", amount);
      if (v.kind === "Incurred") {
        add("charges", amount);
        add("inc:" + m, amount);
        timeline.add(m);
        for (const [dimension, key] of Object.entries({
          Provider: provider,
          Category: sector(provider),
          Service: v.service,
          Region: v.region,
          Project: v.project,
          Resource: v.resource,
          Account: v.account,
          SKU: v.sku,
        })) {
          if (key) add(dimension + " · " + key, amount);
        }
      }
    }
    changes.sort((a, b) => a.day.localeCompare(b.day));
    let running: bigint | undefined;
    const history = [...timeline].sort().map((m) => {
      if (sums.has("cash:" + m)) running = (running ?? 0n) + sums.get("cash:" + m)!;
      return {
        month: m,
        cash: fmt("cash:" + m),
        incurred: fmt("inc:" + m),
        cumulative: running === undefined ? "Unavailable" : decimal(running),
      };
    });
    const upcoming = changes[0],
      annual = sums.get("annual");
    const incurred = sums.get("inc:" + mm),
      budget = sums.get("budget");
    const a = sums.get("cash:" + mm),
      b = sums.get("cash:" + prev);
    const delta = a != null && b != null ? a - b : null;
    const refs = (type: string) =>
      rows
        .filter((r) => r.item.kind === type && r.item.day.startsWith(mm))
        .slice(0, 3)
        .map((r) => r.provider + " " + r.item.ref)
        .join(", ");
    if (delta !== null && delta > 0n)
      notes.push(
        "Recorded net cash is up " +
          currency +
          " " +
          decimal(delta) +
          " versus " +
          prev +
          ". Partial months · medium confidence. Check payment timing and refunds. Evidence includes " +
          refs("Payment") +
          ".",
      );
    if (budget && incurred != null && incurred > budget)
      notes.push(
        "Incurred charges exceed the recorded monthly budget by " +
          currency +
          " " +
          decimal(incurred - budget) +
          ". High confidence for supplied records. Review service costs against " +
          refs("Budget") +
          ".",
      );
    if (upcoming)
      notes.push(
        "Review " +
          upcoming.provider +
          " " +
          upcoming.ref +
          " before " +
          upcoming.day +
          ". Expected " +
          currency +
          " " +
          upcoming.amount +
          " from the recorded schedule · medium confidence.",
      );
    const metrics: Record<string, string> = {
      "Recorded net cash": fmt("cash"),
      "Provider-confirmed net": fmt("verified"),
      "User-confirmed net": fmt("attested"),
      "Month net cash": fmt("cash:" + mm),
      "Month incurred": fmt("inc:" + mm),
      "Recorded incurred": fmt("charges"),
      "Last payment": last ? lastAmount + " · " + last : "Unavailable",
      "Next expected": upcoming ? upcoming.amount + " · " + upcoming.day : "Unavailable",
      Outstanding: fmt("open"),
      "Monthly equivalent": annual === undefined ? "Unavailable" : decimal((annual + 6n) / 12n),
      "Annual run rate": fmt("annual"),
      "Next month fixed": fmt("next"),
      "12-month fixed forecast": fmt("forecast"),
      "Cash change vs prior month": delta === null ? "Unavailable" : decimal(delta),
      "Budget used":
        budget && incurred != null ? String((incurred * 100n) / budget) + "%" : "Unavailable",
      "Potential savings": "Unavailable",
      "Verified savings": "Unavailable",
    };
    return {
      currency,
      first,
      metrics,
      history,
      changes,
      notes,
      dimensions: [...sums]
        .filter(([k]) => k.includes(" · "))
        .map(([k, v]) => [k, decimal(v)] as const),
    };
  });
}
export function escapeHtml(v: string) {
  return v
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
export const sections = [
  "Overview",
  "Evidence",
  "Cost allocation",
  "Forecast",
  "Insights",
] as const;
export function report(name: string, rows: Row[], selected: string[], now = today()) {
  const line = (values: string[]) => "<p>" + values.map(escapeHtml).join(" · ") + "</p>";
  let body =
    "<h1>" +
    escapeHtml(name) +
    "</h1>" +
    line([
      "MatrixKeep financial passport",
      now,
      "Partial history. User confirmations and forecasts are not verified payments.",
    ]);
  for (const g of summarise(rows, now)) {
    body += "<h2>" + escapeHtml(g.currency) + "</h2>";
    if (selected.includes("Overview"))
      body +=
        line(["Cash history from", g.first || "Unavailable"]) +
        Object.entries(g.metrics)
          .filter(
            ([k]) => !["Next expected", "12-month fixed forecast", "Next month fixed"].includes(k),
          )
          .map(line)
          .join("");
    if (selected.includes("Cost allocation"))
      body += g.dimensions.map((v) => line([...v])).join("");
    if (selected.includes("Evidence"))
      body += rows
        .filter((r) => r.item.currency === g.currency)
        .map((r) => line([r.source, ...Object.values(r.item)]))
        .join("");
    if (selected.includes("Forecast"))
      body +=
        line(["Fixed cadence only", g.metrics["12-month fixed forecast"]!]) +
        g.changes.map((v) => line(Object.values(v))).join("");
    if (selected.includes("Insights")) body += g.notes.map((n) => line([n])).join("");
  }
  return (
    '<!doctype html><html><head><meta charset="utf-8"><title>Financial passport</title></head><body style="font:15px system-ui;color:#152346;margin:5%;overflow-wrap:anywhere">' +
    body +
    "</body></html>"
  );
}
