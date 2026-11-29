import { useState } from "react";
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
const tabs = ["All", "Connected", "Recommended"];
function Badge({ label }: { label: string }) {
  return <span className="rounded-full bg-secondary px-2 py-1 text-xs">{label}</span>;
}
const localMarks = new Set([
  "github",
  "notion",
  "stripe",
  "hubspot",
  "xero",
  "quickbooks",
  "gmail",
  "drive",
  "calendar",
]);
function ProviderLogo({ name }: { name: string }) {
  const key = name === "gcal" ? "calendar" : name.toLowerCase();
  return localMarks.has(key) ? (
    <img src={"/images/providers/" + key + ".svg"} alt="" className="size-8 object-contain" />
  ) : (
    <Plug className="size-6 text-primary" />
  );
}
function Logo({ p }: { p: Provider }) {
  return p.logo_path?.startsWith("/images/providers/") ? (
    <img src={p.logo_path} alt="" className="size-8 object-contain" />
  ) : (
    <ProviderLogo name={p.key} />
  );
}
export function SpendHub({ native }: { native: Item[] }) {
  const { current, email } = useStore(),
    [search, setSearch] = useState(""),
    [category, setCategory] = useState(""),
    [page, setPage] = useState(0),
    [tab, setTab] = useState("All");
  const data = { workspaceId: current.id, search, category, page, featured: tab === "Recommended" };
  const q = useQuery({ queryKey: ["spend-hub", email, data], queryFn: () => hub({ data }) });
  const connected = q.data?.connections ?? [];
  return (
    <main className="mx-auto max-w-6xl space-y-5 px-4 py-8">
      <h1 className="font-display text-4xl">Integrations</h1>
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
        <input
          className={field}
          aria-label="Category"
          placeholder="Filter by category"
          value={category}
          onChange={(e) => {
            setCategory(e.target.value.toLowerCase());
            setPage(0);
          }}
        />
      </div>
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {native
          .filter(
            (n) =>
              n.title.toLowerCase().includes(search.toLowerCase()) &&
              (!category || (n.subtitle + " productivity").toLowerCase().includes(category)) &&
              (tab !== "Connected" || n.status?.[0] === "Connected"),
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
            </Link>
          ))}
        {(tab === "Connected"
          ? connected
              .filter((c) => c.status !== "pending" && c.provider.includes(search.toLowerCase()))
              .map(
                (c) =>
                  ({
                    key: String(c.provider),
                    name: String(c.provider),
                    categories: [],
                    logo_path: null,
                    summary: null,
                    tier: c.status,
                  }) as unknown as Provider,
              )
          : (q.data?.providers ?? [])
        ).map((p) => (
          <Link
            className={box}
            key={p.key}
            to="/app/$section/$id"
            params={{ section: "integrations", id: "app-" + p.key }}
          >
            <Logo p={p} />
            <h2>{p.name}</h2>
            <p className="text-sm text-muted-foreground">{p.summary || p.categories.join(" · ")}</p>
            <Badge label={connected.find((c) => c.provider === p.key)?.status ?? p.tier} />
          </Link>
        ))}
      </section>
      {q.isError && <p>{q.error.message}</p>}
      <div className="flex gap-2">
        {page > 0 && <Button onClick={() => setPage(page - 1)}>Previous</Button>}
        {tab !== "Connected" && (q.data?.total ?? 0) > (page + 1) * 24 && (
          <Button onClick={() => setPage(page + 1)}>Next</Button>
        )}
      </div>
    </main>
  );
}
export function ProviderDetail({ provider }: { provider: string }) {
  const { current, email } = useStore();
  const [confirm, setConfirm] = useState(false);
  const [tab, setTab] = useState("Overview");
  const q = useQuery({
    queryKey: ["spend-provider", email, current.id, provider],
    queryFn: () => getProvider({ data: { workspaceId: current.id, provider } }),
    refetchOnWindowFocus: true,
  });
  const cache = useQueryClient();
  const c = q.data?.connection,
    p = q.data?.provider;
  const act = useMutation({
    mutationFn: async (a: "connect" | "sync" | "disconnect" | "reconnect") => {
      if (a === "connect") {
        const url = await connectApp({ data: { workspaceId: current.id, provider } });
        window.location.assign(url);
        return;
      }
      if (!c) throw Error("Connection unavailable.");
      const dest = await manageApp({ data: { workspaceId: current.id, id: c.id, action: a } });
      if (a === "reconnect" && typeof dest === "string") window.location.assign(dest);
    },
    onSuccess: () => {
      setConfirm(false);
      void q.refetch();
      void cache.invalidateQueries({ queryKey: ["spend-hub"] });
    },
    onError: (e) => toast.error(e.message),
  });
  if (!p) return <p className="p-8">{q.error?.message ?? "Loading provider…"}</p>;
  return (
    <main className="mx-auto max-w-5xl space-y-5 p-6">
      <Link to="/app/$section" params={{ section: "integrations" }}>
        Integrations
      </Link>
      <header className="rounded-[2rem] bg-midnight-glow p-8 text-midnight-foreground">
        <Logo p={p} />
        <h1 className="font-display text-4xl">{p.name}</h1>
        <p>{p.summary || p.categories.join(" · ")}</p>
        <p>{c?.status ?? p.tier}</p>
      </header>
      <div className="flex flex-wrap gap-2">
        {["Overview", "Subscriptions", "Activity", "Settings"]
          .filter((t) => t !== "Subscriptions" || p.capabilities.includes("SUBSCRIPTIONS"))
          .map((t) => (
            <Button key={t} variant={t === tab ? "secondary" : "ghost"} onClick={() => setTab(t)}>
              {t}
            </Button>
          ))}
      </div>
      <section className={box}>
        {tab === "Overview" && (
          <>
            <p>Capabilities · {p.capabilities.join(", ") || "Coming soon"}</p>
            {!c && p.config_key && p.tier !== "Coming soon" && (
              <Button disabled={act.isPending} onClick={() => act.mutate("connect")}>
                Connect
              </Button>
            )}
            {c?.status === "pending" && <p>Awaiting provider consent.</p>}
            {c && c.status !== "pending" && <p>Connection created {c.created_at.slice(0, 10)}</p>}
            {c &&
              ["connected", "attention"].includes(c.status) &&
              p.visible &&
              p.tier !== "Coming soon" && (
                <Button
                  variant="outline"
                  disabled={act.isPending}
                  onClick={() => act.mutate("reconnect")}
                >
                  Reconnect
                </Button>
              )}
          </>
        )}
        {tab === "Activity" && (
          <p>
            Last sync · {c?.synced_at ?? "No completed sync"} · {c?.records_found ?? 0} discoveries
          </p>
        )}
        {tab === "Subscriptions" && (
          <>
            <Link to="/app/$section" params={{ section: "subscriptions" }}>
              Review subscription discoveries
            </Link>
            {c?.status === "connected" && p.capabilities.includes("SUBSCRIPTIONS") && (
              <Button disabled={act.isPending} onClick={() => act.mutate("sync")}>
                Sync now
              </Button>
            )}
          </>
        )}
        {tab === "Settings" &&
          (c && c.status !== "pending" ? (
            <Button
              variant="outline"
              disabled={act.isPending}
              onClick={() => (confirm ? act.mutate("disconnect") : setConfirm(true))}
            >
              {confirm ? "Confirm disconnect" : "Disconnect"}
            </Button>
          ) : (
            <p>{c?.status === "pending" ? "Awaiting provider consent." : "No connection."}</p>
          ))}
      </section>
    </main>
  );
}
import { getProvider } from "@/lib/spend-integrations.functions";
export function SpendAdmin() {
  const on = useFeature("subscription_intelligence");
  const [page, setPage] = useState(0),
    [search, setSearch] = useState(""),
    [tab, setTab] = useState("Catalogue");
  const q = useQuery({
    queryKey: ["spend-admin", page, search],
    queryFn: () => adminCatalogue({ data: { page, search, category: "", featured: false } }),
    enabled: on,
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
          <Button disabled={ingest.isPending} onClick={() => ingest.mutate()}>
            Refresh catalogue
          </Button>
          {q.data?.providers.map((p) => (
            <AdminRow key={p.key} p={p} saved={() => void q.refetch()} />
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
      <Button disabled={update.isPending} onClick={() => update.mutate()}>
        Save
      </Button>
    </div>
  );
}
