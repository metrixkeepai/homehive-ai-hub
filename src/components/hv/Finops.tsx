import { useState, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useFeature } from "./Feature";
import { useStore } from "./store";
import { exportPassport, type Format } from "./passport-report";
import {
  anchors,
  finance,
  recordFinance,
  changeFinance,
  financialReport,
} from "@/lib/finops.functions";
import {
  stores,
  parseFile,
  sections,
  kinds,
  cloud,
  sector,
  operation,
  summarise,
  month,
  today,
  type Row,
} from "@/lib/finops";
const panel = "rounded-2xl border bg-card p-4 sm:p-6 space-y-4 min-w-0 overflow-hidden";
const field = "block w-full min-w-0 rounded-xl border bg-background p-2 text-foreground";
const mute = "text-sm text-muted-foreground";
type Scope = { workspaceId: string | null; provider: string };
function useLedger(provider: string | null, enabled = true) {
  const { current, email } = useStore();
  const ledger = useFeature("finops_ledger"),
    cloudOn = useFeature("finops_cloud"),
    aiOn = useFeature("finops_ai");
  const on =
    !current.ownerId &&
    ledger &&
    (sector(provider ?? "") === "cloud" ? cloudOn : sector(provider ?? "") === "ai" ? aiOn : true);
  const q = useQuery({
    queryKey: ["finops", email, current.id, provider, cloudOn, aiOn],
    queryFn: () => finance({ data: { provider, workspaceId: current.id } }),
    enabled: enabled && on,
    staleTime: 30000,
    refetchInterval: enabled && on ? 180000 : false,
  });
  return { on, q };
}
export function CardSummary({ provider, connected }: { provider: string; connected: boolean }) {
  const { on, q } = useLedger(provider, connected);
  if (!on) return null;
  return (
    <div className={mute}>
      <p>
        {operation(provider)
          ? "Financial read requires consent · scope dependent"
          : cloud.includes(provider)
            ? "Cloud export or manual evidence"
            : "Track with manual evidence"}
      </p>
      {connected &&
        q.data &&
        summarise(q.data.rows).map((g) => (
          <p key={g.currency}>
            {g.currency} · month paid {g.metrics["Month net cash"]} · next{" "}
            {g.metrics["Next expected"]}
          </p>
        ))}
      {connected && q.data?.job?.success && (
        <p>Financial update · {q.data.job.success.slice(0, 10)}</p>
      )}
    </div>
  );
}
function Summary({ rows }: { rows: Row[] }) {
  const [range, setRange] = useState(12);
  const data = useMemo(() => summarise(rows), [rows]);
  if (!data.length)
    return (
      <p className={mute}>
        No financial records yet. Confirm evidence or authorise a supported read in the connector
        passport.
      </p>
    );
  return (
    <div className="space-y-6">
      {data.map((g) => {
        const h = g.history.filter(
          (x) => !range || x.month >= month(today(), 1 - range).slice(0, 7),
        );
        const max = Math.max(
          0.01,
          ...h.flatMap((m) => [Math.abs(Number(m.cash)) || 0, Math.abs(Number(m.incurred)) || 0]),
        );
        return (
          <section key={g.currency} className="space-y-4">
            <h3 className="font-display text-xl">{g.currency} · Partial coverage</h3>
            <p className={mute}>
              Cash history from {g.first || "an unknown date"}. Recorded net cash includes user
              confirmations. Charges, invoices and credits stay separate. No currency conversion.
            </p>
            <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
              {Object.entries(g.metrics).map(([k, v], i) => (
                <div
                  key={k}
                  className={
                    "min-w-0 rounded-2xl border p-3 " +
                    (!i ? "bg-midnight-glow text-midnight-foreground" : "bg-muted/25")
                  }
                >
                  <dt className="text-xs opacity-80">{k}</dt>
                  <dd
                    className={
                      "mt-1 break-words tabular-nums " +
                      (v === "Unavailable" ? "text-sm opacity-70" : "text-lg font-semibold")
                    }
                  >
                    {v}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4>Historical cash and charges</h4>
              <select
                className="rounded-xl border bg-background p-2"
                aria-label="History range"
                value={range}
                onChange={(e) => setRange(Number(e.target.value))}
              >
                {[3, 6, 12, 0].map((n) => (
                  <option key={n} value={n}>
                    {n ? n + " months" : "All available"}
                  </option>
                ))}
              </select>
            </div>
            {h.map((m) => (
              <div key={m.month} className="border-t pt-2 text-sm">
                <b>{m.month}</b> · cumulative net {m.cumulative}
                {(
                  [
                    ["Cash", m.cash],
                    ["Charges", m.incurred],
                  ] as const
                ).map(([label, value]) =>
                  value === "Unavailable" ? null : (
                    <div key={label}>
                      {label} {value}
                      <div
                        className={
                          "h-2 rounded-full " +
                          (value.startsWith("-")
                            ? "bg-amber-600"
                            : label === "Cash"
                              ? "bg-primary"
                              : "bg-teal-600")
                        }
                        style={{ width: (100 * Math.abs(Number(value))) / max + "%" }}
                      />
                    </div>
                  ),
                )}
              </div>
            ))}
            {g.variable && (
              <div className="rounded-xl border border-dashed p-4">
                <b>
                  Incurred cost estimate · next month {g.variable.monthly} · 12 months{" "}
                  {g.variable.annual}
                </b>
                <p className={mute}>{g.variable.basis}</p>
              </div>
            )}
            {!!g.usage.length && (
              <details>
                <summary>Usage by service and unit</summary>
                <div className="max-h-80 overflow-auto">
                  {g.usage.map((v) => (
                    <p key={v.name} className="break-words">
                      {v.name} · {v.quantity} · {v.cost} total · {v.perUnit} per unit
                    </p>
                  ))}
                </div>
              </details>
            )}
            <details>
              <summary>Cost allocation · available history</summary>
              <div className="max-h-80 overflow-auto">
                {g.dimensions.map(([label, v]) => (
                  <p className="break-words text-sm" key={label}>
                    {label} · {v}
                  </p>
                ))}
              </div>
            </details>
            <details className="rounded-xl border border-dashed p-3">
              <summary>Expected payment calendar</summary>
              <p className={mute}>
                Fixed schedules from {today()} at their recorded cadence through any end date.
                Variable usage excluded. Future amounts are estimates.
              </p>
              <div className="max-h-80 overflow-auto">
                {g.changes.slice(0, 500).map((v, i) => (
                  <p key={i} className="break-words">
                    {v.day} · {v.provider} · {v.ref} · {v.amount}
                  </p>
                ))}
              </div>
              {g.changes.length > 500 && <p>First 500 dates shown.</p>}
            </details>
          </section>
        );
      })}
    </div>
  );
}
export function Dashboard() {
  const { q, on } = useLedger(null);
  if (!on) return null;
  return (
    <section className={panel}>
      <h2 className="font-display text-2xl">Connector ledger</h2>
      <p className={mute}>
        Owner-private evidence. Subscription passport projections above are separate and are never
        added to connector totals.
      </p>
      {q.data ? <Summary rows={q.data.rows} /> : <p>{q.error?.message || "Loading evidence…"}</p>}
    </section>
  );
}
function Passport({ scope, insights }: { scope: Scope; insights: boolean }) {
  const [selected, setSelected] = useState<Array<(typeof sections)[number]>>(["Overview"]),
    [anchor, setAnchor] = useState(""),
    [token, setToken] = useState(""),
    [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false);
  const { email } = useStore();
  const items = useQuery({
    queryKey: ["finops-anchors", email, scope],
    queryFn: () => anchors({ data: scope }),
    enabled: open,
  });
  async function generate(format: Format | "link") {
    setBusy(true);
    try {
      const res = await financialReport({
        data: { ...scope, selected, anchor: format === "link" ? anchor : null },
      });
      if (format === "link") setToken(res.token);
      else exportPassport(format, res.html, scope.provider);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export unavailable");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {["Download passport", "Share passport"].map((v, i) => (
          <Button
            key={v}
            variant="secondary"
            onClick={() => {
              const d = document.querySelector<HTMLDetailsElement>("#finance-report");
              if (d) {
                d.open = true;
                d.querySelector<HTMLElement>(i ? "select" : "input")?.focus();
              }
            }}
          >
            {v}
          </Button>
        ))}
      </div>
      <details
        id="finance-report"
        onToggle={(e) => setOpen(e.currentTarget.open)}
        className="mt-2 rounded-xl bg-card p-3"
      >
        <summary>Download or share financial passport</summary>
        <div className="my-3 flex flex-wrap gap-3">
          {sections
            .filter((k) => k !== "Insights" || insights)
            .map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={selected.includes(k)}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked ? [...selected, k] : selected.filter((v) => v !== k),
                    )
                  }
                />{" "}
                {k}
              </label>
            ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {(["html", "pdf", "word"] as const).map((k) => (
            <Button
              variant="outline"
              key={k}
              disabled={!selected.length || busy}
              onClick={() => generate(k)}
            >
              {k === "pdf" ? "Print / PDF" : k === "word" ? "Word" : "HTML"}
            </Button>
          ))}
        </div>
        <p className={"my-3 " + mute}>
          Anyone with the link can read the selected snapshot for 24 hours. Associate it with your
          subscription passport to manage or revoke it there. Evidence can contain billing
          identifiers.
        </p>
        <select
          className={field}
          aria-label="Share under subscription"
          value={anchor}
          onChange={(e) => setAnchor(e.target.value)}
        >
          <option value="">Select an owned subscription</option>
          {items.data?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.title}
            </option>
          ))}
        </select>
        <Button
          className="mt-2"
          disabled={!anchor || !selected.length || busy}
          onClick={() => generate("link")}
        >
          Create 24-hour link
        </Button>
        {token && (
          <input
            readOnly
            aria-label="Snapshot link"
            onFocus={(e) => e.target.select()}
            className={field}
            value={window.location.origin + "/p/" + encodeURIComponent(token) + "?k=evidence"}
          />
        )}
      </details>
    </>
  );
}
function Evidence({ scope, rows, refresh }: { scope: Scope; rows: Row[]; refresh: () => void }) {
  const [busy, setBusy] = useState(false),
    [search, setSearch] = useState(""),
    [kind, setKind] = useState(""),
    [asc, setAsc] = useState(false),
    [page, setPage] = useState(0),
    [from, setFrom] = useState(""),
    [to, setTo] = useState("");
  const [batch, setBatch] = useState<unknown[]>([]);
  const filtered = rows.filter(
    (r) =>
      (!kind || r.item.kind === kind) &&
      (!from || r.item.day >= from) &&
      (!to || r.item.day <= to) &&
      JSON.stringify(r.item).toLowerCase().includes(search.toLowerCase()),
  );
  if (asc) filtered.reverse();
  async function submit(items: unknown[], source: "Manual" | "FOCUS") {
    setBusy(true);
    try {
      const n = await recordFinance({ data: { ...scope, source, json: JSON.stringify(items) } });
      toast.success(n + " new records");
      setBatch([]);
      refresh();
    } catch {
      toast.error("Batch rejected. Check dates, amounts, stable references and currency.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <details className="rounded-xl border p-3">
        <summary>Confirm manual evidence</summary>
        <p className={mute}>
          Use the original transaction reference. Check for duplicates before confirming. Retire a
          settled balance separately. Payment and Refund mean cash actually moved.
        </p>
        <form
          className="mt-3 grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            const data = Object.fromEntries(
              [...new FormData(e.currentTarget)].filter(([, v]) => v !== ""),
            );
            void submit([data], "Manual");
          }}
        >
          <label>
            Record type
            <select name="kind" className={field}>
              {kinds.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          {(
            [
              ["ref", "Reference"],
              ["day", "Transaction or first due date"],
              ["amount", "Gross amount"],
              ["currency", "Currency"],
              ["end", "Final scheduled date"],
              ["tax", "Tax included"],
              ["service", "Service or model"],
              ["account", "Billing account"],
              ["project", "Project"],
              ["region", "Region"],
              ["quantity", "Quantity"],
              ["unit", "Unit"],
            ] as const
          ).map(([k, l], i) => (
            <label className="min-w-0 text-sm" key={k}>
              {l}
              <input
                className={field}
                type={k === "day" || k === "end" ? "date" : "text"}
                name={k}
                maxLength={300}
                defaultValue={k === "day" ? today() : k === "currency" ? "GBP" : ""}
                required={i < 4}
              />
            </label>
          ))}
          <Button type="submit" disabled={busy}>
            Confirm evidence
          </Button>
        </form>
      </details>
      {
        <details className="rounded-xl border p-3">
          <summary>
            {cloud.slice(0, 3).includes(scope.provider)
              ? "Import cloud billing export"
              : "Import financial records"}
          </summary>
          {cloud.slice(0, 3).includes(scope.provider) ? (
            <p className={mute}>
              FOCUS CSV or JSON array of string values, up to 500 rows and 750 KB. Include
              ProviderName, BillingAccountId, ServiceName, ChargePeriodStart, BillingCurrency and
              BilledCost. Provide x_LineItemId for otherwise identical lines. Confirm only one
              export per cost basis.
            </p>
          ) : (
            <p className={mute}>
              CSV or JSON · up to 500 rows and 750 KB. Required columns are ref, kind, day
              (YYYY-MM-DD), amount and currency. Optional columns include service, project, quantity
              and unit. Use Incurred for metered costs. Review private identifiers and duplicates
              before confirming. Imports are user-confirmed.
            </p>
          )}
          <input
            className={field}
            type="file"
            accept=".json,.csv"
            onChange={async (e) => {
              setBatch([]);
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                if (file.size > 750000) throw Error();
                const a = parseFile(await file.text());
                if (!Array.isArray(a) || a.length > 500) throw Error();
                setBatch(a);
              } catch {
                toast.error("Invalid export");
              }
            }}
          />
          {!!batch.length && (
            <>
              <pre className="max-h-52 overflow-auto text-xs">{JSON.stringify(batch, null, 2)}</pre>
              <Button
                disabled={busy}
                onClick={() =>
                  submit(batch, cloud.slice(0, 3).includes(scope.provider) ? "FOCUS" : "Manual")
                }
              >
                Confirm {batch.length} cost lines
              </Button>
            </>
          )}
        </details>
      }
      <div className="grid gap-2 sm:grid-cols-2" onChange={() => setPage(0)}>
        <input
          className={field}
          aria-label="Search records"
          placeholder="Search records"
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className={field}
          aria-label="Filter type"
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="">All record types</option>
          {kinds.map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <label className="min-w-0">
          From
          <input className={field} type="date" onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="min-w-0">
          To
          <input className={field} type="date" onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      <button
        onClick={() => {
          setAsc(!asc);
          setPage(0);
        }}
      >
        {asc ? "Oldest" : "Newest"} first ↕ · {filtered.length} records
      </button>
      {filtered.slice(page * 20, page * 20 + 20).map((r) => (
        <details key={r.id} className="border-t pt-3 break-words">
          <summary>
            {r.item.day} · {r.item.kind} ·{" "}
            <b>
              {r.item.currency} {r.item.amount}
            </b>{" "}
            · {r.item.ref}
          </summary>
          <p>
            {r.source} ·{" "}
            {r.source === "Provider"
              ? "Provider reported"
              : r.source === "FOCUS"
                ? "Customer export"
                : "User confirmed"}{" "}
            · {new Date(r.posted).toLocaleString()}
          </p>
          {Object.entries(r.item)
            .filter(([k]) => !["kind", "day", "ref", "currency", "amount"].includes(k))
            .map(([k, v]) => (
              <p key={k}>
                {k} · {v}
              </p>
            ))}
          {r.source !== "Provider" && (
            <Button
              variant="outline"
              onClick={async () => {
                if (
                  window.confirm("Exclude this evidence from totals and retain its audit record?")
                ) {
                  try {
                    await changeFinance({ data: { ...scope, action: "retire", id: r.id } });
                    refresh();
                  } catch {
                    toast.error("Unable to retire");
                  }
                }
              }}
            >
              Retire record
            </Button>
          )}
        </details>
      ))}
      <div className="flex gap-2">
        <Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>
          Previous
        </Button>
        <Button
          variant="outline"
          disabled={filtered.length <= (page + 1) * 20}
          onClick={() => setPage(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
export function FinancialPanel({
  provider,
  connected,
  tab,
}: {
  provider: string;
  connected: boolean;
  tab: string;
}) {
  const { q, on } = useLedger(provider),
    { current } = useStore(),
    cache = useQueryClient(),
    [busy, setBusy] = useState(false);
  const scope = { provider, workspaceId: current.id };
  const [locator, setLocator] = useState("");
  const refresh = () => {
    void cache.invalidateQueries({ queryKey: ["finops"] });
    void cache.invalidateQueries({ queryKey: ["spend-provider"] });
  };
  async function read(action: "once" | "monitor" | "stop") {
    setBusy(true);
    try {
      await changeFinance({ data: { ...scope, action, locator: q.data?.job?.locator || locator } });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Read unavailable");
    } finally {
      refresh();
      setBusy(false);
    }
  }
  if (!on || !["Controls", "Overview", "Evidence", "AI insight"].includes(tab)) return null;
  if (!q.data)
    return <section className={panel}>{q.error?.message || "Loading financial records…"}</section>;
  const { rows, job, insights, exportable, monitor } = q.data,
    op = operation(provider);
  if (tab === "Controls")
    return (
      <div className="mt-4 space-y-3">
        {connected && (stores.includes(provider) || provider === "cloudflare") && (
          <label>
            Authorised scope
            <input
              className={field}
              disabled={!!job?.locator}
              value={job?.locator || locator}
              onChange={(e) => setLocator(e.target.value.trim())}
            />
          </label>
        )}
        {connected && op && !provider.endsWith("-admin") && (
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => read("once")}>
              {job?.success ? "Sync finances now" : "Enable financial access · once"}
            </Button>
            {(monitor || job?.recurring) && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => read(job?.recurring ? "stop" : "monitor")}
              >
                {job?.recurring ? "Pause monitoring" : "Authorise recurring reads"}
              </Button>
            )}
          </div>
        )}
        {job && (
          <div className="rounded-xl bg-muted/40 p-3 break-words text-sm">
            <p>
              Last success · {job.success ? new Date(job.success).toLocaleString() : "None"} ·{" "}
              {job.recurring && monitor
                ? "Due " + new Date(job.due).toLocaleString()
                : "Monitoring off"}
            </p>
            {(job.error || (job.success && Date.parse(job.due) < Date.now())) && (
              <p>Data may be stale. {job.error}</p>
            )}
            {Object.entries(job.stats).map(([k, v]) => (
              <p key={k}>
                {k} · {v}
              </p>
            ))}
          </div>
        )}

        {exportable && (
          <div className="text-foreground">
            <Passport scope={scope} insights={insights} />
          </div>
        )}
      </div>
    );
  const notes = insights && tab === "AI insight" ? summarise(rows).flatMap((s) => s.notes) : [];
  return (
    <section className={panel}>
      <h2 className="font-display text-2xl">
        {tab === "Overview"
          ? "Financial passport"
          : tab === "Evidence"
            ? "Financial evidence"
            : "Sera · Financial review"}
      </h2>
      {tab === "Overview" && (
        <>
          <p className={mute}>
            {op || "Manual evidence supported. Direct financial access is unverified."} Existing
            access is unaffected if you decline. Review permissions with the account administrator.
          </p>
          <Summary rows={rows} />
        </>
      )}
      {tab === "Evidence" && <Evidence scope={scope} rows={rows} refresh={refresh} />}
      {tab === "AI insight" &&
        (notes.length ? (
          notes.map((n) => (
            <p key={n} className="break-words">
              {n}
            </p>
          ))
        ) : (
          <p>
            {insights
              ? "Insufficient evidence for a financial recommendation."
              : "Spend insights are unavailable on this plan."}
          </p>
        ))}
    </section>
  );
}
