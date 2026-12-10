import { CardSummary, FinancialPanel } from "./Finops";
import { operation } from "@/lib/finops";
import { DetailHero, DetailTabs } from "./IntegrationDetailShell";
import { useState, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { useStore } from "./store";
import { useFeature } from "./Feature";
import {
  hub,
  connectApp,
  manageApp,
  adminCatalogue,
  governApp,
  type Provider,
} from "@/lib/spend-integrations.functions";
import type { Item } from "./data";
const box = "rounded-2xl border bg-card p-4 shadow-soft";
const field = "rounded-xl border bg-background px-3 py-2 text-sm";
const tabs = ["Available", "Connected", "Recommended", "Evidence tracking"];
function Badge({ label }: { label: string }) {
  return (
    <span className="rounded-full bg-secondary text-secondary-foreground px-2 py-1 text-xs">
      {label}
    </span>
  );
}
const localMarks = new Set(
  "aws github notion stripe hubspot xero quickbooks gmail drive gcal google microsoft onedrive slack salesforce openai zoom dropbox jira linear shopify zendesk intercom".split(
    " ",
  ),
);
const aliases: Record<string, string> = {
  "google-workspace-admin": "google",
};
function ProviderLogo({ name, path }: { name: string; path?: string | null }) {
  const [failed, setFailed] = useState("");
  const key = aliases[name] ?? name;
  const src = path?.match(/^\/images\/providers\/[a-z0-9-]+\.svg$/)
    ? path
    : localMarks.has(key)
      ? "/images/providers/" + key + ".svg"
      : /^[a-z0-9][a-z0-9._-]*$/.test(name)
        ? "/images/providers/catalogue/" + name + ".svg"
        : "";
  return (
    <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-white p-2 ring-1 ring-black/5">
      {src && src !== failed ? (
        <img
          loading="lazy"
          decoding="async"
          src={src}
          alt=""
          onError={() => setFailed(src)}
          className="size-full object-contain"
        />
      ) : (
        <Plug aria-hidden="true" className="size-5 text-primary" />
      )}
    </span>
  );
}
function Logo({ p }: { p: Provider }) {
  return <ProviderLogo name={p.key} path={p.logo_path} />;
}
function display(p: Provider) {
  return p.key === "github" || p.key === "github-pat" ? "GitHub" : p.name;
}
function stamp(v: string | null | undefined) {
  return v
    ? new Date(v).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })
    : "No completed sync";
}
function categoryLabel(key: string) {
  if (key === "cloud") return "Cloud Infrastructure";
  const labels: Record<string, string> = {
    ai: "AI",
    crm: "CRM",
    erp: "ERP",
    hr: "HR",
    iam: "IAM",
    "dev-tools": "Developer tools",
  };
  return labels[key] ?? key.replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase());
}
const nativeCategory: Record<string, string> = {
  gmail: "communication",
  outlook: "communication",
  drive: "storage",
  onedrive: "storage",
  gcal: "productivity",
};
function connectionLabel(status: string | undefined) {
  return (
    (
      {
        connected: "Connected",
        pending: "Awaiting consent",
        attention: "Reconnect required",
        disconnecting: "Disconnecting",
      } as Record<string, string>
    )[status ?? ""] ?? "Not connected"
  );
}
export function SpendHub({
  native,
}: {
  native: (Item & {
    connectorInfo?: {
      connected: boolean;
      account: string | null;
      lastSync: string | null;
      records: number;
    };
  })[];
}) {
  const { current, email } = useStore(),
    [search, setSearch] = useState(""),
    [category, setCategory] = useState(""),
    [page, setPage] = useState(0),
    [tab, setTab] = useState("Available");
  const data = {
    workspaceId: current.id,
    ownerId: current.ownerId,
    search,
    category,
    page,
    featured: tab === "Recommended",
    evidenceOnly: tab === "Evidence tracking",
    connectedOnly: tab === "Connected",
  };
  const q = useQuery({ queryKey: ["spend-hub", email, data], queryFn: () => hub({ data }) });
  const connected = q.data?.connections ?? [];
  const actualNative = native.filter((n) => n.id in nativeCategory);
  const nativeConnected = (n: (typeof native)[number]) =>
    n.connectorInfo?.connected ?? ["Connected", "Reconnect needed"].includes(n.status?.[0] ?? "");
  const count =
    (q.data?.healthy ?? 0) + actualNative.filter((n) => n.status?.[0] === "Connected").length;
  const categories = [
    ...new Set([...Object.values(nativeCategory), ...(q.data?.categories ?? [])]),
  ].sort();
  return (
    <main className="mx-auto max-w-6xl space-y-5 px-4 py-8">
      <h1 className="font-display text-4xl">Integrations</h1>
      <p className="text-muted-foreground">
        {current.type === "business"
          ? "Connect MatrixKeep to the applications and services your business already uses."
          : "Connect MatrixKeep to the services you already use."}
      </p>
      <div className="grid grid-cols-2 gap-3">
        {[
          [
            "Available connectors",
            q.data
              ? String(
                  q.data.available +
                    actualNative.filter((n) =>
                      ["Open to connect", "Connected", "Reconnect needed"].includes(
                        n.status?.[0] ?? "",
                      ),
                    ).length,
                )
              : "—",
          ],
          ["Connected apps", q.data ? String(count) : "—"],
        ].map(([label, value]) => (
          <div className={box} key={label}>
            <p className="text-sm text-muted-foreground">{label}</p>
            <strong className="font-display text-2xl">{value}</strong>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <Button
            variant={t === tab ? "secondary" : "ghost"}
            onClick={() => {
              setTab(t);
              setPage(0);
            }}
            key={t}
          >
            {t}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <input
          className={field}
          aria-label="Search integrations"
          placeholder="Search integrations"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(0);
          }}
        />
      </div>
      <div
        aria-label="Integration categories"
        className="flex max-w-full gap-2 overflow-x-auto pb-2"
      >
        {["", ...categories].map((k) => (
          <Button
            key={k}
            size="sm"
            aria-pressed={category === k}
            variant={category === k ? "secondary" : "outline"}
            onClick={() => {
              setCategory(k);
              setPage(0);
            }}
          >
            {k ? categoryLabel(k) : "All categories"}
          </Button>
        ))}
      </div>
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {actualNative
          .filter(
            (n) =>
              tab !== "Evidence tracking" &&
              page === 0 &&
              (n.title + " " + nativeCategory[n.id]).toLowerCase().includes(search.toLowerCase()) &&
              (!category || nativeCategory[n.id] === category) &&
              (tab !== "Connected" || nativeConnected(n)) &&
              (tab !== "Recommended" || current.type !== "individual" || n.id !== "outlook"),
          )
          .map((n) => (
            <Link
              key={n.id}
              className={box}
              to="/app/$section/$id"
              params={{ section: "integrations", id: n.id }}
            >
              <ProviderLogo name={n.id} />
              <h2>{n.title}</h2>
              <p>{n.subtitle}</p>
              <Badge label={n.status?.[0] ?? "Manage"} />
              {tab === "Connected" && (
                <div className="mt-2 text-sm">
                  <p>{n.connectorInfo?.account}</p>
                  <p>Last sync · {stamp(n.connectorInfo?.lastSync)}</p>
                  <p>{n.connectorInfo?.records ?? 0} records found</p>
                  <strong>Manage</strong>
                </div>
              )}
            </Link>
          ))}
        {(q.data?.providers ?? []).map((p) => (
          <Link
            className={box + " flex min-h-44 flex-col gap-1"}
            key={p.key}
            to="/app/$section/$id"
            params={{ section: "integrations", id: "app-" + p.key }}
          >
            <Logo p={p} />
            <h2 className="font-semibold">{display(p)}</h2>
            <p className="text-sm text-muted-foreground">
              {p.categories.map(categoryLabel).join(" · ")}
            </p>
            <CardSummary
              provider={p.key}
              connected={connected.some((c) => c.provider === p.key && c.status === "connected")}
            />
            <div className="mt-auto pt-3">
              {connected.some((c) => c.provider === p.key) ? (
                connected
                  .filter((c) => c.provider === p.key)
                  .map((c) => (
                    <div key={c.id}>
                      <Badge label={connectionLabel(c.status)} />
                      <span className="ml-3 text-sm font-semibold text-primary">
                        {c.status === "attention" ? "Reconnect" : "Manage"}
                      </span>
                    </div>
                  ))
              ) : (
                <strong className="text-sm text-primary">
                  {tab === "Evidence tracking"
                    ? "Track evidence"
                    : !q.data?.canAdd
                      ? "Plan limit reached"
                      : p.auth_setup === "per_user"
                        ? "Connect with credentials"
                        : "Connect"}
                </strong>
              )}
            </div>
          </Link>
        ))}
      </section>
      {q.data && (
        <p className="text-sm text-muted-foreground">
          {q.data.total.toLocaleString("en-GB")} catalogue results
        </p>
      )}
      {q.isError && <p>{q.error.message}</p>}
      <div className="flex gap-2">
        {page > 0 && <Button onClick={() => setPage(page - 1)}>Previous</Button>}
        {(q.data?.total ?? 0) > (page + 1) * 24 && (
          <Button onClick={() => setPage(page + 1)}>Next</Button>
        )}
      </div>
    </main>
  );
}
export function ProviderDetail({ provider }: { provider: string }) {
  const { current, email } = useStore();
  const financial = useFeature("finops_ledger");
  const consentWindow = useRef<Window | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [tab, setTab] = useState("Overview");
  const q = useQuery({
    queryKey: ["spend-provider", email, current.ownerId, current.id, provider],
    queryFn: () =>
      getProvider({ data: { workspaceId: current.id, ownerId: current.ownerId, provider } }),
    refetchOnWindowFocus: true,
  });
  const cache = useQueryClient();
  const c = q.data?.connection,
    p = q.data?.provider;
  const act = useMutation({
    mutationFn: async (a: "connect" | "sync" | "disconnect" | "reconnect") => {
      if (a === "connect") {
        const url = await connectApp({
          data: { workspaceId: current.id, ownerId: current.ownerId, provider },
        });
        if (!consentWindow.current || consentWindow.current.closed)
          throw Error("Open the provider consent window again.");
        consentWindow.current.location.replace(url);
        return;
      }
      if (!c) throw Error("Connection unavailable.");
      const dest = await manageApp({
        data: { workspaceId: current.id, ownerId: current.ownerId, id: c.id, action: a },
      });
      if (a === "reconnect" && typeof dest === "string")
        consentWindow.current?.location.replace(dest);
    },
    onSuccess: () => {
      setConfirm(false);
      void q.refetch();
      void cache.invalidateQueries({ queryKey: ["spend-hub"] });
    },
    onError: (e) => {
      consentWindow.current?.close();
      consentWindow.current = null;
      toast.error(e.message);
    },
  });
  function consent(action: "connect" | "reconnect") {
    const win = window.open("about:blank", "_blank");
    if (!win) {
      toast.error("Allow a provider consent window to connect.");
      return;
    }
    win.opener = null;
    consentWindow.current = win;
    act.mutate(action);
  }
  if (!p) return <p className="p-8">{q.error?.message ?? "Loading provider…"}</p>;
  const evidence = q.data?.evidence ?? [],
    history = q.data?.history ?? [];
  const subscriptions = p.capabilities.includes("SUBSCRIPTIONS");
  const canConnect =
    p.visible && !!p.config_key && p.capabilities.includes("AUTH") && p.tier !== "Coming soon";
  const access = p.capabilities
    .filter((k) => k !== "AUTH")
    .map((k) => categoryLabel(k.toLowerCase()))
    .join(", ");
  const status = connectionLabel(c?.status);
  const details = [
    ["Provider", p.name],
    ["Category", p.categories.map(categoryLabel).join(" · ") || "Other"],
    [
      "Connection classification",
      p.tier === "MatrixKeep Certified" ? "Authentication tested" : p.tier,
    ],
    ["Connection status", status],
    [
      "Access",
      canConnect ? access || "Account authorisation only" : "No provider access configured",
    ],
    ["Data available for import", access || "No supported imports"],
    ["MatrixKeep account", email],
    ["Provider account", "Selected with the provider during consent"],
    [
      "Connected since",
      c && c.status !== "pending" ? stamp(c.created_at) : "No confirmed connection",
    ],
    ["Last sync", stamp(c?.synced_at)],
    ["Records found", String(c?.records_found ?? 0)],
    ["Subscription discovery", subscriptions ? "Supported" : "Unavailable"],
  ];
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-8 md:px-6">
      <DetailHero
        section="integrations"
        category="Integrations"
        title={display(p)}
        description={p.summary || p.categories.map(categoryLabel).join(" · ") + " integration"}
        logo={<Logo p={p} />}
      >
        <div className="mt-5 flex flex-wrap gap-2">
          <Badge label={c ? status : canConnect ? "Not connected" : "Evidence tracking"} />
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {!c && canConnect && !q.data?.canAdd && (
            <p>
              {q.data && q.data.appLimit !== null
                ? `Connected apps used: ${q.data.appUsage} of ${q.data.appLimit}. `
                : ""}
              {q.data?.appLimit === 0
                ? "Your plan does not include new connections. Check your workspace plan."
                : "Manage an existing connection to free a slot, or review your workspace plan."}
            </p>
          )}
          {!c && !canConnect && (
            <p>
              MatrixKeep has no approved connection for this service. You can record costs in
              Evidence.
            </p>
          )}
          {!c && canConnect && p.key === "openai-admin" && (
            <p>
              In OpenAI organisation settings, create a restricted Admin key. Set Usage API to Read
              and all other permissions to None. Enter the key in the secure connection form.
            </p>
          )}
          {!c && canConnect && q.data?.canAdd && (
            <Button disabled={act.isPending} onClick={() => consent("connect")}>
              {p.auth_setup === "per_user"
                ? "Connect with credentials"
                : p.tier === "Beta"
                  ? "Connect beta"
                  : "Connect"}
            </Button>
          )}
          {c?.status === "connected" &&
            (subscriptions || p.capabilities.includes("ACCOUNT")) &&
            canConnect && (
              <Button disabled={act.isPending} onClick={() => act.mutate("sync")}>
                Sync now
              </Button>
            )}
          {c && ["attention", "connected"].includes(c.status) && canConnect && (
            <Button disabled={act.isPending} onClick={() => consent("reconnect")}>
              Reconnect
            </Button>
          )}
          {c && c.status !== "pending" && (
            <Button
              variant="ghost"
              disabled={act.isPending}
              onClick={() => (confirm ? act.mutate("disconnect") : setConfirm(true))}
            >
              {confirm ? "Confirm disconnect" : "Disconnect"}
            </Button>
          )}
        </div>
        {financial && (
          <p className="mt-4 text-sm opacity-85">
            {operation(provider) ||
              "Track expenditure with evidence · provider billing access unverified"}
          </p>
        )}
        {canConnect && !c && p.auth_setup === "per_user" && (
          <p className="mt-3 text-sm">
            Enter a dedicated read-only credential in the secure Nango window. If your provider
            cannot restrict access, use Evidence instead.
          </p>
        )}
        {provider === "github" && (
          <Link
            className="block mt-3 underline"
            to="/app/$section/$id"
            params={{ section: "integrations", id: "app-github-pat" }}
          >
            Use GitHub Plan read token
          </Link>
        )}
        {c && <p className="mt-3 text-sm">Account sync · {stamp(c.synced_at)}</p>}
        <FinancialPanel
          key={email + current.id + provider}
          provider={provider}
          connected={c?.status === "connected"}
          tab="Controls"
        />
      </DetailHero>
      <DetailTabs
        selected={tab}
        onSelect={setTab}
        values={[
          "Overview",
          "Evidence",
          "Related",
          "Activity",
          "AI insight",
          ...(subscriptions && !financial ? ["Subscriptions"] : []),
        ]}
      />
      <FinancialPanel
        key={email + current.id + provider}
        provider={provider}
        connected={c?.status === "connected"}
        tab={tab}
      />
      <section className="rounded-3xl border bg-card p-6 shadow-soft">
        {tab === "Overview" && (
          <dl className="grid gap-4 sm:grid-cols-2">
            {details.map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs uppercase tracking-wider text-muted-foreground">{label}</dt>
                <dd className="mt-1 break-words">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {tab === "Evidence" &&
          (evidence.length ? (
            evidence.map((e) => (
              <p key={e.id}>
                {e.title} · {e.state} · {e.date.slice(0, 10)}
              </p>
            ))
          ) : (
            <>
              <h2>No subscription discoveries yet.</h2>
              <p className="text-sm text-muted-foreground">
                Evidence appears here after a supported import.
              </p>
            </>
          ))}
        {tab === "Activity" &&
          (history.length ? (
            history.map((e) => (
              <p key={e.id}>
                {categoryLabel(e.action)} · {new Date(e.created_at).toLocaleString()}
              </p>
            ))
          ) : (
            <p>No connector activity recorded yet.</p>
          ))}
        {(tab === "Related" || tab === "Subscriptions") && (
          <>
            {evidence.some((e) => e.passport) ? (
              evidence
                .filter((e) => e.passport)
                .map((e) => (
                  <Link
                    className="block text-primary"
                    key={e.id}
                    to="/app/$section/$id"
                    params={{ section: "subscriptions", id: e.passport! }}
                  >
                    {e.title}
                  </Link>
                ))
            ) : (
              <p>No linked subscription passports yet.</p>
            )}
            {tab === "Related" &&
              q.data?.related.map((r) => (
                <Link
                  key={r.id}
                  className="block rounded-xl border p-3"
                  to="/app/$section/$id"
                  params={{ section: r.section, id: r.id }}
                >
                  {r.title} · {categoryLabel(r.section)}
                </Link>
              ))}
            <p className="mt-3 text-sm text-muted-foreground">
              Review a discovery to link its passport to your records.
            </p>
            <Link className="text-primary" to="/app/$section" params={{ section: "subscriptions" }}>
              Review subscriptions
            </Link>
          </>
        )}
        {tab === "AI insight" && (
          <p>
            {evidence.length
              ? "Recent subscription evidence from " +
                p.name +
                " · " +
                evidence.length +
                " records. Review each discovery to confirm it."
              : "No subscription discoveries to review."}
          </p>
        )}
      </section>
    </main>
  );
}
type ProviderTier = "Beta" | "Available" | "MatrixKeep Certified" | "Coming soon";
import { getProvider } from "@/lib/spend-integrations.functions";
export function SpendAdmin() {
  const on = useFeature("subscription_intelligence");
  const [adminFilters, setAdminFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(0),
    [search, setSearch] = useState(""),
    [tab, setTab] = useState("Catalogue");
  const q = useQuery({
    queryKey: ["spend-admin", page, search, adminFilters],
    queryFn: () =>
      adminCatalogue({
        data: {
          page,
          search,
          category: adminFilters["category"] || "",
          featured: false,
          ...(adminFilters["tier"] ? { tier: adminFilters["tier"] as ProviderTier } : {}),
          ...Object.fromEntries(
            ["visibility", "configured", "featuredOnly", "managed"]
              .filter((k) => adminFilters[k])
              .map((k) => [k, adminFilters[k] === "Yes"]),
          ),
        },
      }),
    enabled: on,
  });
  const [change, setChange] = useState<
    "Enable" | "Mark Available" | "Mark Coming soon" | "Feature" | "Hide"
  >("Feature");
  const [checked, setChecked] = useState<string[]>([]);
  const selected = (q.data?.providers ?? [])
    .filter((p) => checked.includes(p.key))
    .map((p) => p.key);
  const bulk = useMutation({
    mutationFn: () => governApp({ data: { action: "bulk", keys: selected, change } }),
    onSuccess: () => {
      setChecked([]);
      void q.refetch();
    },
    onError: (e) => toast.error(e.message),
  });
  const ingest = useMutation({
    mutationFn: () => governApp({ data: { action: "ingest" } }),
    onSuccess: () => q.refetch(),
    onError: (e) => toast.error(e.message),
  });
  if (!on) return null;
  return (
    <section className={box}>
      <h2 className="font-display text-2xl">Application integrations</h2>
      {q.data && (
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {q.data.finance.map(([label, count]) => (
            <div className={box} key={label}>
              <span className="text-xs">{label}</span>
              <p>{count}</p>
            </div>
          ))}
        </div>
      )}
      <div className="my-3 flex flex-wrap gap-2">
        {["Catalogue", "Connected", "Health", "Usage"].map((t) => (
          <Button variant={t === tab ? "secondary" : "ghost"} key={t} onClick={() => setTab(t)}>
            {t}
          </Button>
        ))}
      </div>
      {q.isError && <p>{q.error.message}</p>}
      {tab === "Catalogue" ? (
        <>
          <input
            aria-label="Search provider catalogue"
            placeholder="Search providers"
            className={field}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
          />{" "}
          <div className="flex flex-wrap gap-2">
            <input
              aria-label="Filter catalogue category"
              placeholder="Category key"
              className={field}
              value={adminFilters["category"] ?? ""}
              onChange={(e) => {
                setAdminFilters({ ...adminFilters, category: e.target.value });
                setPage(0);
              }}
            />
            {Object.entries({
              tier: ["Available", "Beta", "Coming soon", "MatrixKeep Certified"],
              visibility: ["Yes", "No"],
              featuredOnly: ["Yes", "No"],
              configured: ["Yes", "No"],
              managed: ["Yes", "No"],
            }).map(([key, options]) => (
              <label key={key}>
                {
                  {
                    tier: "Tier",
                    visibility: "Visible",
                    featuredOnly: "Featured",
                    configured: "Configured",
                    managed: "Managed auth",
                  }[key as "tier"]
                }{" "}
                <select
                  className={field}
                  value={adminFilters[key] ?? ""}
                  onChange={(e) => {
                    setAdminFilters({ ...adminFilters, [key]: e.target.value });
                    setPage(0);
                  }}
                >
                  <option value="">All</option>
                  {options.map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <Button disabled={ingest.isPending} onClick={() => ingest.mutate()}>
            Refresh catalogue
          </Button>
          <div className="flex flex-wrap gap-2 items-center">
            <Button onClick={() => setChecked((q.data?.providers ?? []).map((p) => p.key))}>
              Select this page
            </Button>
            <select
              aria-label="Bulk catalogue action"
              value={change}
              onChange={(e) => setChange(e.target.value as typeof change)}
            >
              {["Enable", "Mark Available", "Mark Coming soon", "Feature", "Hide"].map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
            <Button disabled={!selected.length || bulk.isPending} onClick={() => bulk.mutate()}>
              Apply to {selected.length} selected
            </Button>
          </div>
          {q.data?.providers.map((p) => (
            <div key={p.key}>
              <label>
                <input
                  type="checkbox"
                  checked={checked.includes(p.key)}
                  onChange={(e) =>
                    setChecked(
                      e.target.checked ? [...checked, p.key] : checked.filter((k) => k !== p.key),
                    )
                  }
                />{" "}
                Select {p.name}
              </label>
              <AdminRow
                key={[p.key, p.tier, p.visible, p.featured, p.config_key].join("/")}
                p={p}
                saved={() => void q.refetch()}
              />
            </div>
          ))}
          <p>{q.data?.total ?? "—"} catalogue entries</p>
          {page > 0 && <Button onClick={() => setPage(page - 1)}>Previous</Button>}
          {(q.data?.total ?? 0) > (page + 1) * 24 && (
            <Button onClick={() => setPage(page + 1)}>Next</Button>
          )}
        </>
      ) : (
        <div className="space-y-2">
          <p>
            {tab === "Connected"
              ? "Active application connections · " + (q.data?.counts[1] ?? "—")
              : tab === "Health"
                ? "Connections needing attention · " + (q.data?.counts[3] ?? "—")
                : "Recorded passports · " +
                  (q.data?.counts[0] ?? "—") +
                  " · Discovery candidates · " +
                  (q.data?.counts[2] ?? "—")}
          </p>
          {tab === "Connected" && (
            <p>Enabled catalogue integrations · {q.data?.enabledProviders ?? "—"}</p>
          )}
          {tab === "Usage" && (
            <>
              <p>Successful application syncs this month · {q.data?.monthlySyncs ?? "—"}</p>
              <p>Infrastructure cost · No provider billing evidence imported.</p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
function AdminRow({ p, saved }: { p: Provider; saved: () => void }) {
  const [tier, setTier] = useState(
      p.tier as "Available" | "Beta" | "Coming soon" | "MatrixKeep Certified",
    ),
    [config, setConfig] = useState(p.config_key ?? ""),
    [visible, setVisible] = useState(p.visible),
    [featured, setFeatured] = useState(p.featured);
  const update = useMutation({
    mutationFn: () =>
      governApp({ data: { action: "update", key: p.key, tier, config, visible, featured } }),
    onSuccess: saved,
    onError: (e) => toast.error(e.message),
  });
  return (
    <div className="my-3 flex flex-wrap items-center gap-3 border-t py-3">
      <Logo p={p} />
      <strong>{p.name}</strong>
      <select
        aria-label={"Status for " + p.name}
        value={tier}
        onChange={(e) => setTier(e.target.value as typeof tier)}
      >
        {["Available", "Beta", "Coming soon", "MatrixKeep Certified"].map((t) => (
          <option key={t}>{t}</option>
        ))}
      </select>
      <input
        className={field}
        aria-label="Provider config key"
        placeholder="Staging integration ID"
        value={config}
        onChange={(e) => setConfig(e.target.value)}
      />
      <label>
        <input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} />{" "}
        Visible
      </label>
      <label>
        <input type="checkbox" checked={featured} onChange={(e) => setFeatured(e.target.checked)} />{" "}
        Featured
      </label>
      {(
        ["aws-sigv4", "azure-blob-storage", "google-cloud-storage", "xero", "digitalocean"] as const
      )
        .filter((k) => k === p.key && !p.capabilities.includes("AUTH"))
        .map((k) => (
          <Button
            key={k}
            variant="outline"
            onClick={async () => {
              if (
                !window.confirm(
                  "Have you verified a dedicated, read-only MatrixKeep staging integration? " +
                    operation(k),
                )
              )
                return;
              try {
                await governApp({ data: { action: "activateRead", key: k } });
                saved();
              } catch {
                toast.error("Check development configuration and required fields.");
              }
            }}
          >
            Verify read-only setup
          </Button>
        ))}
      <Button disabled={update.isPending} onClick={() => update.mutate()}>
        Save
      </Button>
    </div>
  );
}
