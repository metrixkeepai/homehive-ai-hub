import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { capabilities } from "./capabilities";
import { beginConsent } from "./consent";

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
  const [accountLifecycle, setAccountLifecycle] = useState(false),
    [deleting, setDeleting] = useState(false);
  useEffect(() => {
    let live = true;
    void capabilities().then((c) => live && setAccountLifecycle(c.accounts));
    return () => {
      live = false;
    };
  }, []);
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
            "ai_captures",
            "sera_voice_minutes",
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
                <strong>
                  {{ ai_captures: "AI captures", sera_voice_minutes: "Sera voice minutes" }[
                    a.feature
                  ] ?? a.feature}
                </strong>{" "}
                ·{" "}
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
            {accountLifecycle && (
              <>
                <h2>Account deletion</h2>
                <p>
                  Request deletion of your MatrixKeep account and saved data. Export any passports
                  you wish to keep first.
                </p>
                <button
                  disabled={deleting}
                  onClick={async () => {
                    if (!window.confirm("Request permanent deletion of your account and records?"))
                      return;
                    setDeleting(true);
                    try {
                      const { data, error } = await db.rpc(
                        "request_mobile_account_deletion" as never,
                      );
                      if (error || !data) throw Error("Could not submit your request.");
                      setErr(
                        "Deletion request received. MatrixKeep will verify your identity before closure.",
                      );
                    } catch (e) {
                      setErr((e as Error).message);
                    } finally {
                      setDeleting(false);
                    }
                  }}
                >
                  Request account deletion
                </button>
              </>
            )}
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
                const token = await vault.getItem("push-" + user);
                if (token) {
                  const { error } = await db.rpc(
                    "unregister_mobile_push" as never,
                    { p_token: token } as never,
                  );
                  if (error) {
                    setErr(
                      "Reconnect to remove this device from push delivery before signing out.",
                    );
                    return;
                  }
                  await PushNotifications.unregister().catch(() => {});
                  await vault.removeItem("push-" + user);
                }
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
    const changed = () => setRevision((n) => n + 1);
    window.addEventListener("matrixkeep-connector-updated", changed);
    return () => {
      live = false;
      window.removeEventListener("matrixkeep-connector-updated", changed);
    };
  }, [revision]);
  async function connect(provider: string) {
    try {
      const {
        data: { session },
      } = await db.auth.getSession();
      if (session) await beginConsent(provider, session.user.id);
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
  const [msg, setMsg] = useState(""),
    [available, setAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    void capabilities().then((c) => live && setAvailable(c.push));
    return () => {
      live = false;
    };
  }, []);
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
      if (!error) await vault.setItem("push-" + user, token.value);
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
        {!available && (
          <p>Push delivery is unavailable in this build. Upcoming reminders appear below.</p>
        )}
        <button
          disabled={!available}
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
