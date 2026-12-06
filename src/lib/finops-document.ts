import { type Card, primary, date, type project } from "./finops-views";
import { type Row, summarise, escapeHtml, today } from "./finops";
export const privacyOptions = [
  "Include billing account identifiers",
  "Include confidential project and resource names",
  "Include private invoice and payment references",
] as const;
const overview = "Financial overview",
  account = "Account intelligence",
  terms = "Subscription terms",
  cash = "Recorded expenditure",
  paid = "Payment history",
  open = "Outstanding obligations",
  audit = "Invoices and evidence",
  history = "Historical expenditure charts",
  forecast = "Financial forecasts",
  allocate = "Cost allocation",
  usage = "Usage information",
  seats = "Licence information",
  service = "Service breakdown",
  region = "Regional expenditure",
  related = "Related records",
  activity = "Activity summary",
  insights = "Sera financial insights";
export function choices(section: string, c: Card | undefined, rows: Row[], sera: boolean) {
  const kind =
    section === "subscriptions"
      ? "Subscription Passport"
      : section === "bills"
        ? "Bill & Payment Passport"
        : c
          ? "Provider Financial Passport"
          : "Financial Passport";
  const charges = rows.filter((r) => r.item.kind === "Incurred");
  const all = [
    overview,
    ...(c ? [account] : []),
    ...(c?.sub ? [terms] : []),
    cash,
    paid,
    open,
    audit,
    history,
    forecast,
    ...(charges.length ? [allocate] : []),
    ...(charges.some((r) => r.item.service) ? [service] : []),
    ...(charges.some((r) => r.item.region) ? [region] : []),
    ...(charges.some((r) => r.item.quantity && r.item.unit) ? [usage] : []),
    ...(c?.sub?.seats ? [seats] : []),
    related,
    activity,
    ...(sera ? [insights] : []),
  ];
  const pick = (...s: string[]) => all.filter((k) => s.includes(k));
  const presets: Record<string, string[]> = {
    "Full Financial Passport": all,
    "Financial Summary": pick(overview, account, terms, cash, open),
    "Payment & Evidence Report": pick(paid, open, audit),
    "Forecast & Spend Report": pick(cash, history, forecast, allocate, service, region),
    "Custom Report": [],
  };
  return { kind, all, presets, privacy: privacyOptions };
}
export function documentFor(
  section: string,
  c: Card | undefined,
  p: ReturnType<typeof project>,
  sera: boolean,
  selected: string[],
  privacy: string[],
) {
  const rows = c?.rows ?? p.all;
  const { kind, all } = choices(section, c, rows, sera);
  if (!selected.length || selected.some((x) => !all.includes(x)))
    throw Error("Unavailable section");
  const [ids, business, refs] = privacyOptions.map((k) => privacy.includes(k));
  const relatedCards = [...p.subscriptions, ...p.bills].filter(
    (v) => !c || (v.group === c.group && v.id !== c.id),
  );
  // Redact structured identifiers even when repeated in display titles and insights.
  const hidden = new Set<string>();
  for (const r of [...rows, ...relatedCards.flatMap((v) => v.rows)]) {
    for (const v of [
      !ids && r.item.account,
      !business && r.item.project,
      !business && r.item.resource,
      !refs && r.item.ref,
    ]) {
      if (v) hidden.add(v);
    }
  }
  const secrets = [...hidden].sort((a, b) => b.length - a.length);
  const safe = (s: string) => {
    let name = s.replace(
      /[^\s@]+@[^\s@]+|https?:\/\/\S+|(?:bearer|password|token|api[_ -]?key|secret)\s*[:= ]\s*\S+|(?:sk-|ghp_|github_pat_|AKIA|eyJ)[\w.\-]+/gi,
      "[private]",
    );
    for (const value of secrets)
      if (name.includes(value)) name = name.replaceAll(value, "[private]");
    return name;
  };
  const title = safe(c?.title ?? "Spend insights").slice(0, 250);
  let body = "";
  const groups = summarise(rows);
  for (const part of all.filter((x) => selected.includes(x))) {
    let lines = "";
    const line = (...fields: Array<string | undefined>) => {
      lines +=
        "<p>" +
        fields
          .filter(Boolean)
          .map((v) => escapeHtml(v!))
          .join(" · ") +
        "</p>";
    };
    if (part === overview && c)
      for (const [k, v] of primary(c, groups).filter(
        ([k]) => !k.includes("forecast") && !k.startsWith("Next") && !k.includes("savings"),
      ))
        line(k, v);
    if (part === account && c) {
      line(safe(c.supplier), safe(c.category), safe(c.status));
      if (c.entry) line("Due", date(c.due), safe(c.entry.item.cycle), safe(c.entry.item.period));
      if (ids)
        for (const key of new Set(rows.map((r) => r.item.account)))
          if (key) line("Billing account", safe(key));
    }
    if (part === terms && c?.sub) {
      const v = c.sub;
      line(
        safe(v.plan || "Plan unavailable"),
        v.currency,
        v.amount || "Price unavailable",
        v.frequency,
      );
      line("Renewal", date(v.due), "Contract end", date(v.contractEnd));
    }
    if (part === seats && c?.sub)
      line(
        "Purchased",
        String(c.sub.seats),
        "Active",
        String(c.sub.activeSeats || "Unavailable"),
        date(c.sub.usageDate),
      );
    if (part === related) for (const v of relatedCards) line(safe(v.title), safe(v.status));
    if (part === insights && c?.saving)
      line(safe(c.saving.reason), c.saving.currency, c.saving.amount);
    if (part === audit && c?.entry) {
      const v = c.entry.item;
      line("Invoice amount", v.currency, v.amount, "Due", date(v.day), refs ? safe(v.ref) : "");
    }
    for (const r of rows) {
      const v = r.item;
      if (part === activity && r.posted) line(date(r.posted.slice(0, 10)), v.kind, safe(r.source));
      if (
        (part === audit && ["Outstanding", "Invoice", "Incurred", "Credit"].includes(v.kind)) ||
        (part === paid && ["Payment", "Refund"].includes(v.kind))
      )
        line(
          date(v.day),
          safe(r.provider),
          v.kind,
          v.currency,
          v.amount,
          v.tax ? "Tax " + v.tax : "",
          safe(r.source),
          refs ? safe(v.ref) : "",
        );
    }
    for (const g of groups) {
      const metrics =
        part === cash
          ? [
              "Recorded net cash",
              "Provider-confirmed net",
              "User-confirmed net",
              "Recorded incurred",
            ]
          : part === overview && !c
            ? ["Recorded net cash", "Month net cash", "Month incurred"]
            : part === open
              ? ["Outstanding"]
              : part === forecast
                ? ["Next expected", "Next month fixed", "12-month fixed forecast"]
                : [];
      if (part === cash && g.first) line("Cash history from", date(g.first));
      for (const k of metrics) line(k, g.currency, g.metrics[k]);
      if (part === forecast && g.variable)
        line("Variable estimate", g.currency, g.variable.annual, g.variable.basis);
      if (part === insights) for (const note of g.notes) line(safe(note));
      if (part === usage)
        for (const u of g.usage) line(safe(u.name), u.quantity, g.currency, u.cost);
      const dims =
        part === service
          ? ["Service"]
          : part === region
            ? ["Region"]
            : part === allocate
              ? [
                  "Provider",
                  "Category",
                  "SKU",
                  ...(ids ? ["Account"] : []),
                  ...(business ? ["Project", "Resource"] : []),
                ]
              : [];
      for (const [key, n] of g.dimensions)
        if (dims.some((d) => key.startsWith(d + " · "))) line(safe(key), g.currency, n);
      if (part === history)
        for (const measure of ["cash", "incurred"] as const) {
          const bars = g.history.filter((h) => h[measure] !== "Unavailable");
          const peak = Math.max(...bars.map((h) => Math.abs(Number(h[measure]))), 0.000001);
          for (const h of bars) {
            line(h.month, measure, g.currency, h[measure]);
            lines +=
              '<div style="background:#5264c8;height:8px;width:' +
              (100 * Math.abs(Number(h[measure]))) / peak +
              '%"></div>';
          }
        }
    }
    body += "<h2>" + part + "</h2>" + (lines || "<p>No supporting records available.</p>");
  }
  return {
    title,
    html:
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>' +
      kind +
      "</title><style>body{font:15px system-ui;color:#152346;max-width:820px;margin:32px auto;padding:0 24px;overflow-wrap:anywhere}header{background:#191e47;color:white;padding:24px;border-radius:16px;print-color-adjust:exact}h1,h2{font-family:Georgia,serif}h2{border-bottom:2px solid #5264c8;break-after:avoid}div{print-color-adjust:exact}</style></head><body><header><p>MatrixKeep · " +
      kind +
      "</p><h1>" +
      escapeHtml(title) +
      "</h1></header><p>Prepared " +
      date(today()) +
      " · Partial history. Estimates and accrued costs are separate from cash payments.</p>" +
      body +
      "</body></html>",
  };
}
