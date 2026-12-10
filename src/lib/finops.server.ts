import { exportLocation, manifests, readDelivery } from "./finops-focus";
import { randomUUID } from "node:crypto";
import { spendDb as db, spendAccess, spendRollout } from "./spend.server";
import { NangoThrottle, nango, stagingNango, verifyConfig } from "./spend-nango.server";
import { stores, operation, sector, type Row } from "./finops";
import { exportText, objectRead, retrieve, validate, focus } from "./finops-read";

export async function flag(u: string, k: string, w: string | null = null, owner = u) {
  if (!stagingNango()) return false;
  const [qa, f] = await Promise.all([
    spendRollout(u, w, owner),
    db.rpc("feature_enabled", { _user: u, _key: "finops_" + k }),
  ]);
  return qa && f.data === true;
}
export async function access(u: string, w: string | null, p: string | null) {
  const plan = await spendAccess(u, w);
  if (!(await flag(u, "ledger", w))) throw Error("Connector finance is off.");
  const [cloud, ai, expanded, monitor] = await Promise.all(
    ["cloud", "ai", "catalogue", "monitor"].map((k) => flag(u, k, w)),
  );
  const allowed = (key: string) =>
    sector(key) === "cloud" ? cloud : sector(key) === "ai" ? ai : true;
  if (p) {
    const provider = await db
      .from("finops_catalogue")
      .select("expanded,absent")
      .eq("key", p)
      .eq("visible", true)
      .maybeSingle();
    if (!provider.data || (!expanded && provider.data.expanded) || !allowed(p))
      throw Error("Provider unavailable.");
  }
  return { plan, allowed, monitor: !!monitor };
}
export async function event(u: string, w: string | null, p: string, action: string) {
  const result = await db
    .from("spend_connection_events")
    .insert({ user_id: u, workspace_id: w, provider: p, action, event_key: randomUUID() });
  if (result.error) throw Error("Activity could not be recorded.");
}
async function connection(u: string, w: string | null, p: string) {
  let q = db
    .from("spend_connections")
    .select("*")
    .eq("user_id", u)
    .eq("provider", p)
    .eq("account_id", u);
  q = w ? q.eq("workspace_id", w) : q.is("workspace_id", null);
  const res = await q.maybeSingle();
  if (res.error) throw Error("Connection unavailable");
  return res.data;
}
export type Job = {
  locator: string;
  attempted: string | null;
  success: string | null;
  due: string;
  recurring: boolean;
  error: string | null;
  stats: Record<string, string>;
};
export async function snapshot(u: string, w: string | null, p: string | null) {
  const { allowed, monitor, plan } = await access(u, w, p);
  const data = await db.rpc("finops_snapshot", { u, w, p });
  if (data.error || !Array.isArray(data.data)) throw Error("Evidence unavailable");
  const rows = (data.data as Row[]).filter((r) => allowed(r.provider));
  const c = p ? await connection(u, w, p) : null;
  const job = c
    ? await db
        .from("finops_jobs")
        .select("locator,attempted,success,due,recurring,error,stats")
        .eq("connection", c.id)
        .maybeSingle()
    : null;
  if (job?.error) throw Error("Sync state unavailable");
  return {
    rows,
    monitor,
    job: (job?.data ?? null) as Job | null,
    insights: plan.subscription_spend_insights?.on === true,
    exportable: plan.asset_passport?.on === true || plan.equipment_digital_passports?.on === true,
  };
}
export async function confirmRows(
  u: string,
  w: string | null,
  p: string,
  source: "Manual" | "FOCUS",
  items: unknown[],
) {
  await access(u, w, p);
  const input = source === "FOCUS" ? focus(p, items) : items.map((v) => validate(v));
  const result = await db.rpc("finops_post", { u, w, p, s: source, items: input });
  if (result.error)
    throw Error(
      "Batch rejected. Check references, permissions and preview capacity. Retire conflicting evidence before correcting it.",
    );
  if (Number(result.data)) await event(u, w, p, source + " evidence confirmed");
  return Number(result.data);
}
export async function retire(u: string, w: string | null, p: string, id: string) {
  await access(u, w, p);
  let q = db
    .from("finops_rows")
    .update({ retired: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", u)
    .eq("provider", p)
    .neq("source", "Provider")
    .is("retired", null);
  q = w ? q.eq("workspace_id", w) : q.is("workspace_id", null);
  if ((await q.select("id").single()).error) throw Error("Unable to retire evidence");
  await event(u, w, p, "Evidence retired");
}
export async function consent(
  u: string,
  w: string | null,
  p: string,
  mode: "once" | "monitor" | "stop",
  locator = "",
) {
  const gate = await access(u, w, p);
  const c = await connection(u, w, p);
  if (!c || !operation(p)) throw Error("Connect the provider first.");
  if (mode === "stop") {
    const result = await db
      .from("finops_jobs")
      .update({ recurring: false, lease: null })
      .eq("connection", c.id);
    if (result.error) throw Error("Unable to pause.");
    await event(u, w, p, "Financial monitoring paused");
    return;
  }
  if (mode === "monitor" && !gate.monitor) throw Error("Automatic monitoring unavailable");
  if (!gate.plan.connected_apps?.on || c.status !== "connected")
    throw Error("Connection unavailable");
  if (p === "aws-sigv4" && locator.endsWith("/")) exportLocation(locator);
  else if (stores.includes(p)) objectRead(p, locator);
  if (p === "cloudflare" && !/^[a-f0-9]{32}$/.test(locator)) throw Error("Invalid billing account");
  if (locator) {
    const old = await db.from("finops_jobs").select("locator").eq("connection", c.id).maybeSingle();
    if (old.error || (old.data && old.data.locator !== locator))
      throw Error("Reconnect to review a different scope");
  }
  const jobData = {
    locator,
    connection: c.id,
    approved_remote: c.remote_id,
    ...(mode === "monitor" ? { recurring: true } : {}),
  };
  const r = await db
    .from("finops_jobs")
    .upsert(jobData, { onConflict: "connection", ignoreDuplicates: mode === "once" });
  if (r.error) throw Error("Consent unavailable");
  await event(u, w, p, mode === "once" ? "One financial read authorised" : "Monitoring authorised");
  await run(String(c.id), false);
}
function pRetryable(provider: string | undefined, status: string | undefined, e: unknown) {
  if (
    provider === "aws-sigv4" &&
    e instanceof Error &&
    e.message === "Waiting for AWS manifest delivery"
  )
    return true;
  return (
    provider === "openai-admin" &&
    status === "429" &&
    e instanceof Error &&
    !/insufficient_quota|organization_spend_limit_exceeded/.test(e.message)
  );
}
async function run(id: string, automatic: boolean) {
  const attempt = new Date(),
    ticket = randomUUID();
  let pending = db
    .from("finops_jobs")
    .update({
      lease: ticket,
      attempted: attempt.toISOString(),
      due: new Date(+attempt + 300000).toISOString(),
      error: null,
    })
    .eq("connection", id)
    .or("attempted.is.null,attempted.lt." + new Date(+attempt - 300000).toISOString());
  if (automatic) pending = pending.eq("recurring", true).lte("due", attempt.toISOString());
  const locked = await pending.select("*").maybeSingle();
  if (!locked.data) throw Error("Read unavailable. Wait five minutes between attempts.");
  const job = locked.data;
  let stage = "Authorisation";
  let partial: Record<string, string> | undefined;
  const c = (await db.from("spend_connections").select("*").eq("id", id).single()).data;
  try {
    if (
      !c ||
      !operation(c.provider) ||
      c.remote_id !== job.approved_remote ||
      c.account_id !== c.user_id ||
      c.status !== "connected" ||
      process.env["NANGO_ENVIRONMENT"] !== "dev"
    )
      throw Error("Provider disconnected");
    const { user_id: u, workspace_id: w, provider: p } = c;
    const gate = await access(u, w, p);
    if (!gate.plan.connected_apps?.on || (automatic && !gate.monitor))
      throw Error("Financial access disabled");
    const mapping = (
      await db
        .from("finops_catalogue")
        .select("config_key,capabilities,absent")
        .eq("key", p)
        .single()
    ).data;
    if (
      !mapping ||
      mapping.absent ||
      mapping.config_key !== c.config_key ||
      !mapping.capabilities.includes("AUTH") ||
      (p.endsWith("-admin") && p !== "openai-admin")
    )
      throw Error("Configuration required");
    stage = "Mapping";
    await verifyConfig(p, c.config_key);
    if (p === "aws-sigv4" && job.locator.endsWith("/")) {
      stage = "AWS export";
      const location = exportLocation(job.locator);
      const read = (path: string, headers: Record<string, string>) =>
        nango("/proxy" + path, {
          headers: {
            "Provider-Config-Key": c.config_key,
            "Connection-Id": c.remote_id,
            "Base-Url-Override": location.host,
            "Nango-Proxy-Accept": "*/*",
            ...Object.fromEntries(
              Object.entries(headers).map(([name, value]) => ["Nango-Proxy-" + name, value]),
            ),
          },
        });
      const cleared = await db
        .from("finops_focus_stage")
        .delete()
        .eq("connection", id)
        .neq("ticket", ticket);
      if (cleared.error) throw Error("Unable to clear interrupted import");
      let periods = 0;
      for await (const entry of manifests(location, read)) {
        const result = await readDelivery(
          location,
          entry,
          read,
          async (fingerprint) => {
            const prior = await db
              .from("finops_focus_periods")
              .select("snapshot")
              .eq("connection", id)
              .eq("partition", entry.partition)
              .maybeSingle();
            if (prior.error) throw Error("Checkpoint unavailable");
            return prior.data?.snapshot === fingerprint;
          },
          async (items) => {
            const staged = await db
              .from("finops_focus_stage")
              .insert(items.map((item) => ({ connection: id, ticket, ref: item.ref, item })));
            if (staged.error) throw Error("Unable to stage FOCUS rows");
            // Keep long-running imports leased while each bounded batch makes progress.
            const held = await db
              .from("finops_jobs")
              .update({ attempted: new Date().toISOString() })
              .eq("connection", id)
              .eq("lease", ticket)
              .select("connection")
              .single();
            if (held.error) throw Error("AWS import lease changed");
          },
        );
        if (result) {
          const published = await db.rpc("finops_focus_publish", {
            job: id,
            ticket_id: ticket,
            period_key: entry.partition,
            fingerprint: result.snapshot,
            expected_count: result.count,
          });
          if (published.error) throw Error("AWS reconciliation failed");
        }
        periods++;
      }
      if (!periods) throw Error("Waiting for AWS manifest delivery");
      const done = await db
        .from("finops_jobs")
        .update({
          lease: null,
          success: new Date().toISOString(),
          failures: 0,
          error: null,
          due: new Date(Date.now() + 86400000).toISOString(),
          stats: {
            Coverage: "AWS FOCUS 1.2 · incurred charges",
            "Billing periods": String(periods),
          },
        })
        .eq("connection", id)
        .eq("lease", ticket)
        .select("connection")
        .single();
      if (done.error) throw Error("AWS import lease changed");
      await event(u, w, p, "Financial sync completed");
      return;
    }
    const { rows, stats } = await retrieve(
      p,
      async (path, headers) => {
        stage = path.startsWith("/v1/organization/usage/")
          ? "Usage"
          : path.startsWith("/v1/organization/costs?")
            ? "Costs"
            : path === "/user"
              ? "Account"
              : "Billing";
        const r = await nango("/proxy" + path, {
          headers: {
            "Provider-Config-Key": c.config_key,
            "Connection-Id": c.remote_id,
            Accept: "application/json",
            ...headers,
          },
        });
        const reader = r.body?.getReader();
        if (!reader) throw Error("Empty response");
        let size = 0;
        const parts: Uint8Array[] = [];
        for (;;) {
          const v = await reader.read();
          if (v.done) break;
          size += v.value.length;
          if (size > (stores.includes(p) ? 750000 : 4000000)) {
            await reader.cancel();
            throw Error("Response too large");
          }
          parts.push(v.value);
        }
        const bytes = Buffer.concat(parts);
        return stores.includes(p) ? exportText(bytes) : JSON.parse(bytes.toString("utf8"));
      },
      !job.success,
      undefined,
      job.locator,
    );
    if (stats["Failure"]) {
      partial = stats;
      throw Error("Provider request failed (404)");
    }
    stage = "Reconciliation";
    const posted = await db.rpc("finops_post", {
      u,
      w,
      p,
      s: stores.includes(p) ? "FOCUS" : "Provider",
      items: rows,
      job: id,
      ticket,
      metrics: stats,
    });
    if (posted.error) throw Error("Ledger rejected batch");
  } catch (e) {
    const status =
      e instanceof Error ? e.message.match(/^Provider request failed \((\d{3})\)/)?.[1] : undefined;
    const error =
      e instanceof Error && e.message === "Waiting for AWS manifest delivery"
        ? e.message
        : status === "429" && e instanceof Error
          ? stage +
            " HTTP 429 · " +
            (e.message.endsWith("insufficient_quota") ||
            e.message.endsWith("organization_spend_limit_exceeded")
              ? "provider quota reached"
              : "rate or quota limit")
          : status
            ? stage + " HTTP " + status + " · check permissions and availability"
            : e instanceof Error && ["TimeoutError", "AbortError"].includes(e.name)
              ? stage + " request timed out"
              : e instanceof Error && e.name === "ZodError"
                ? stage + " response failed validation"
                : stage + " financial read rejected · check scope, mapping or response format";
    await db
      .from("finops_jobs")
      .update({
        lease: null,
        error,
        failures: job.failures + 1,
        ...(partial ? { stats: partial, recurring: false } : {}),
        due: new Date(
          Date.now() +
            Math.max(
              Math.min(1440, 15 * 2 ** job.failures) * 60000,
              e instanceof NangoThrottle ? e.retryAfterMs : 0,
            ),
        ).toISOString(),
        ...(status === "403" ||
        status === "401" ||
        (job.failures >= 5 && !pRetryable(c?.provider, status, e))
          ? { recurring: false }
          : {}),
      })
      .eq("connection", id)
      .eq("lease", ticket);
    if (c) await event(c.user_id, c.workspace_id, c.provider, "Financial sync failed");
    throw Error(error);
  }
}
export async function tick(request: Request) {
  const nonce = request.headers.get("X-Finops-Tick");
  if (!stagingNango() || !nonce || !/^[-0-9a-f]{36}$/.test(nonce))
    return new Response(null, { status: 401 });
  const r = await db
    .from("finops_ticks")
    .delete()
    .eq("nonce", nonce)
    .gt("expires", new Date().toISOString())
    .select("target")
    .single();
  if (!r.data) return new Response(null, { status: 401 });
  let jobs = db.from("finops_jobs").select("connection").order("due").limit(2);
  jobs = r.data.target
    ? jobs.eq("connection", r.data.target).eq("recurring", false)
    : jobs.eq("recurring", true).lte("due", new Date().toISOString());
  const result = await jobs;
  if (result.error) return new Response(null, { status: 503 });
  const outcomes = await Promise.allSettled(
    result.data.map((j) => run(j.connection, !r.data.target)),
  );
  return Response.json({
    attempts: outcomes.length,
    completed: outcomes.filter((v) => v.status === "fulfilled").length,
  });
}
export async function health() {
  if (!stagingNango()) throw Error("Staging only");
  const count = (t: string) => db.from(t).select("*", { head: true, count: "exact" });
  const results = await Promise.all([
    count("finops_catalogue").eq("visible", true),
    count("finops_catalogue").not("config_key", "is", null),
    count("finops_catalogue").contains("capabilities", ["AUTH"]),
    count("finops_jobs").not("success", "is", null),
    count("finops_jobs").eq("recurring", true),
    count("finops_jobs").gt("failures", 0),
    count("finops_jobs").eq("recurring", true).lte("due", new Date().toISOString()),
    count("finops_rows").eq("source", "Provider").is("retired", null),
  ]);
  const labels = [
    "Published",
    "Mapped",
    "Consent enabled",
    "Successful reads · connections",
    "Monitoring enabled",
    "Read failures · connections",
    "Due reads",
    "Current provider rows",
  ];
  const flags = await db.from("feature_flags").select("key,enabled").like("key", "finops_%");
  return [
    ...results.map((r, i) => [labels[i]!, String(r.count ?? "Unavailable")]),
    ...(flags.data ?? []).map((f) => [String(f.key), f.enabled ? "QA only" : "Off"]),
  ];
}
