import { useState, type ComponentProps } from "react";
import { useLocation } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Search,
  ChevronRight,
  Plus,
  Download,
  Share2,
  Sparkles,
  Wallet,
  Receipt,
  CalendarDays,
  ChartColumn,
} from "lucide-react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  CartesianGrid,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ViewToggle, useViewMode } from "./ViewToggle";
import { useStore } from "./store";
import { useFeature, Locked } from "./Feature";
import { Editor, Review, usePassports, LegacyPassport } from "./Spend";
import { exportPassport, type Format } from "./passport-report";
import { book, billState, postEntry, spendReport } from "@/lib/finops-book.functions";
import { finance, changeFinance } from "@/lib/finops.functions";
import {
  sections,
  parseFile,
  summarise,
  units,
  decimal,
  today,
  operation,
  type Row,
} from "@/lib/finops";
import {
  date,
  cash,
  metric,
  primary,
  project,
  within,
  period,
  type Card,
} from "@/lib/finops-views";
import { labels, keys } from "@/lib/spend";
type Section = "subscriptions" | "bills" | "apps";
type Book = Awaited<ReturnType<typeof book>>;
type Data = ReturnType<typeof project>;
type Pair = [string, string];
const paths = {
  subscriptions: "/app/subscriptions",
  bills: "/app/bills",
  apps: "/app/spend-insights",
};
const titles = {
  subscriptions: "Subscriptions",
  bills: "Bills & recurring payments",
  apps: "Spend insights",
};
const url = (k: Section, c: Card) =>
  paths[k] + (k === "subscriptions" ? "/" : "#passport=") + encodeURIComponent(c.id);
const panel = "min-w-0 rounded-3xl border bg-card p-5 shadow-soft";
const field = "min-w-0 rounded-full border bg-background px-4 py-2 text-sm";
const hero = "space-y-4 rounded-[2rem] bg-midnight-glow p-6 text-midnight-foreground sm:p-8";
const row = "flex flex-wrap items-center gap-2";
const heading = "font-display text-2xl";
const pill =
  "inline-flex rounded-full bg-primary/10 px-3 py-1 text-xs font-medium capitalize text-primary";
function useScope() {
  const { current } = useStore();
  return { w: current.id, owner: current.ownerId };
}
function Logo({ c, b }: { c: Card; b: Book }) {
  const local =
    c.supplier.toLowerCase() === "microsoft 365"
      ? "microsoft"
      : ["aws", "aws-sigv4"].includes(c.logo || "")
        ? "aws"
        : ["google-cloud-storage", "mk-google-cloud-billing"].includes(c.logo || "")
          ? "google"
          : ["azure-blob-storage", "mk-azure-billing"].includes(c.logo || "")
            ? "microsoft"
            : undefined;
  const src = local
    ? "/images/providers/" + local + ".svg"
    : b.brands.find((x) => x.key === c.logo)?.logo_path;
  const [error, set] = useState(false);
  return (
    <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border bg-white p-2 text-lg font-semibold text-primary">
      {(c.logo || src) && !error ? (
        <img
          alt=""
          className="size-full object-contain"
          onError={() => set(true)}
          src={
            src?.startsWith("/images/providers/")
              ? src
              : "/images/providers/catalogue/" + encodeURIComponent(c.logo || "") + ".svg"
          }
        />
      ) : (
        c.supplier.slice(0, 1).toUpperCase()
      )}
    </span>
  );
}
function Facts({ values }: { values: Pair[] }) {
  return (
    <dl className="mt-4 grid gap-x-6 sm:grid-cols-2">
      {values.map(([k, v]) => (
        <div key={k} className="border-t py-3">
          <dt className="text-xs text-muted-foreground">{k}</dt>
          <dd className="mt-1 break-words text-sm font-medium">{v || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
function KPIs({ values }: { values: Pair[] }) {
  return (
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-3">
      {values.map(([k, v], i) => {
        const Icon = [Wallet, Receipt, CalendarDays, CalendarDays, ChartColumn, Sparkles][i % 6]!;
        return (
          <div key={k} className={panel + " !p-4"}>
            <dt className="flex items-center gap-2 text-sm text-muted-foreground">
              <Icon aria-hidden className="size-4 shrink-0 text-primary" />
              {k}
            </dt>
            <dd className="mt-2 break-words font-display text-lg tabular-nums sm:text-2xl">{v}</dd>
          </div>
        );
      })}
    </dl>
  );
}
const colors = ["#5264c8", "#30a697", "#a078d3", "#e69743", "#449add"];
function Charts({ records, apps = [] }: { records: Row[]; apps?: Card[] }) {
  const [range, set] = useState(6),
    [basis, mode] = useState("Periods");
  return (
    <section className="min-w-0 space-y-4">
      <div className={row}>
        <h2 className={heading + " mr-auto"}>Monthly expenditure</h2>
        <select
          className={field}
          aria-label="Chart history"
          value={range}
          onChange={(e) => set(Number(e.target.value))}
        >
          {[3, 6, 12, 0].map((n) => (
            <option key={n} value={n}>
              {n ? n + " months" : "Available history"}
            </option>
          ))}
        </select>
        <select className={field} aria-label="Measure" onChange={(e) => mode(e.target.value)}>
          <option>Periods</option>
          <option>Cumulative cash</option>
        </select>
      </div>
      {!records.length && <p>No dated financial evidence yet.</p>}
      {summarise(records).map((g) => {
        const future = new Map<string, bigint>();
        for (const t of g.changes) {
          const d = t.day.slice(0, 7);
          future.set(d, (future.get(d) ?? 0n) + units(t.amount));
        }
        const points = [...new Set([...g.history.map((x) => x.month), ...future.keys()])]
          .sort()
          .filter((m) => !range || (m >= period(1 - range) && m <= period(range)))
          .map((m) => {
            const h = g.history.find((x) => x.month === m),
              n = (s?: string) => (s && s !== "Unavailable" ? Number(s) : undefined);
            return {
              month: m,
              Paid: n(h?.cash),
              Incurred: n(h?.incurred),
              Cumulative: n(h?.cumulative),
              Forecast: future.has(m) ? Number(decimal(future.get(m)!)) : undefined,
            };
          });
        const dimensions =
          summarise(
            records.filter((r) => !range || r.item.day.slice(0, 7) >= period(1 - range)),
          ).find((x) => x.currency === g.currency)?.dimensions ?? [];
        const visible = new Set(records);
        const costs = new Map<string, bigint>();
        for (const app of apps)
          for (const r of app.rows) {
            const v = r.item;
            if (
              !visible.has(r) ||
              v.currency !== g.currency ||
              v.day > today() ||
              (range && v.day.slice(0, 7) < period(1 - range)) ||
              !["Payment", "Refund"].includes(v.kind)
            )
              continue;
            costs.set(
              app.category,
              (costs.get(app.category) ?? 0n) + units(v.amount) * (v.kind === "Refund" ? -1n : 1n),
            );
          }
        for (const [key, value] of costs)
          dimensions.push(["Paid category · " + key, decimal(value)]);
        return (
          <div key={g.currency} className="space-y-4">
            <div className={panel}>
              <p className="mb-4 text-sm text-muted-foreground">
                {g.currency} · Net cash and consumption are separate. Forecast assumes unchanged
                fixed terms.
              </p>
              {points.length ? (
                <ResponsiveContainer
                  className="[contain:layout_paint]"
                  minWidth={0}
                  width="100%"
                  height={260}
                >
                  <BarChart data={points}>
                    <CartesianGrid vertical={false} strokeDasharray="3 5" />
                    <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                    <YAxis width={48} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Legend />
                    {(basis === "Periods" ? ["Paid", "Incurred", "Forecast"] : ["Cumulative"]).map(
                      (k, i) => (
                        <Bar
                          isAnimationActive={false}
                          key={k}
                          dataKey={k}
                          fill={[colors[0], colors[4], colors[1]][i]}
                          radius={[5, 5, 0, 0]}
                          maxBarSize={36}
                        />
                      ),
                    )}
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <p>No charges or forecasts in this period.</p>
              )}
              {g.variable && (
                <p>
                  Variable estimate · {cash(g.variable.annual, g.currency)} annually.{" "}
                  {g.variable.basis}
                </p>
              )}
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              {[
                "Service",
                "Region",
                "Project",
                "Resource",
                "SKU",
                "Category",
                "Cash",
                "Paid category",
                "Provider",
              ].map((k) => {
                const items = dimensions
                  .filter(([n]) => n.startsWith(k + " · "))
                  .map(([n, a]) => ({ name: n.slice(k.length + 3), value: Number(a) }))
                  .sort((x, y) => y.value - x.value);
                if (
                  !items.length ||
                  (items.length === 1 && ["Cash", "Provider", "Category"].includes(k))
                )
                  return null;
                const top = items.slice(0, 8);
                return (
                  <div className={panel} key={k}>
                    <h3 className="font-display text-xl">
                      {k === "Paid category"
                        ? "Net cash by category"
                        : k === "Cash"
                          ? "Net cash by supplier"
                          : "Charges by " + k.toLowerCase()}
                      {items.length > 8 ? " · top 8" : ""}
                    </h3>
                    {["Service", "Paid category", "Category"].includes(k) &&
                      top.every((x) => x.value >= 0) && (
                        <ResponsiveContainer
                          className="[contain:layout_paint]"
                          minWidth={0}
                          width="100%"
                          height={175}
                        >
                          <PieChart>
                            <Pie
                              isAnimationActive={false}
                              data={top}
                              dataKey="value"
                              innerRadius={48}
                              outerRadius={77}
                            >
                              {top.map((v, i) => (
                                <Cell key={v.name} fill={colors[i % 5]} />
                              ))}
                            </Pie>
                            <Tooltip />
                          </PieChart>
                        </ResponsiveContainer>
                      )}
                    {top.map((v, i) => (
                      <div key={v.name} className="mt-4 text-sm">
                        <div className="flex justify-between gap-3">
                          <span className="truncate" title={v.name}>
                            {v.name}
                          </span>
                          {cash(String(v.value), g.currency)}
                        </div>
                        <div
                          className="mt-1 h-2 rounded-full"
                          style={{
                            background: colors[i % 5],
                            width:
                              (100 * Math.abs(v.value)) /
                                Math.max(...top.map((y) => Math.abs(y.value)), 0.000001) +
                              "%",
                          }}
                        />
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </section>
  );
}
function columns(c: Card, k: Section): Pair[] {
  const g = summarise(c.rows),
    m = (name: string) => metric(g, name),
    v = c.sub,
    i = c.entry?.item ?? c.invoice?.item;
  if (k === "subscriptions" && v)
    return [
      ["Recurring", cash(v.amount, v.currency)],
      ["Next renewal", date(c.due)],
      ["Recorded spend", m("Recorded net cash")],
      ["Billing cycle", v.frequency],
      ["Plan", v.plan],
      ["Category", c.category],
      ["Last payment", m("Last payment")],
    ];
  if (k === "bills")
    return [
      ["Amount", i ? cash(i.amount, i.currency) : v ? cash(v.amount, v.currency) : "—"],
      ["Due date", date(c.due)],
      ["Outstanding", m("Outstanding")],
      ["Paid", c.paid ? cash(c.paid, i!.currency) : m("Recorded net cash")],
      ["Reference", i?.ref ?? ""],
      ["Category", c.category],
    ];
  return [
    ["Recorded spend", m("Recorded net cash")],
    ["This month · paid", m("Month net cash")],
    ["12-month fixed forecast", m("12-month fixed forecast")],
    ["Next expected", m("Next expected")],
    ["Incurred this month", m("Month incurred")],
    ["Category", c.category],
    ["Coverage", coverage(c)],
    ["Last record", date(latest(c))],
  ];
}
const latest = (c: Card) =>
  c.rows
    .map((r) => r.posted)
    .sort()
    .at(-1);
const coverage = (c: Card) => [...new Set(c.rows.map((r) => r.source))].join(" · ") || "Terms only";
function Pages({ page, set, total }: { page: number; set: (n: number) => void; total: number }) {
  return (
    <div className={row + " justify-end"}>
      <span className="mr-auto text-sm">{total} results</span>
      {total > 12 && (
        <>
          <Button variant="outline" disabled={!page} onClick={() => set(page - 1)}>
            Previous
          </Button>
          {page + 1}
          <Button
            variant="outline"
            disabled={(page + 1) * 12 >= total}
            onClick={() => set(page + 1)}
          >
            Next
          </Button>
        </>
      )}
    </div>
  );
}
function Listing({ b, k, cards }: { b: Book; k: Section; cards: Card[] }) {
  const [view, setView] = useViewMode("spend-" + k),
    [search, query] = useState(""),
    [filter, set] = useState("All"),
    [sort, order] = useState("Name"),
    [page, paginate] = useState(0);
  const options =
    k === "subscriptions"
      ? ["Active", "Trial", "Renewing soon", "Cancelled", "Expired", "Manually tracked"]
      : k === "bills"
        ? [
            "Upcoming",
            "Overdue",
            "Paid",
            "Partially paid",
            "Recurring",
            "Disputed",
            "Cancelled",
            "Payment calendar",
          ]
        : ["Connected", "Evidence tracking"];
  const found = cards
    .filter(
      (c) =>
        [
          c.title,
          c.supplier,
          c.category,
          c.sub?.plan,
          c.status,
          c.entry?.item.ref,
          c.invoice?.item.ref,
          coverage(c),
        ]
          .join(" ")
          .toLowerCase()
          .includes(search.toLowerCase()) &&
        (filter === "All" ||
          filter.toLowerCase() === c.status.toLowerCase() ||
          (filter === "Renewing soon" && within(c.due, 30)) ||
          (filter === "Expired" && !!c.sub?.contractEnd && c.sub.contractEnd < today()) ||
          (filter === "Paid" && c.status === "Payment") ||
          (filter === "Manually tracked" && !c.connector) ||
          (filter === "Recurring" && !!(c.sub?.frequency || c.entry?.item.cycle)) ||
          (filter === "Payment calendar" && c.due)),
    )
    .sort((a, b) =>
      sort === "Due date" || filter === "Payment calendar"
        ? (a.due || "z").localeCompare(b.due || "z")
        : sort === "Latest record"
          ? (latest(b) || "").localeCompare(latest(a) || "")
          : a.title.localeCompare(b.title),
    );
  const visible = found.slice(page * 12, page * 12 + 12);
  return (
    <section className="space-y-4" id="records">
      <h2 className={heading}>
        {k === "apps"
          ? "Spend by application"
          : k === "bills"
            ? "Obligations & payments"
            : "Tracked subscriptions"}
      </h2>
      <div className={row} onChange={() => paginate(0)}>
        <label
          className={
            field +
            " flex flex-1 items-center gap-2 basis-56 focus-within:ring-2 focus-within:ring-primary"
          }
        >
          <Search className="size-4" />
          <input
            className="min-w-0 w-full bg-transparent focus:outline-none"
            placeholder={"Search " + (k === "apps" ? "applications" : k)}
            value={search}
            onChange={(e) => query(e.target.value)}
          />
        </label>
        <select aria-label="Filter records" className={field} onChange={(e) => set(e.target.value)}>
          {["All", ...options].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <select aria-label="Sort records" className={field} onChange={(e) => order(e.target.value)}>
          {["Name", "Due date", "Latest record"].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <ViewToggle mode={view} onChange={setView} />
      </div>
      {!visible.length ? (
        <p className={panel}>No matching {k === "apps" ? "tracked applications" : k}.</p>
      ) : view === "table" ? (
        <div className="overflow-x-auto rounded-2xl border bg-card">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="bg-muted/50">
              <tr>
                {[
                  "Provider",
                  "Record",
                  ...columns(visible[0]!, k).map((x) => x[0]),
                  "Status",
                  "Actions",
                ].map((h) => (
                  <th key={h} className="p-3 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((c) => (
                <tr
                  key={c.id}
                  className="cursor-pointer border-t hover:bg-muted/40"
                  onClick={() => location.assign(url(k, c))}
                >
                  {[c.supplier, c.title, ...columns(c, k).map((x) => x[1]), c.status].map(
                    (v, i) => (
                      <td className="p-3" key={i}>
                        {v || "—"}
                      </td>
                    ),
                  )}
                  <td className="p-3">
                    <a className="text-primary" href={url(k, c)}>
                      Open passport
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {visible.map((c) => (
            <a
              key={c.id}
              href={url(k, c)}
              className={
                panel + " flex flex-col gap-3 transition hover:border-primary/40 hover:shadow-md"
              }
            >
              <div className="flex items-center gap-3">
                <Logo c={c} b={b} />
                <div className="min-w-0 flex-1">
                  <h3 className="truncate font-semibold">{c.title}</h3>
                  <p className="truncate text-sm text-muted-foreground">
                    {[c.title !== c.supplier ? c.supplier : "", c.category, c.sub?.plan]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <ChevronRight className="size-4" />
              </div>
              <div>
                <span className={pill}>{c.status}</span>
              </div>
              <div className="mt-auto">
                <Facts values={columns(c, k).slice(0, k === "apps" ? 6 : 4)} />
              </div>
              <p className="text-xs text-muted-foreground">{coverage(c)}</p>
            </a>
          ))}
        </div>
      )}
      <Pages total={found.length} page={page} set={paginate} />
    </section>
  );
}
type Action =
  "Add bill" | "Add recurring payment" | "Record payment" | "Record refund" | "Set budget";
function EntryForm({
  action,
  c,
  p,
  close,
}: {
  action: Action;
  c?: Card | undefined;
  p: Data;
  close: () => void;
}) {
  const scope = useScope(),
    cache = useQueryClient(),
    budget = action === "Set budget",
    bill = c?.entry;
  const [busy, set] = useState(false);
  const input = (name: string, value = "", required = true, type = "text") => (
    <label className="grid gap-1 text-sm">
      {name}
      <input name={name} className={field} type={type} defaultValue={value} required={required} />
    </label>
  );
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="max-h-[88vh] overflow-auto">
        <DialogHeader>
          <DialogTitle>{action}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={async (e) => {
            e.preventDefault();
            set(true);
            const data = new FormData(e.currentTarget),
              get = (n: string) => String(data.get(n) ?? "");
            try {
              const linked = p.subscriptions.find((s) => s.id === get("Related"));
              const result = await postEntry({
                data: {
                  ...scope,
                  bill: bill?.id ?? null,
                  item: {
                    kind: budget
                      ? "Budget"
                      : bill
                        ? action === "Record refund"
                          ? "Refund"
                          : "Payment"
                        : "Outstanding",
                    supplier:
                      bill?.item.supplier ??
                      linked?.supplier ??
                      (budget ? "Workspace" : get("Supplier")),
                    title: bill?.item.title ?? (budget ? "Cash budget" : get("Bill title")),
                    subscription: get("Related"),
                    category: get("Category"),
                    cycle: get("Cycle") as "" | "monthly" | "yearly" | "variable" | "quarterly",
                    period: get("Billing period"),
                    amount: get("Amount"),
                    currency: bill?.item.currency ?? get("Currency").toUpperCase(),
                    ref: budget ? crypto.randomUUID() : get("Reference"),
                    day: get("Date"),
                    tax: get("Tax included"),
                    origin: get("Origin") as
                      "Manual confirmation" | "Statement reviewed" | "Receipt reviewed",
                  },
                },
              });
              toast.success(result);
              await cache.invalidateQueries({ queryKey: ["spend"] });
              close();
            } catch (err) {
              toast.error(String(err));
            } finally {
              set(false);
            }
          }}
        >
          {!budget && (
            <details className="sm:col-span-2">
              <summary className="cursor-pointer text-sm text-primary">
                Import evidence · CSV or JSON
              </summary>
              <p className="text-xs">
                One record per file. Use these column headings exactly: Reference, Amount, Date
                (YYYY-MM-DD), Currency, Supplier, Bill title, Category, Billing period, Tax
                included. Check the values before confirming. The original file stays on this
                device.
              </p>
              <input
                aria-label="Import evidence"
                className="w-full"
                type="file"
                accept=".csv,.json"
                onChange={async (e) => {
                  const file = e.target.files?.[0],
                    form = e.target.form;
                  if (!file || !form) return;
                  try {
                    if (file.size > 50000) throw Error();
                    const values = parseFile(await file.text());
                    if (values.length !== 1 || !values[0] || typeof values[0] !== "object")
                      throw Error();
                    const item = values[0] as Record<string, unknown>;
                    if (
                      !item["Reference"] ||
                      !item["Amount"] ||
                      !item["Date"] ||
                      (bill && item["Currency"] !== bill.item.currency)
                    )
                      throw Error();
                    for (const name of [
                      "Reference",
                      "Amount",
                      "Date",
                      "Currency",
                      "Supplier",
                      "Bill title",
                      "Category",
                      "Billing period",
                      "Tax included",
                    ]) {
                      const el = form.elements.namedItem(name);
                      if (el instanceof HTMLInputElement && item[name] != null)
                        el.value = String(item[name]);
                    }
                    toast.success("Review imported values before confirming.");
                  } catch {
                    toast.error("Check column names, currency and file size (50 KB).");
                  }
                }}
              />
            </details>
          )}
          {!bill && !budget && (
            <>
              {input("Supplier", c?.supplier)}
              {input("Bill title", c?.title)}
              {input("Category", c?.category)}
              {input("Billing period", "", false)}
              {input("Tax included", "", false)}
              <label>
                Repeat
                <select
                  name="Cycle"
                  className={field + " w-full"}
                  defaultValue={action === "Add recurring payment" ? "monthly" : ""}
                >
                  {["", "monthly", "quarterly", "yearly", "variable"].map((x) => (
                    <option key={x} value={x}>
                      {x || "Once"}
                    </option>
                  ))}
                </select>
              </label>
              <label className="sm:col-span-2">
                Related subscription · uses its supplier and forecast
                <select
                  className={field + " w-full"}
                  name="Related"
                  defaultValue={c?.sub ? c.id : ""}
                >
                  <option value="">None</option>
                  {p.subscriptions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.supplier} · {s.title}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {!budget && input("Reference")}
          {input("Amount", bill ? undefined : c?.sub?.amount)}
          {!bill && input("Currency", c?.sub?.currency || "GBP")}
          {input("Date", today(), true, "date")}
          <label>
            Source
            <select className={field + " w-full"} name="Origin">
              {["Manual confirmation", "Receipt reviewed", "Statement reviewed"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <p className="text-sm text-muted-foreground sm:col-span-2">
            {budget
              ? "Replaces the monthly cash target for this currency and selected month."
              : bill
                ? "Use the actual transaction date and a consistent transaction reference. Refunds reduce spend without reopening the invoice."
                : "Date is the invoice due date. Repeats forecast fixed terms only. Add later invoices as one-off bills."}{" "}
            Private to you.
          </p>
          <Button disabled={busy}>Confirm record</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
function Export({
  k,
  c,
  b,
  share,
  close,
}: {
  k: Section;
  c?: Card | undefined;
  b: Book;
  share: boolean;
  close: () => void;
}) {
  const scope = useScope(),
    [token, set] = useState(""),
    [busy, pending] = useState(false);
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{share ? "Secure share" : "Export report"}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            pending(true);
            try {
              const res = await spendReport({
                data: {
                  ...scope,
                  section: k,
                  id: c?.id ?? "",
                  anchor: share ? String(data.get("anchor")) : null,
                  selected: data.getAll("section") as Array<
                    (typeof sections)[number] | "Account" | "History chart" | "Related"
                  >,
                },
              });
              if (share) set(res.token);
              else
                exportPassport(
                  String(data.get("format")) as Format,
                  res.html,
                  "Financial passport",
                );
            } catch (err) {
              toast.error(String(err));
            } finally {
              pending(false);
            }
          }}
        >
          {[...sections, "Account", "History chart", "Related"]
            .filter((v) => v !== "Insights" || b.insights)
            .map((v) => (
              <label key={v}>
                <input
                  type="checkbox"
                  name="section"
                  value={v}
                  defaultChecked={v === "Overview" || v === "Forecast"}
                />{" "}
                {v}
              </label>
            ))}
          {share ? (
            <label>
              Link expires in 24 hours. Select an owned subscription for share permissions.
              <select
                required
                name="anchor"
                defaultValue={c?.sub ? c.id : c?.entry?.item.subscription || ""}
                className={field + " w-full"}
              >
                <option value="">Choose subscription</option>
                {b.subs.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.value.product}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <select aria-label="Format" name="format" className={field}>
              <option value="html">HTML</option>
              <option value="word">Word</option>
              <option value="pdf">Print / PDF</option>
            </select>
          )}
          <Button disabled={busy || !!token}>{share ? "Create link" : "Generate report"}</Button>
          {token && (
            <input
              aria-label="Share link"
              readOnly
              onFocus={(e) => e.target.select()}
              className={field}
              value={location.origin + "/p/" + encodeURIComponent(token) + "?k=evidence"}
            />
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
function Evidence({ c }: { c: Card }) {
  const [q, set] = useState(""),
    [from, f] = useState(""),
    [to, t] = useState(""),
    [kind, filter] = useState(""),
    [page, paginate] = useState(0),
    [asc, sort] = useState(false);
  const records = c.rows
    .filter(
      ({ item: v, source }) =>
        JSON.stringify([v, source]).toLowerCase().includes(q.toLowerCase()) &&
        (!from || v.day >= from) &&
        (!to || v.day <= to) &&
        (!kind || kind === v.kind),
    )
    .sort((a, b) => (asc ? 1 : -1) * a.item.day.localeCompare(b.item.day));
  return (
    <section className={panel + " space-y-4"}>
      <div className={row} onChange={() => paginate(0)}>
        <input
          className={field}
          placeholder="Search evidence"
          onChange={(e) => set(e.target.value)}
        />
        <input
          className={field}
          aria-label="From"
          type="date"
          onChange={(e) => f(e.target.value)}
        />
        <input className={field} aria-label="To" type="date" onChange={(e) => t(e.target.value)} />
        <select className={field} aria-label="Type" onChange={(e) => filter(e.target.value)}>
          <option value="">All types</option>
          {[...new Set(c.rows.map((r) => r.item.kind))].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <Button variant="outline" onClick={() => sort(!asc)}>
          {asc ? "Oldest first" : "Newest first"}
        </Button>
      </div>
      {records.slice(page * 12, page * 12 + 12).map(({ id, item: v, source }) => (
        <div key={id + v.kind} className="flex flex-wrap justify-between gap-2 border-t pt-3">
          <div className="min-w-0 break-words">
            <strong>
              {v.kind} · {date(v.day)}
            </strong>
            <p>{source === "Commitment" ? c.title : v.ref}</p>
            <small>
              {source} {v.tax && " · Tax " + cash(v.tax, v.currency)}
            </small>
          </div>
          <b>{cash(v.amount, v.currency)}</b>
        </div>
      ))}
      <Pages total={records.length} page={page} set={paginate} />
    </section>
  );
}
function Sera({
  records,
  allowed,
  review,
}: {
  records: Row[];
  allowed: boolean;
  review: () => void;
}) {
  const notes = summarise(records).flatMap((g) =>
    g.notes.map(
      (x) =>
        g.currency +
        " · " +
        x.replace(/[a-f0-9]{8}-[a-f0-9-]{27}/gi, "record").replace(/\d{4}-\d\d-\d\d/g, date),
    ),
  );
  return (
    <section className={panel}>
      <h2 className={heading + " flex items-center gap-2"}>
        <Sparkles className="size-5 text-primary" />
        Sera financial intelligence
      </h2>
      <div className="my-3 text-sm">
        {!allowed
          ? "Insights unavailable on this plan."
          : notes.length
            ? notes.map((n) => <p key={n}>{n}</p>)
            : "Insufficient evidence for a savings estimate. Check missing payments and renewal terms."}
      </div>
      <Button variant="outline" onClick={review}>
        Review records
      </Button>
    </section>
  );
}
function Detail({
  b,
  p,
  c,
  k,
  add,
  edit,
  output,
}: {
  b: Book;
  p: Data;
  c: Card;
  k: Section;
  add: (a: Action) => void;
  edit: () => void;
  output: (share: boolean) => void;
}) {
  const [tab, set] = useState("Overview"),
    scope = useScope(),
    cache = useQueryClient(),
    v = c.sub,
    i = c.entry?.item;
  const linked = c.connector && b.connections.find((x) => x.provider === c.connector);
  const q = useQuery({
    queryKey: ["spend", "job", scope, c.connector],
    queryFn: () => finance({ data: { provider: c.connector!, workspaceId: scope.w } }),
    enabled: !!linked,
  });
  const job = q.data?.job,
    g = summarise(c.rows);
  const facts: Pair[] = [
    ["Supplier", c.supplier],
    ["Status", c.status],
    ["Evidence", coverage(c)],
    [
      "Recorded cash from",
      date(
        g
          .map((x) => x.first)
          .filter(Boolean)
          .sort()[0],
      ),
    ],
    ["Last record", date(latest(c))],
    ["Outstanding", metric(g, "Outstanding")],
  ];
  if (i)
    facts.push(
      ["Invoice reference", i.ref],
      ["Billing period", i.period],
      ["Tax included", cash(i.tax ?? "", i.currency)],
      ["Recurrence", i.cycle || "Once"],
    );
  if (v)
    for (const key of keys)
      if (v[key] && key !== "status")
        facts.push([labels[key], /^\d{4}-\d\d-\d\d$/.test(v[key]) ? date(v[key]) : v[key]]);
  if (linked)
    facts.push(
      ["MatrixKeep connection", date(linked.created_at)],
      ...Object.entries(job?.stats ?? {}),
    );
  const insight = (
    <>
      {c.saving && <p className={panel}>{c.saving.reason}</p>}
      <Sera records={c.rows} allowed={b.insights} review={() => set("Evidence")} />
    </>
  );
  return (
    <>
      <nav className="text-sm">
        <a className="text-primary" href={paths[k]}>
          {titles[k]}
        </a>{" "}
        / {c.title}
      </nav>
      <header className={hero}>
        <p className="text-sm opacity-80">
          {k === "apps" ? "Provider" : k === "bills" ? "Bill & payment" : "Subscription"} financial
          passport · {c.category}
        </p>
        <div className="flex items-center gap-4">
          <Logo b={b} c={c} />
          <h1 className="min-w-0 break-words font-display text-3xl sm:text-4xl">{c.title}</h1>
        </div>
        <div className={row}>
          {[c.status, coverage(c), "Partial history"].map((x) => (
            <span key={x} className="rounded-full bg-white/10 px-3 py-1 text-sm capitalize">
              {x}
            </span>
          ))}
        </div>
        <p className="text-sm">
          {i
            ? "Due " + date(c.due) + " · Outstanding " + cash(c.open!, i.currency)
            : linked
              ? "Financial sync · " +
                date(job?.success) +
                " · " +
                (job?.error
                  ? "Needs attention"
                  : job?.recurring
                    ? "Next " + date(job.due)
                    : "Monitoring off")
              : "Last evidence · " + date(latest(c))}
        </p>
        <div className={row}>
          {b.exportable && (
            <>
              <Button variant="secondary" onClick={() => output(false)}>
                <Download />
                Download passport
              </Button>
              <Button variant="secondary" onClick={() => output(true)}>
                <Share2 />
                Share passport
              </Button>
            </>
          )}
          {v && <Button onClick={edit}>Edit</Button>}
          {v && b.privateAccess && <Button onClick={() => add("Add bill")}>Add bill</Button>}
          {i && (
            <>
              {c.status !== "Cancelled" && (
                <Button onClick={() => add("Record payment")}>Record payment</Button>
              )}
              <select
                className="rounded-full bg-card px-3 py-2 text-sm text-foreground"
                aria-label="Change bill status"
                value=""
                onChange={async (e) => {
                  const state = e.target.value as "Disputed" | "Cancelled" | "Confirmed";
                  if (
                    !window.confirm(
                      "Mark this obligation " + state + "? No external action will be taken.",
                    )
                  )
                    return;
                  try {
                    await billState({ data: { ...scope, id: c.id, state } });
                    await cache.invalidateQueries({ queryKey: ["spend"] });
                  } catch (err) {
                    toast.error(String(err));
                  }
                }}
              >
                <option value="">Change status</option>
                <option>Confirmed</option>
                <option>Disputed</option>
                <option>Cancelled</option>
              </select>
              <Button onClick={() => add("Record refund")}>Record refund</Button>
            </>
          )}
          {job?.success && linked && operation(linked.provider) && (
            <Button
              onClick={async () => {
                try {
                  await changeFinance({
                    data: {
                      provider: linked.provider,
                      workspaceId: scope.w,
                      action: "once",
                      locator: job.locator,
                    },
                  });
                  await cache.invalidateQueries({ queryKey: ["spend"] });
                } catch (e) {
                  toast.error(String(e));
                }
              }}
            >
              Sync now
            </Button>
          )}
        </div>
      </header>
      <nav className="grid grid-cols-5 rounded-full border bg-card p-1">
        {["Overview", "Evidence", "Related", "Activity", "AI insight"].map((x) => (
          <button
            key={x}
            aria-pressed={x === tab}
            className={
              "rounded-full py-2.5 text-xs sm:text-sm " +
              (x === tab ? "bg-primary text-primary-foreground" : "text-muted-foreground")
            }
            onClick={() => set(x)}
          >
            {x}
          </button>
        ))}
      </nav>
      {tab === "Overview" && (
        <>
          <KPIs values={primary(c, g)} />
          <Charts records={c.rows} />
          <div className={panel}>
            <h2 className={heading}>
              {k === "bills" ? "Payment intelligence" : "Account intelligence"}
            </h2>
            <Facts values={facts} />
          </div>
          {insight}
        </>
      )}
      {tab === "Evidence" && <Evidence c={c} />}
      {tab === "Activity" && (
        <div className={panel}>
          {c.rows
            .filter((r) => r.posted)
            .sort((a, b) => b.posted.localeCompare(a.posted))
            .map((r) => (
              <p className="border-b py-3" key={r.id + r.item.kind}>
                {date(r.posted)} · {r.item.kind} · {r.source}
              </p>
            ))}
          {b.entries
            .filter((e) => e.bill === c.id && e.item.state)
            .reverse()
            .map((e) => (
              <p key={e.id}>
                {date(e.posted)} · Marked {e.item.state}
              </p>
            ))}
          {!latest(c) && "No financial events recorded."}
        </div>
      )}
      {tab === "Related" && (
        <div className={panel}>
          {(["subscriptions", "bills", "apps"] as const).flatMap((s) =>
            p[s]
              .filter((x) => x !== c && x.group === c.group)
              .map((x) => (
                <a className="block border-b py-3 text-primary" key={s + x.id} href={url(s, x)}>
                  {titles[s]} · {x.title}
                </a>
              )),
          )}
          {c.connector && (
            <a className="text-primary" href={"/app/integrations/app-" + c.connector}>
              Manage connection
            </a>
          )}
        </div>
      )}
      {tab === "AI insight" && insight}
      {v && (
        <details className={panel}>
          <summary className="cursor-pointer">
            Subscription tools, linked records and original history
          </summary>
          <LegacyPassport id={c.id} />
        </details>
      )}
    </>
  );
}
function Analytics({ p, b }: { p: Data; b: Book }) {
  const [currency, set] = useState(""),
    [provider, select] = useState(""),
    [category, choose] = useState("");
  const records = p.apps
    .filter((c) => (!provider || provider === c.id) && (!category || category === c.category))
    .flatMap((x) => x.rows)
    .filter((r) => !currency || currency === r.item.currency);
  const g = summarise(records),
    m = (k: string) => metric(g, k);
  const opportunities = p.apps.filter(
    (c) =>
      c.saving &&
      (!currency || currency === c.saving.currency) &&
      (!category || category === c.category) &&
      (!provider || provider === c.id),
  );
  const sums = new Map<string, bigint>();
  for (const c of opportunities) {
    const v = c.saving!;
    sums.set(v.currency, (sums.get(v.currency) ?? 0n) + units(v.amount));
  }
  const budgets = new Map(
    b.entries
      .filter(
        (e) =>
          e.item.kind === "Budget" &&
          e.item.day.startsWith(period(0)) &&
          (!currency || currency === e.item.currency),
      )
      .map((e) => [e.item.currency, e.item.amount]),
  );
  return (
    <>
      <div className={row}>
        <select className={field} aria-label="Currency" onChange={(e) => set(e.target.value)}>
          <option value="">All currencies</option>
          {summarise(p.all).map((x) => (
            <option key={x.currency}>{x.currency}</option>
          ))}
        </select>
        <select
          className={field + " max-w-full"}
          aria-label="Provider"
          onChange={(e) => select(e.target.value)}
        >
          <option value="">All applications</option>
          {p.apps.map((x) => (
            <option key={x.id} value={x.id}>
              {x.title}
            </option>
          ))}
        </select>
        <select className={field} aria-label="Category" onChange={(e) => choose(e.target.value)}>
          <option value="">All categories</option>
          {[...new Set(p.apps.map((x) => x.category))].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </div>
      <KPIs
        values={[
          ["Recorded net cash", m("Recorded net cash")],
          ["Paid this month · net", m("Month net cash")],
          ["Incurred this month", m("Month incurred")],
          ["Next month · fixed", m("Next month fixed")],
          ["12-month fixed forecast", m("12-month fixed forecast")],
          ["Outstanding", m("Outstanding")],
        ]}
      />
      <details className={panel}>
        <summary className="cursor-pointer">Prior period, commitments and savings</summary>
        <Facts
          values={[
            [
              "Previous month · cash",
              metric(
                summarise(records.filter((r) => r.item.day.startsWith(period(-1)))),
                "Recorded net cash",
              ),
            ],
            ["Cash change", m("Cash change vs prior month")],
            ["Next commitment", m("Next expected")],
            [
              "Potential annual savings",
              [...sums].map(([k, n]) => cash(decimal(n), k)).join(" / ") || "—",
            ],
            ["Verified savings", m("Verified savings")],
          ]}
        />
      </details>
      {!provider &&
        !category &&
        [...budgets].map(([code, target]) => {
          const used = g.find((x) => x.currency === code)?.metrics["Month net cash"];
          const percent =
            used && used !== "Unavailable"
              ? Number((units(used) * 1000n) / units(target)) / 10
              : null;
          return (
            <div className={panel} key={code}>
              Monthly cash budget · {cash(target, code)} ·{" "}
              {percent === null ? "No recorded payments" : percent + "% used"}
              {percent !== null && (
                <progress
                  className="mt-3 w-full accent-primary"
                  max={100}
                  value={Math.max(0, percent)}
                />
              )}
            </div>
          );
        })}
      <Charts records={records} apps={p.apps} />
      {opportunities.map((x) => (
        <a key={x.id} href={url("apps", x)} className={panel + " block text-primary"}>
          {x.saving!.reason}
        </a>
      ))}
      <Sera
        allowed
        records={records}
        review={() => document.getElementById("records")?.scrollIntoView()}
      />
    </>
  );
}
function billsKPIs(p: Data): Pair[] {
  const due = (test: (c: Card) => boolean, total = false) => {
    const sum = new Map<string, bigint>();
    for (const c of p.bills.filter(test)) {
      const v = c.entry?.item;
      if (v && c.status !== "Cancelled")
        sum.set(v.currency, (sum.get(v.currency) ?? 0n) + units(total ? v.amount : c.open!));
    }
    return [...sum].map(([k, n]) => cash(decimal(n), k)).join(" / ") || "—";
  };
  return [
    ["Due this month", due((c) => c.due.startsWith(period(0)), true)],
    [
      "Paid this month",
      metric(summarise(p.all.filter((r) => r.item.kind === "Payment")), "Month net cash"),
    ],
    ["Outstanding", metric(summarise(p.all), "Outstanding")],
    ["Overdue", due((c) => c.status === "Overdue")],
    ["Due within seven days", due((c) => within(c.due, 7))],
    ["Invoiced next month", due((c) => c.due.startsWith(period(1)))],
  ];
}
function subKPIs(p: Data): Pair[] {
  const active = p.subscriptions.filter(
    (x) => x.status === "active" && (!x.sub?.contractEnd || x.sub.contractEnd >= today()),
  );
  const sums = new Map<string, bigint>();
  for (const c of active) {
    const v = c.sub!;
    if (v.amount && v.currency && v.frequency)
      sums.set(
        v.currency,
        (sums.get(v.currency) ?? 0n) +
          units(v.amount) * { monthly: 12n, weekly: 52n, quarterly: 4n, yearly: 1n }[v.frequency],
      );
  }
  const rate = (n: bigint) =>
    [...sums].map(([k, v]) => cash(decimal((v + n / 2n) / n), k)).join(" / ") || "—";
  return [
    ["Active subscriptions", String(active.length)],
    ["Monthly equivalent", rate(12n)],
    ["Annualised commitments", rate(1n)],
    [
      "Recorded spend",
      metric(summarise(p.subscriptions.flatMap((c) => c.rows)), "Recorded net cash"),
    ],
    ["Renewing in 30 days", String(active.filter((c) => within(c.due, 30)).length)],
    [
      "Trials / incomplete terms",
      p.subscriptions.filter((c) => c.status === "trial").length +
        " / " +
        active.filter((c) => !c.sub?.amount || !c.sub.currency || !c.sub.frequency || !c.due)
          .length,
    ],
  ];
}
export function SpendViews({ section, direct }: { section: string; direct?: string }) {
  const scope = useScope(),
    { email } = useStore(),
    hash = useLocation().hash;
  const id = direct || new URLSearchParams(hash.replace(/^#/, "")).get("passport") || "";
  const on = useFeature("subscription_intelligence"),
    q = useQuery({
      queryKey: ["spend", "book", scope, email],
      enabled: on,
      queryFn: () => book({ data: scope }),
    });
  const permissions = usePassports();
  const [draft, edit] = useState<ComponentProps<typeof Editor>["draft"]>(),
    [review, toggle] = useState(false),
    [action, add] = useState<Action>(),
    [share, output] = useState<boolean>();
  if (!on) return <Locked name="Spend & commitments" />;
  const b = q.data;
  if (!b || q.isError)
    return <p className="p-8">{q.error?.message || "Loading financial records…"}</p>;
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
  const k: Section =
    section === "subscriptions" && !(direct && p.bills.some((x) => x.id === direct))
      ? "subscriptions"
      : section === "spend-insights"
        ? "apps"
        : "bills";
  if (k === "apps" && !b.insights) return <Locked name="Spend insights" />;
  const c = p[k].find((x) => x.id === id);
  if (id && !c)
    return (
      <p className={panel}>
        Passport unavailable in this workspace. <a href={paths[k]}>Return to {titles[k]}</a>
      </p>
    );
  return (
    <main className="mx-auto min-w-0 w-full max-w-6xl break-words [contain:inline-size] space-y-5 px-4 py-8 md:px-6">
      {c ? (
        <Detail
          key={id}
          b={b}
          p={p}
          c={c}
          k={k}
          add={add}
          output={output}
          edit={() => edit({ id, value: c.sub! })}
        />
      ) : (
        <>
          <header className={k === "apps" ? hero : "space-y-2"}>
            <h1 className="font-display text-3xl sm:text-4xl">{titles[k]}</h1>
            <p className="opacity-80">
              {
                {
                  apps: "Compare recorded payments, consumption and future commitments.",
                  bills: "Track invoices, payment dates and unpaid balances.",
                  subscriptions: "Manage service plans, licences and renewals.",
                }[k]
              }
            </p>
          </header>
          {k !== "apps" && <KPIs values={k === "bills" ? billsKPIs(p) : subKPIs(p)} />}
          <div className={row}>
            {k === "subscriptions" && (
              <>
                <Button onClick={() => edit({ value: {} })}>
                  <Plus />
                  Add subscription
                </Button>
                {permissions.data?.canDiscover && (
                  <Button variant="outline" onClick={() => toggle(!review)}>
                    Find subscriptions
                  </Button>
                )}
                <Button variant="outline" asChild>
                  <a href="/app/integrations">Connect an app</a>
                </Button>
              </>
            )}
            {k === "bills" && b.privateAccess && (
              <>
                <Button onClick={() => add("Add bill")}>
                  <Plus />
                  Add bill
                </Button>
                <Button variant="outline" onClick={() => add("Add recurring payment")}>
                  Add recurring payment
                </Button>
              </>
            )}
            {k === "apps" && (
              <>
                {b.privateAccess && <Button onClick={() => add("Set budget")}>Set budget</Button>}
                {b.exportable && (
                  <Button variant="outline" onClick={() => output(false)}>
                    Export full spend report
                  </Button>
                )}
                <Button
                  variant="outline"
                  onClick={() => document.getElementById("records")?.scrollIntoView()}
                >
                  View applications
                </Button>
              </>
            )}
          </div>
          {review && <Review edit={edit} />}
          {k === "apps" && <Analytics p={p} b={b} />}
          <p className="text-xs text-muted-foreground">
            Partial coverage · — means unavailable. Totals use recorded evidence and known terms
            only. Private records are visible only to their owner.
          </p>
          <Listing b={b} k={k} cards={p[k]} />
        </>
      )}
      {draft && <Editor draft={draft} close={() => edit(undefined)} />}
      {action && <EntryForm action={action} p={p} c={c} close={() => add(undefined)} />}
      {share !== undefined && (
        <Export k={k} c={c} b={b} share={share} close={() => output(undefined)} />
      )}
    </main>
  );
}
