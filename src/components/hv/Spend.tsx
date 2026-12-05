import { SpendViews } from "./SpendViews";
import { Dashboard } from "./Finops";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useStore } from "./store";
import { useFeature, Locked } from "./Feature";
import { RelatedRecords, useRecordLinks } from "./RecordLinks";
import {
  listPassports,
  savePassport,
  reviewCandidates,
  dismissCandidate,
  findCommitments,
  passportHistory,
  addRecordedPayment,
} from "@/lib/spend.functions";
import { analyseCandidate, loadInsights } from "@/lib/spend.functions";
import { setCheck } from "@/lib/connector-checks.functions";
import {
  amountText,
  commitment,
  keys,
  labels,
  similar,
  totals,
  type Commitment,
} from "@/lib/spend";
const panel = "rounded-3xl border bg-card p-5 shadow-soft";
const input = "mt-1 w-full rounded-xl border bg-background px-3 py-2 text-sm";
const moneyList = (values: Record<string, number>, factor = 1) =>
  Object.entries(values)
    .map(([currency, value]) => amountText(value * factor, currency))
    .join(" · ") || "—";
const feature = "subscription_intelligence";
export function usePassports() {
  const { current, email } = useStore();
  const on = useFeature(feature);
  return useQuery({
    queryKey: ["spend", email, current.ownerId, current.id],
    queryFn: () => listPassports({ data: { workspaceId: current.id, ownerId: current.ownerId } }),
    enabled: on,
  });
}
function Price({ v }: { v: Commitment }) {
  return (
    <span>
      {v.currency && v.amount !== "" ? amountText(Number(v.amount), v.currency) : "Amount unknown"}
      {v.frequency && " · " + v.frequency}
    </span>
  );
}
function Metrics({ values }: { values: [string, string][] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {values.map(([k, v]) => (
        <div className={panel} key={k}>
          <p className="text-xs text-muted-foreground">{k}</p>
          <p className="mt-2 text-2xl font-display">{v}</p>
        </div>
      ))}
    </div>
  );
}
export function SpendOverview() {
  const { current } = useStore();
  const q = usePassports();
  if (!q.data) return null;
  const s = q.data.summary;
  return (
    <section className="space-y-3">
      <h2 className="font-display text-2xl">
        {current.type === "individual" ? "Recurring commitments" : "SaaS & recurring spend"}
      </h2>
      <Metrics
        values={[
          ["Monthly recurring spend", moneyList(s.monthly)],
          ["Annualised spend", moneyList(s.monthly, 12)],
          ["Active subscriptions", String(s.active)],
          ["Renewing soon", String(s.renewals)],
        ]}
      />
    </section>
  );
}
type Draft = { value: Partial<Commitment>; id?: string; candidate?: string };
export function Editor({ draft, close }: { draft: Draft; close: () => void }) {
  const [v, setV] = useState<Partial<Commitment>>(draft.value);
  const [link, setLink] = useState("");
  const [merge, setMerge] = useState("");
  const { added, current, reload } = useStore();
  const cache = useQueryClient();
  const q = usePassports();
  const dupes = q.data?.rows.filter((r) => r.id !== draft.id && similar(v, r.value)) ?? [];
  const save = useMutation({
    mutationFn: async () => {
      const existing =
        merge && merge !== "separate" ? q.data?.rows.find((r) => r.id === merge)?.value : undefined;
      const p = commitment.safeParse(existing ? { ...existing, ...v } : v);
      if (!p.success)
        throw Error(p.error.issues[0]?.path.join(" ") + " · " + p.error.issues[0]?.message);
      if (!draft.id && dupes.length && !merge)
        throw Error("Choose whether these are separate subscriptions.");
      const id = merge && merge !== "separate" ? merge : draft.id;
      return savePassport({
        data: {
          value: p.data,
          ownerId: current.ownerId,
          workspaceId: current.id,
          ...(id ? { id } : {}),
          ...(draft.candidate ? { candidate: draft.candidate } : {}),
          related: link ? [link] : [],
        },
      });
    },
    onSuccess: async () => {
      await Promise.all([
        reload(),
        cache.invalidateQueries({ queryKey: ["spend"] }),
        cache.invalidateQueries({ queryKey: ["spend-review"] }),
        cache.invalidateQueries({ queryKey: ["passport-history"] }),
      ]);
      toast.success("Subscription saved");
      close();
    },
    onError: (e) => toast.error(e.message),
  });
  const enums: Partial<Record<keyof Commitment, string[]>> = {
    status: ["active", "trial", "unknown", "cancelled", "archived"],
    frequency: ["weekly", "monthly", "quarterly", "yearly"],
    removableSeats: ["yes", "no"],
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {draft.candidate
              ? "Review subscription"
              : draft.id
                ? "Edit subscription"
                : "Add subscription"}
          </DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
          className="grid gap-3 sm:grid-cols-2"
        >
          {keys
            .filter(
              (k) =>
                current.type !== "individual" ||
                ![
                  "department",
                  "costCentre",
                  "seats",
                  "activeSeats",
                  "seatPrice",
                  "usageDate",
                  "removableSeats",
                ].includes(k),
            )
            .map((k) => (
              <label className="text-sm" key={k}>
                {labels[k]}
                {enums[k] ? (
                  <select
                    className={input}
                    value={v[k] ?? ""}
                    onChange={(e) => setV({ ...v, [k]: e.target.value })}
                  >
                    <option value="">Unknown</option>
                    {enums[k]?.map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    className={input}
                    required={k === "provider" || k === "product"}
                    type={
                      ["due", "start", "trialEnd", "contractEnd", "usageDate"].includes(k)
                        ? "date"
                        : "text"
                    }
                    value={v[k] ?? ""}
                    onChange={(e) =>
                      setV({
                        ...v,
                        [k]: k === "currency" ? e.target.value.toUpperCase() : e.target.value,
                      })
                    }
                  />
                )}
              </label>
            ))}
          <label>
            Link to
            <select className={input} value={link} onChange={(e) => setLink(e.target.value)}>
              <option value="">Choose a record</option>
              {Object.entries(added)
                .filter(([s]) =>
                  [
                    "my-home",
                    "locations",
                    "assets",
                    "rooms",
                    "vehicles",
                    "documents",
                    "contracts",
                    "team",
                    "family",
                    "departments",
                  ].includes(s),
                )
                .flatMap(([s, rs]) =>
                  rs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {s} · {r.title}
                    </option>
                  )),
                )}
            </select>
          </label>
          {!draft.id && dupes.length > 0 && (
            <label>
              Possible duplicate
              <select className={input} value={merge} onChange={(e) => setMerge(e.target.value)}>
                <option value="">Choose an action</option>
                <option value="separate">Keep as a separate passport</option>
                {dupes.map((r) => (
                  <option key={r.id} value={r.id}>
                    Update {r.value.product} with these details
                  </option>
                ))}
              </select>
            </label>
          )}
          <Button className="self-end" disabled={save.isPending}>
            Save subscription
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
export function Review({ edit }: { edit: (d: Draft) => void }) {
  const { current, email } = useStore();
  const [state, setState] = useState<"likely" | "needs_review" | "ignored" | "confirmed">("likely");
  const [page, setPage] = useState(0);
  const workspaceId = current.id;
  const cache = useQueryClient();
  const q = useQuery({
    queryKey: ["spend-review", email, workspaceId, state, page],
    queryFn: () => reviewCandidates({ data: { workspaceId, state, page } }),
  });
  const refresh = useMutation({
    mutationFn: () => findCommitments({ data: { workspaceId } }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ["spend-review"] }),
    onError: (e) => toast.error(e.message),
  });
  const scan = useMutation({
    mutationFn: (provider: "outlook" | "google_mail") =>
      setCheck({ data: { workspaceId, provider, action: "scan" } }),
    onSuccess: () =>
      toast.success("Check queued. Refresh discoveries when the mailbox check finishes."),
    onError: (e) => toast.error(e.message),
  });
  const analyse = useMutation({
    mutationFn: (id: string) => analyseCandidate({ data: { workspaceId, id } }),
    onSuccess: () => {
      setState("needs_review");
      void cache.invalidateQueries({ queryKey: ["spend-review"] });
    },
    onError: (e) => toast.error(e.message),
  });
  const dismiss = useMutation({
    mutationFn: (id: string) => dismissCandidate({ data: { workspaceId, id } }),
    onSuccess: () => q.refetch(),
    onError: (e) => toast.error(e.message),
  });
  return (
    <section className={panel}>
      <h2 className="font-display text-2xl">Find what I’m paying for</h2>
      <p className="text-sm text-muted-foreground">
        Check your connected mailbox or review evidence already in MatrixKeep.
      </p>
      <div className="my-4 flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={scan.isPending}
          onClick={() => scan.mutate("google_mail")}
        >
          Check Gmail
        </Button>
        <Button variant="outline" disabled={scan.isPending} onClick={() => scan.mutate("outlook")}>
          Check Outlook
        </Button>
        <Button disabled={refresh.isPending} onClick={() => refresh.mutate()}>
          Refresh discoveries
        </Button>
      </div>
      <h3>Subscriptions you may be paying for</h3>
      <div className="flex flex-wrap gap-1 my-3">
        {(["confirmed", "likely", "needs_review", "ignored"] as const).map((s) => (
          <Button
            key={s}
            variant={s === state ? "secondary" : "ghost"}
            onClick={() => {
              setState(s);
              setPage(0);
            }}
          >
            {s.replace("_", " ")}
          </Button>
        ))}
      </div>
      {q.isError ? (
        <p>{q.error.message}</p>
      ) : q.isPending ? (
        <p>Loading evidence…</p>
      ) : q.data.length === 0 ? (
        <p>No discoveries in this view.</p>
      ) : (
        q.data.map((c) => (
          <article className="border-t py-3" key={c.id}>
            <strong>{c.facts.product}</strong>
            <p>
              {c.facts.provider} · {c.source} · {c.created_at.slice(0, 10)}
            </p>
            <p>
              {c.facts.confidence ?? (state === "confirmed" ? "Confirmed" : "Possible")}
              {c.facts.amount && c.facts.currency
                ? " · " + amountText(Number(c.facts.amount), c.facts.currency)
                : ""}
            </p>
            {c.facts.suggestedRelated && <p>Suggested link · {c.facts.suggestedRelated.title}</p>}
            {["likely", "needs_review"].includes(state) && (
              <>
                {c.source !== "provider" && (
                  <Button
                    disabled={analyse.isPending}
                    variant="outline"
                    onClick={() => analyse.mutate(c.id)}
                  >
                    Analyse evidence with Sera
                  </Button>
                )}
                <Button onClick={() => edit({ value: c.facts, candidate: c.id })}>
                  Review details
                </Button>{" "}
                <Button variant="ghost" onClick={() => dismiss.mutate(c.id)}>
                  Not a subscription
                </Button>
              </>
            )}
          </article>
        ))
      )}
      <div className="flex gap-2">
        {page > 0 && <Button onClick={() => setPage(page - 1)}>Previous</Button>}
        {q.data?.length === 25 && <Button onClick={() => setPage(page + 1)}>Next</Button>}
      </div>
    </section>
  );
}
function Insights() {
  const { current, email } = useStore();
  const q = useQuery({
    queryKey: ["spend", "insights", email, current.id],
    queryFn: () => loadInsights({ data: { workspaceId: current.id } }),
  });
  if (!q.data) return <p>{q.error?.message ?? "Loading insights…"}</p>;
  const s = q.data;
  return (
    <section className="space-y-4">
      <Metrics
        values={[
          ["Recorded spend", moneyList(s.recorded)],
          ["Recorded in the last 12 months", moneyList(s.lastYear)],
          ["Projected next 12 months", moneyList(s.summary.monthly, 12)],
          [
            "Potential annual savings",
            s.opportunities.length ? moneyList(s.annualSavings) : "Insufficient evidence",
          ],
        ]}
      />
      {(
        [
          ["Upcoming renewals", s.upcoming.slice(0, 10).map((v) => v.date + " · " + v.title)],
          ["Price changes", s.changes.map((v) => v.title + " · " + v.before + " → " + v.after)],
          [
            "Payments by month",
            Object.entries(s.trend)
              .sort()
              .map(([k, v]) => k + " · " + moneyList(v)),
          ],
          ["Categories", Object.entries(s.categories).map(([k, v]) => k + " · " + v)],
          [
            "Needs attention",
            [
              ...s.attention,
              ...s.opportunities.map(
                (x) =>
                  x.title + " · " + x.unused + " unused licences eligible for removal at renewal",
              ),
              ...(s.duplicates.length
                ? [s.duplicates.length + " possible duplicate subscriptions"]
                : []),
            ],
          ],
        ] as [string, string[]][]
      ).map(([title, values]) => (
        <article className={panel} key={title}>
          <h2 className="font-display text-xl">{title}</h2>
          {values.length ? (
            values.map((v, i) => <p key={i}>{v}</p>)
          ) : (
            <p className="text-muted-foreground">No matching evidence yet.</p>
          )}
        </article>
      ))}
    </section>
  );
}
export const spendSections = ["subscriptions", "bills", "spend-insights", "licences", "vendors"];
function LegacyPage({ section }: { section: string }) {
  const { current } = useStore();
  const q = usePassports(),
    on = useFeature(feature);
  const [draft, setDraft] = useState<Draft | null>(null),
    [review, setReview] = useState(false),
    [filter, setFilter] = useState("");
  if (!on) return <Locked name="Subscription intelligence" />;
  if (!q.data) return <p className="p-8">{q.error?.message ?? "Loading subscriptions…"}</p>;
  if (section === "spend-insights" && !q.data.canInsights) return <Locked name="Spend insights" />;
  const biz = current.type !== "individual";
  if (!biz && ["licences", "vendors"].includes(section)) return <Locked name="Business software" />;
  const { rows, summary: s } = q.data;
  const title = {
    subscriptions: biz ? "Subscriptions & SaaS" : "Subscriptions",
    bills: "Bills & recurring payments",
    "spend-insights": "Spend insights",
    licences: "Licences",
    vendors: "Vendors",
  }[section];
  const filtered = rows.filter(
    ({ value: v }) =>
      (section !== "licences" || v.seats !== "") &&
      (section !== "bills" ||
        ["utilities", "telecom", "home services", "bill"].includes(v.category.toLowerCase())) &&
      (v.product + " " + v.provider + " " + v.category)
        .toLowerCase()
        .includes(filter.toLowerCase()),
  );
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 md:px-6">
      <header>
        <h1 className="font-display text-4xl">{title}</h1>
        <p>Everything you keep paying for, in one intelligent view.</p>
      </header>
      <Metrics
        values={[
          ["Monthly committed spend", moneyList(s.monthly)],
          ["Annualised spend", moneyList(s.monthly, 12)],
          ["Active subscriptions", String(s.active)],
          ["Renewing in 30 days", String(s.renewals)],
        ]}
      />
      {section === "subscriptions" && <Dashboard />}
      {s.unpriced > 0 && <p>{s.unpriced} active commitments have incomplete pricing.</p>}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setDraft({ value: {} })}>Add manually</Button>
        {q.data.canDiscover && (
          <Button variant="outline" onClick={() => setReview(!review)}>
            Find subscriptions
          </Button>
        )}
        <Link
          to="/app/$section"
          params={{ section: "integrations" }}
          className="rounded-full border px-4 py-2 text-sm"
        >
          Connect an app
        </Link>
      </div>
      {review && <Review edit={setDraft} />}
      {q.data.canInsights && ["subscriptions", "spend-insights"].includes(section) && <Insights />}
      <section className={panel}>
        <label>
          Search subscriptions
          <input className={input} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
        {filtered.length === 0 ? (
          <div className="py-6">
            <h2 className="font-display text-2xl">
              {rows.length ? "No matching subscriptions" : "No subscriptions yet"}
            </h2>
            {!rows.length && (
              <p>Connect your email or add one manually to start your recurring-spend picture.</p>
            )}
          </div>
        ) : (
          filtered.map(({ id, value: v }) => (
            <Link
              className="block border-t py-3"
              key={id}
              to="/app/$section/$id"
              params={{ section: "subscriptions", id }}
            >
              <strong>{section === "vendors" ? v.provider : v.product}</strong>
              <p>
                {v.provider} · <Price v={v} /> ·{" "}
                {section === "licences" ? v.seats + " licences" : v.status}
              </p>
            </Link>
          ))
        )}
      </section>
      {draft && <Editor draft={draft} close={() => setDraft(null)} />}
    </main>
  );
}
export function LegacyPassport({ id }: { id: string }) {
  const { current, email } = useStore();
  const q = usePassports();
  const links = useRecordLinks(id);
  const [tab, setTab] = useState("Overview"),
    [edit, setEdit] = useState(false);
  const history = useQuery({
    queryKey: ["passport-history", email, current.id, id],
    queryFn: () => passportHistory({ data: { workspaceId: current.id, id } }),
    enabled: !!q.data,
  });
  const cache = useQueryClient();
  const [request, setRequest] = useState(() => crypto.randomUUID());
  const pay = useMutation({
    mutationFn: (form: FormData) =>
      addRecordedPayment({
        data: {
          workspaceId: current.id,
          passport: id,
          request,
          date: String(form.get("date")),
          amount: String(form.get("amount")),
          currency: String(form.get("currency")).toUpperCase(),
        },
      }),
    onSuccess: () => {
      setRequest(crypto.randomUUID());
      void history.refetch();
      void cache.invalidateQueries({ queryKey: ["spend", "insights"] });
      toast.success("Payment recorded");
    },
    onError: (e) => toast.error(e.message),
  });
  const v = q.data?.rows.find((r) => r.id === id)?.value;
  if (!v)
    return <p className="p-8">{q.isLoading ? "Loading passport…" : "Passport unavailable"}</p>;
  const events = history.data ?? [];
  const payments = events.filter((e) => e.kind === "payment");
  const recorded: Record<string, number> = {};
  for (const e of payments) {
    const c = e.facts["currency"];
    if (c) recorded[c] = (recorded[c] ?? 0) + Number(e.facts["amount"]);
  }
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-8 md:px-6">
      <Link to="/app/$section" params={{ section: "subscriptions" }}>
        Subscriptions
      </Link>
      <header className="rounded-[2rem] bg-midnight-glow p-8 text-midnight-foreground">
        <p>Subscription Passport · {v.provider}</p>
        <h1 className="font-display text-4xl">{v.product}</h1>
        <p>
          {v.plan} · {v.status} · <Price v={v} />
        </p>
        <p>{v.due && "Next renewal " + v.due} · Confirmed</p>
      </header>
      <div className="flex flex-wrap gap-1">
        {["Overview", "Payments", "Evidence", "Usage", "Renewal", "Related", "Actions", "Audit"]
          .filter((t) => t !== "Usage" || q.data?.canUsage)
          .map((t) => (
            <Button key={t} variant={t === tab ? "secondary" : "ghost"} onClick={() => setTab(t)}>
              {t}
            </Button>
          ))}
      </div>
      <section className={panel}>
        <h2 className="font-display text-2xl mb-4">{tab}</h2>
        {tab === "Overview" &&
          keys
            .filter((k) => v[k])
            .map((k) => (
              <p key={k}>
                <strong>{labels[k]}</strong> {v[k]}
              </p>
            ))}
        {tab === "Payments" && (
          <>
            <p>Recorded spend · {moneyList(recorded)}</p>
            {payments.map((e) => (
              <p key={e.id}>
                {e.event_date} · {e.facts["currency"]} {e.facts["amount"]}
              </p>
            ))}
            <form
              className="mt-4 grid gap-3 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                pay.mutate(new FormData(e.currentTarget));
              }}
            >
              {["date", "amount", "currency"].map((k) => (
                <label key={k}>
                  {k}
                  <input
                    className={input}
                    name={k}
                    required
                    type={k === "date" ? "date" : "text"}
                    defaultValue={k === "currency" ? v.currency : ""}
                  />
                </label>
              ))}
              <Button disabled={pay.isPending}>Record payment</Button>
            </form>
          </>
        )}
        {tab === "Evidence" &&
          events
            .filter((e) => e.kind === "created" || e.evidence_id)
            .map((e) => (
              <p key={e.id}>
                {e.event_date} · {e.facts["source"] ?? "Reviewed evidence"}
                {e.evidence_id && " · " + e.evidence_id}
              </p>
            ))}
        {tab === "Usage" && q.data?.canUsage && (
          <p>
            {v.seats ? "Licences: " + v.seats : "Licence count unknown"} ·{" "}
            {v.activeSeats ? "Active: " + v.activeSeats : "Active usage unknown"}
          </p>
        )}
        {tab === "Renewal" && <p>{v.due || v.trialEnd || "Renewal date unknown"}</p>}
        {tab === "Related" &&
          (links?.length ? <RelatedRecords links={links} /> : <p>No linked records.</p>)}
        {tab === "Actions" && (
          <div className="flex flex-wrap gap-3">
            <Button onClick={() => setEdit(true)}>Edit subscription</Button>
            {q.data?.canCancel && v.cancellationUrl && (
              <a href={v.cancellationUrl} target="_blank" rel="noreferrer">
                Manage cancellation with provider
              </a>
            )}
          </div>
        )}
        {tab === "Audit" &&
          events.map((e) => (
            <p key={e.id}>
              {e.event_date} · {e.kind.replace("_", " ")}
            </p>
          ))}
        {history.isError && <p>{history.error.message}</p>}
      </section>
      {edit && <Editor draft={{ id, value: v }} close={() => setEdit(false)} />}
    </main>
  );
}
export function RelatedSpend({ id, location }: { id: string; location?: boolean }) {
  const on = useFeature(feature);
  const links = useRecordLinks(id);
  const records = (links ?? []).filter((l) => l.section === "subscriptions");
  if (!on || !records.length) return null;
  const values = records.flatMap((l) => {
    const p = Object.fromEntries(l.fields);
    const parsed = commitment.safeParse(Object.fromEntries(keys.map((k) => [k, p[labels[k]]])));
    return parsed.success ? [parsed.data] : [];
  });
  const next = values
    .filter((v) => v.status === "active" || v.status === "trial")
    .map((v) => (v.status === "trial" ? v.trialEnd || v.due : v.due))
    .filter((d) => d && d >= new Date().toISOString().slice(0, 10))
    .sort()[0];
  return (
    <section className={panel}>
      <h2 className="font-display text-2xl">
        {location ? "Recurring operating commitments" : "Recurring commitments"}
      </h2>
      <p>
        {new Set(records.map((r) => r.id)).size} subscriptions · Next renewal {next ?? "unknown"}
      </p>
      <Link to="/app/$section" params={{ section: "subscriptions" }}>
        View subscriptions
      </Link>
      <p>{moneyList(totals(values).monthly)} per month</p>
      <RelatedRecords links={records} />
    </section>
  );
}
export function SpendPage({ section }: { section: string }) {
  return ["subscriptions", "bills", "spend-insights"].includes(section) ? (
    <SpendViews section={section} />
  ) : (
    <LegacyPage section={section} />
  );
}
export function SpendPassport({ id }: { id: string }) {
  return <SpendViews section="subscriptions" direct={id} />;
}
