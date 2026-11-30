import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import { db, vault, verifyDevice, environment } from "./session";
import { invoke } from "./transport";
import type { Entry } from "./data";
const providers = [
  ["google_mail", "Gmail"],
  ["google_drive", "Google Drive"],
  ["google_calendar", "Google Calendar"],
  ["outlook", "Outlook"],
  ["onedrive", "OneDrive"],
] as const;
export function Account({
  session,
  plan,
  onLock,
}: {
  session: Session;
  plan: boolean;
  onLock: () => void;
}) {
  const user = session.user.id;
  const [name, setName] = useState(""),
    [level, setLevel] = useState(""),
    [renewal, setRenewal] = useState(""),
    [allow, setAllow] = useState<
      { feature: string; enabled: boolean; used: number; monthly_limit: number | null }[]
    >([]),
    [err, setErr] = useState(""),
    [locked, setLocked] = useState(false);
  useEffect(() => {
    let live = true;
    async function read() {
      const [p, a, s, lock] = await Promise.all([
        db.from("profiles").select("display_name,plan").eq("id", user).single(),
        db.rpc("my_ai_allowances"),
        db
          .from("subscriptions")
          .select("status,current_period_end")
          .eq("user_id", user)
          .eq("environment", environment.env === "staging" ? "sandbox" : "live")
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
        vault.getItem("lock-" + user),
      ]);
      if (!live) return;
      if (p.error || a.error || s.error) setErr("Some account details could not be loaded.");
      setName(p.data?.display_name ?? "");
      setLevel(p.data?.plan ?? "");
      setAllow(
        (a.data ?? []).filter((x) =>
          [
            "capture",
            "speech",
            "sera",
            "voice",
            "photos",
            "documents",
            "receipts",
            "sera_voice",
          ].includes(x.feature),
        ),
      );
      setRenewal(
        s.data
          ? [s.data.status, s.data.current_period_end?.slice(0, 10)].filter(Boolean).join(" · ")
          : "",
      );
      setLocked(lock === "on");
    }
    void read().catch(() => live && setErr("Could not load account details."));
    return () => {
      live = false;
    };
  }, [user]);
  return (
    <section className="page">
      <p className="kicker">Account</p>
      <h1>{plan ? "Plan and usage" : "My profile"}</h1>
      <div className="panel">
        {plan ? (
          <>
            <h2>{level || "Current plan"}</h2>
            {renewal && <p>Renewal status · {renewal}</p>}
            {allow.map((a) => (
              <p key={a.feature}>
                <strong>{a.feature}</strong> ·{" "}
                {a.enabled
                  ? a.used + " used" + (a.monthly_limit === null ? "" : " of " + a.monthly_limit)
                  : "Unavailable"}
              </p>
            ))}
          </>
        ) : (
          <>
            <label>
              Display name
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <p>{session.user.email}</p>
            <button
              onClick={async () => {
                const r = await db
                  .from("profiles")
                  .update({ display_name: name.trim().slice(0, 120) })
                  .eq("id", user);
                setErr(r.error ? "Could not save profile." : "Profile saved.");
              }}
            >
              Save name
            </button>
            <h2>Device access</h2>
            <button
              onClick={async () => {
                try {
                  await verifyDevice();
                  await vault.setItem("lock-" + user, locked ? "off" : "on");
                  setLocked(!locked);
                  if (!locked) onLock();
                } catch (e) {
                  setErr((e as Error).message);
                }
              }}
            >
              {locked ? "Turn off device unlock" : "Enable device unlock"}
            </button>
            <button
              onClick={async () => {
                await vault.removeItem("oauth-" + user);
                await db.auth.signOut({ scope: "local" });
              }}
            >
              Sign out
            </button>
          </>
        )}
      </div>
      {err && <p role="status">{err}</p>}
    </section>
  );
}
type ProviderState = { entitled: boolean; connected: boolean; configured: boolean };
export function Integrations() {
  const [status, setStatus] = useState<Record<string, ProviderState>>({}),
    [msg, setMsg] = useState(""),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    async function read() {
      const [google, ms] = await Promise.all([
        invoke<Record<string, ProviderState>>("getGoogleStatus"),
        invoke<{
          eligible: Record<string, boolean>;
          configured: boolean;
          connections: { connector_id: string }[];
        }>("msStatus"),
      ]);
      if (live)
        setStatus({
          ...google,
          ...Object.fromEntries(
            ["onedrive", "outlook"].map((k) => [
              k,
              {
                entitled: ms.eligible[k],
                configured: ms.configured,
                connected: ms.connections.some((c) => c.connector_id === k),
              },
            ]),
          ),
        });
    }
    void read().catch((e) => live && setMsg(e.message));
    async function handle(url: string) {
      try {
        const u = new URL(url),
          {
            data: { session },
          } = await db.auth.getSession();
        if (
          !session ||
          u.origin !== environment.origin ||
          u.username ||
          u.password ||
          u.hash ||
          !["/api/oauth/google/return", "/api/oauth/microsoft/return"].includes(u.pathname)
        )
          return;
        const key = "oauth-" + session.user.id,
          raw = await vault.getItem(key);
        if (!raw) return;
        const p = JSON.parse(raw);
        const isGoogle = p.provider.startsWith("google_");
        if (
          Date.now() > p.expires ||
          u.searchParams.get("state") !== p.state ||
          u.pathname !== "/api/oauth/" + (isGoogle ? "google" : "microsoft") + "/return"
        )
          return;
        await vault.removeItem(key);
        await Browser.close().catch(() => {});
        const code = u.searchParams.get("code");
        if (!code) throw Error("Connection cancelled.");
        await invoke(isGoogle ? "completeGoogleConnect" : "msFinish", {
          [isGoogle ? "connector" : "provider"]: p.provider,
          state: p.state,
          code,
        });
        if (live) setRevision((v) => v + 1);
      } catch (e) {
        if (live) setMsg((e as Error).message);
      }
    }
    const l = App.addListener("appUrlOpen", (e) => handle(e.url));
    void App.getLaunchUrl().then((x) => x && handle(x.url));
    return () => {
      live = false;
      void l.then((x) => x.remove());
    };
  }, [revision]);
  async function connect(provider: string) {
    try {
      const {
        data: { session },
      } = await db.auth.getSession();
      if (!session) return;
      const google = provider.startsWith("google_");
      const opts = google
        ? { connector: provider, origin: environment.origin }
        : { provider, origin: environment.origin };
      const result = await invoke<{ authorizationUrl: string; state: string } | string>(
        google ? "startGoogleConnect" : "msStart",
        opts,
      );
      const u = new URL(typeof result === "string" ? result : result.authorizationUrl);
      if (
        u.protocol !== "https:" ||
        u.hostname !== (google ? "accounts.google.com" : "login.microsoftonline.com") ||
        u.username ||
        u.password
      )
        throw Error("Unrecognised consent address.");
      const state = u.searchParams.get("state");
      if (!state || state.length < 32) throw Error("Invalid consent state.");
      await vault.setItem(
        "oauth-" + session.user.id,
        JSON.stringify({ provider, state, expires: Date.now() + 600000 }),
      );
      await Browser.open({ url: u.href });
    } catch (e) {
      setMsg((e as Error).message);
    }
  }
  return (
    <section className="page">
      <p className="kicker">Workspace</p>
      <h1>Connected apps</h1>
      {providers.map(([k, label]) => (
        <div className="panel" key={k}>
          <h2>{label}</h2>
          <p>
            {!status[k]
              ? "Checking availability…"
              : status[k].connected
                ? "Connected"
                : status[k].entitled
                  ? "Included in your plan"
                  : "Unavailable on your plan"}
          </p>
          <button
            disabled={!status[k]?.entitled || !status[k]?.configured}
            onClick={() => connect(k)}
          >
            {status[k]?.connected ? "Reconnect" : "Connect"}
          </button>
        </div>
      ))}
      {msg && <p role="alert">{msg}</p>}
    </section>
  );
}
export function Notifications({
  user,
  due,
  open,
}: {
  user: string;
  due: { row: Entry; value: string }[];
  open: (id: string) => void;
}) {
  const [msg, setMsg] = useState("");
  useEffect(() => {
    let live = true;
    const a = PushNotifications.addListener("registration", async (token) => {
      const {
        data: { session },
      } = await db.auth.getSession();
      if (!live || session?.user.id !== user) return;
      const { error } = await db.rpc(
        "register_mobile_push" as never,
        {
          p_platform: Capacitor.getPlatform(),
          p_token: token.value,
          p_environment: environment.env,
        } as never,
      );
      if (live)
        setMsg(
          error
            ? "Device registration is unavailable. Reminders remain visible here."
            : "Push reminders enabled on this device.",
        );
    });
    const e = PushNotifications.addListener("registrationError", () => {
      if (live) setMsg("Push registration failed. Check notification settings and retry.");
    });
    return () => {
      live = false;
      void a.then((x) => x.remove());
      void e.then((x) => x.remove());
    };
  }, [user]);
  return (
    <section className="page">
      <p className="kicker">Activity</p>
      <h1>Notifications</h1>
      <div className="panel">
        <h2>Device reminders</h2>
        <button
          onClick={async () => {
            try {
              const p = await PushNotifications.requestPermissions();
              if (p.receive !== "granted") throw Error("Allow notifications in device settings.");
              await PushNotifications.register();
            } catch (e) {
              setMsg((e as Error).message);
            }
          }}
        >
          Enable push reminders
        </button>
        {msg && <p role="status">{msg}</p>}
      </div>
      <h2>Upcoming attention</h2>
      {due.map(({ row, value }) => (
        <button key={row.id} onClick={() => open(row.id)}>
          {row.title} · {value}
        </button>
      ))}
      {!due.length && <p className="empty">No deadlines in the next 30 days.</p>}
    </section>
  );
}
