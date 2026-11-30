import { completeAuth } from "./auth-native";
import { discardAccountDrafts } from "./drafts";
import { finishConsent } from "./consent";
import { PushNotifications } from "@capacitor/push-notifications";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Session } from "@supabase/supabase-js";
import { App } from "@capacitor/app";
import { Network } from "@capacitor/network";
import {
  House,
  Layers3,
  Plus,
  History,
  Sparkles,
  Bell,
  ChevronRight,
  Package,
  FileText,
  ShieldCheck,
  ScanLine,
  Camera,
  Mic,
  FileUp,
  Menu,
  X,
  LockKeyhole,
  DoorOpen,
  Car,
  CalendarDays,
  ClipboardList,
  RefreshCw,
} from "lucide-react";
import { db, vault, verifyDevice, environment } from "./session";
import { loadEntries, type Entry } from "./data";
import { modules, records, recordLink } from "./manifest.mjs";
import { ManualEntry } from "./ManualEntry";
import { Auth } from "./Auth";
import { Capture, type Mode } from "./Capture";
import { Passport } from "./Passports";
import { Sera } from "./Sera";
import { Account, Integrations, Notifications } from "./account";
import "./style.css";
const nav = [
  ["overview", "Home", House],
  ["passports", "Passports", Layers3],
  ["add", "Add", Plus],
  ["activity", "Activity", History],
  ["sera", "Sera", Sparkles],
] as const;
const iconFor = (k: string) =>
  ({
    rooms: DoorOpen,
    vehicles: Car,
    documents: FileText,
    warranties: ShieldCheck,
    tasks: ClipboardList,
    renewals: CalendarDays,
  })[k] ?? Package;
type LinkTarget = { section: string; id: string };
function Workspace({ session, onLock }: { session: Session; onLock: () => void }) {
  const user = session.user.id;
  const [workspace, setWorkspace] = useState<string | null>(null),
    [choices, setChoices] = useState<{ id: string; name: string }[]>([]),
    [start, setStart] = useState("overview"),
    [link, setLink] = useState<LinkTarget | null>(null);
  useEffect(() => {
    let live = true;
    void db
      .from("workspaces")
      .select("id,name")
      .order("name")
      .then(({ data }) => {
        if (live) setChoices(data ?? []);
      });
    return () => {
      live = false;
    };
  }, [user]);
  useEffect(() => {
    let live = true;
    const seen = new Set<string>();
    const handle = async (raw: string) => {
      try {
        await finishConsent(raw);
      } catch {
        if (live) window.dispatchEvent(new Event("matrixkeep-connector-updated"));
      }
      const target = recordLink(raw, environment.origin);
      if (live && target) {
        const { data } = await db
          .from("home_items")
          .select("workspace_id")
          .eq("user_id", user)
          .eq("section", target.section)
          .eq("id", target.id)
          .maybeSingle();
        if (!live) return;
        if (data) setWorkspace(data.workspace_id ?? null);
        setLink(target);
        setStart("passports");
      }
    };
    const listener = App.addListener("appUrlOpen", (e) => handle(e.url));
    const pushes = PushNotifications.addListener("pushNotificationActionPerformed", (event) => {
      const id = event.notification.id,
        url = event.notification.data?.url;
      if (seen.has(id) || typeof url !== "string" || !recordLink(url, environment.origin)) return;
      seen.add(id);
      void handle(url);
    }).catch(() => null);
    void App.getLaunchUrl()
      .then((r) => r && handle(r.url))
      .catch(() => {});
    return () => {
      live = false;
      void listener.then((l) => l.remove());
      void pushes.then((l) => l?.remove());
    };
  }, [user]);
  return (
    <Board
      key={workspace ?? "personal"}
      {...{ user, workspace, choices, onLock, session, link, start }}
      switchWs={(id) => {
        setLink(null);
        setStart("overview");
        setWorkspace(id);
      }}
      clearLink={() => setLink(null)}
    />
  );
}
function Board({
  session,
  user,
  workspace,
  choices,
  switchWs,
  onLock,
  link,
  start,
  clearLink,
}: {
  session: Session;
  user: string;
  workspace: string | null;
  choices: { id: string; name: string }[];
  switchWs: (id: string | null) => void;
  onLock: () => void;
  link: LinkTarget | null;
  start: string;
  clearLink: () => void;
}) {
  const [tab, setTab] = useState(start),
    [section, setSection] = useState(""),
    [active, setActive] = useState(""),
    [menu, setMenu] = useState(false),
    [mode, setMode] = useState<Mode>("Take photo"),
    [rows, setRows] = useState<Entry[]>([]),
    [loaded, setLoaded] = useState(false),
    [version, setVersion] = useState(0),
    [error, setError] = useState(""),
    [offline, setOffline] = useState(false),
    [search, setSearch] = useState("");
  const menuRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (menu) menuRef.current?.showModal();
    else menuRef.current?.close();
  }, [menu]);
  useEffect(() => {
    let live = true;
    setError("");
    loadEntries(user, workspace).then(
      (v) => {
        if (live) {
          setRows(v);
          setLoaded(true);
        }
      },
      (e) => {
        if (live) setError(e.message);
      },
    );
    return () => {
      live = false;
    };
  }, [user, workspace, version]);
  useEffect(() => {
    let live = true;
    void Network.getStatus().then((s) => live && setOffline(!s.connected));
    const l = Network.addListener("networkStatusChange", (s) => {
      if (live) {
        setOffline(!s.connected);
        if (s.connected) setVersion((i) => i + 1);
      }
    });
    return () => {
      live = false;
      void l.then((x) => x.remove());
    };
  }, []);
  function go(t: string) {
    setTab(t);
    setActive("");
    setSection("");
    setMenu(false);
    setSearch("");
    window.scrollTo(0, 0);
  }
  function open(id: string) {
    if (rows.some((r) => r.id === id)) {
      setActive(id);
      setTab("passports");
      setMenu(false);
      window.scrollTo(0, 0);
    } else setError("This record is unavailable in the selected workspace.");
  }
  useEffect(() => {
    if (loaded && link) {
      const r = rows.find((r) => r.id === link.id && r.section === link.section);
      if (r) open(r.id);
      else setError("This link belongs to another workspace or an unavailable record.");
      clearLink();
    }
  }, [link, loaded, rows]);
  const selected = rows.find((r) => r.id === active),
    counts = (k: string) => rows.filter((r) => r.section === k).length;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const day = today.valueOf();
  const upcoming = rows
    .flatMap((row) => {
      const value = row.fields.find(([k]) =>
        /^(expiry date|renewal date|due date|next service date)$/i.test(k),
      )?.[1];
      if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return [];
      const date = new Date(value + "T00:00:00").valueOf();
      return date >= day && date <= day + 30 * 86400000 ? [{ row, value }] : [];
    })
    .sort((a, b) => a.value.localeCompare(b.value));
  function list(rs: Entry[], empty: string) {
    return rs.length ? (
      <div className="list">
        {rs.map((r) => {
          const I = iconFor(r.section);
          return (
            <button className="record" key={r.id} onClick={() => open(r.id)}>
              <span className="glyph">
                <I size={20} />
              </span>
              <span>
                <strong>{r.title}</strong>
                <small>{r.subtitle || records[r.section as keyof typeof records]}</small>
              </span>
              <ChevronRight size={16} />
            </button>
          );
        })}
      </div>
    ) : (
      <p className="empty">{loaded ? empty : "Loading records…"}</p>
    );
  }
  const reload = () => setVersion((i) => i + 1);
  useEffect(() => {
    const l = App.addListener("backButton", ({ canGoBack }) => {
      if (menu) setMenu(false);
      else if (active) setActive("");
      else if (section) setSection("");
      else if (tab !== "overview") go("overview");
      else if (canGoBack) history.back();
      else void App.minimizeApp();
    });
    return () => {
      void l.then((h) => h.remove());
    };
  }, [menu, active, section, tab]);
  return (
    <>
      <header className="bar">
        <button aria-label="Open workspace menu" onClick={() => setMenu(true)}>
          <Menu size={22} />
        </button>
        <label className="workspace">
          <span>Workspace</span>
          <select
            aria-label="Active workspace"
            value={workspace ?? ""}
            onChange={(e) => switchWs(e.target.value || null)}
          >
            <option value="">Personal workspace</option>
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <button aria-label="Notifications" onClick={() => go("notifications")}>
          <Bell size={20} />
        </button>
        <button className="avatar" aria-label="My profile" onClick={() => go("profile")}>
          {(session.user.email ?? "M")[0].toUpperCase()}
        </button>
      </header>
      {offline && (
        <aside role="status">
          Offline · Your open draft stays on this screen. Reconnect to save.
        </aside>
      )}
      {error && (
        <aside role="alert">
          {error}{" "}
          <button onClick={reload}>
            <RefreshCw size={16} /> Retry
          </button>
        </aside>
      )}
      <main>
        {tab === "overview" && (
          <section className="page">
            <p className="kicker">Overview</p>
            <h1>Your workspace</h1>
            <div className="snapshot">
              <div className="snap-top">
                <House />
                <span>Passport snapshot</span>
              </div>
              <div className="big-number">{loaded ? rows.length : "…"}</div>
              <p>Saved records</p>
              <div className="metrics">
                {[
                  ["assets", "Items"],
                  ["documents", "Documents"],
                  ["warranties", "Warranties"],
                ].map(([k, l]) => (
                  <button
                    key={k}
                    onClick={() => {
                      go("passports");
                      setSection(k);
                    }}
                  >
                    <strong>{loaded ? counts(k) : "…"}</strong>
                    {l}
                  </button>
                ))}
              </div>
            </div>
            <div className="section-head">
              <h2>Today for you</h2>
              <span className="count">{upcoming.length}</span>
            </div>
            {upcoming.length ? (
              list(
                upcoming.slice(0, 3).map((v) => v.row),
                "",
              )
            ) : (
              <p className="empty">
                {loaded ? "No deadlines in the next 30 days." : "Checking dates…"}
              </p>
            )}
            <h2>Quick actions</h2>
            <div className="quick">
              {(
                [
                  ["Add anything", Plus, "Take photo"],
                  ["Scan receipt", ScanLine, "Scan receipt"],
                  ["Take photo", Camera, "Take photo"],
                  ["Speak", Mic, "Speak"],
                  ["Document", FileUp, "Upload document"],
                  ["Ask Sera", Sparkles, "sera"],
                ] as const
              ).map(([label, I, m]) => (
                <button
                  key={label}
                  onClick={() => {
                    if (m === "sera") go("sera");
                    else {
                      setMode(m);
                      go("add");
                    }
                  }}
                >
                  <I size={21} />
                  {label}
                </button>
              ))}
            </div>
            <h2>Recent records</h2>
            {list(rows.slice(0, 5), "Your saved records will appear here.")}
          </section>
        )}
        {tab === "passports" &&
          (selected ? (
            <Passport
              key={selected.id}
              entry={selected}
              rows={rows}
              user={user}
              ws={workspace}
              onSaved={reload}
              onBack={() => setActive("")}
            />
          ) : (
            <section className="page">
              <p className="kicker">Your records</p>
              <h1>{section ? records[section as keyof typeof records] : "Passports"}</h1>
              <label>
                Search records
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search by name"
                />
              </label>
              <label>
                Section
                <select value={section} onChange={(e) => setSection(e.target.value)}>
                  <option value="">All records</option>
                  {Object.entries(records).map(([k, n]) => (
                    <option key={k} value={k}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              {list(
                rows.filter(
                  (r) =>
                    (!section || r.section === section) &&
                    r.title.toLowerCase().includes(search.toLowerCase()),
                ),
                "No matching records.",
              )}
              <button onClick={() => setTab("create")}>
                <Plus /> Create a record
              </button>
            </section>
          ))}
        {tab === "create" && (
          <ManualEntry
            initial={section}
            rows={rows}
            user={user}
            ws={workspace}
            cancel={() => go("passports")}
            done={() => {
              reload();
              go("passports");
            }}
          />
        )}
        {tab === "add" && (
          <Capture
            initial={mode}
            user={user}
            ws={workspace}
            onSaved={() => {
              reload();
              go("passports");
            }}
          />
        )}
        {tab === "activity" && (
          <section className="page">
            <p className="kicker">Workspace history</p>
            <h1>Activity</h1>
            {list(rows, "No saved activity yet.")}
          </section>
        )}
        {tab === "sera" && <Sera ws={workspace} open={open} />}
        {(tab === "profile" || tab === "plan") && (
          <Account key={tab} session={session} plan={tab === "plan"} onLock={onLock} />
        )}
        {tab === "integrations" && <Integrations />}
        {tab === "notifications" && <Notifications user={user} due={upcoming} open={open} />}
      </main>
      <nav className="tabs" aria-label="Primary navigation">
        {nav.map(([key, label, I]) => (
          <button key={key} aria-current={tab === key ? "page" : undefined} onClick={() => go(key)}>
            <span className={key === "add" ? "add-tab" : ""}>
              <I size={21} />
            </span>
            {label}
          </button>
        ))}
      </nav>
      <dialog ref={menuRef} onCancel={() => setMenu(false)} onClose={() => setMenu(false)}>
        <div className="section-head">
          <h2>Workspace menu</h2>
          <button aria-label="Close menu" onClick={() => setMenu(false)}>
            <X />
          </button>
        </div>
        {Object.entries(records).map(([k, v]) => (
          <button
            key={k}
            onClick={() => {
              go("passports");
              setSection(k);
            }}
          >
            {v}
            <ChevronRight size={15} />
          </button>
        ))}
        {[
          ["integrations", "Connected apps"],
          ["plan", "Plan and usage"],
          ["notifications", "Notifications"],
          ["profile", "My profile"],
        ]
          .filter(([k]) => modules.includes(k))
          .map(([k, v]) => (
            <button key={k} onClick={() => go(k)}>
              {v}
              <ChevronRight size={15} />
            </button>
          ))}
      </dialog>
    </>
  );
}
function Root() {
  const [session, setSession] = useState<Session | null>(null),
    [ready, setReady] = useState(false),
    [locked, setLocked] = useState(true),
    [reset, setReset] = useState(false),
    [err, setErr] = useState("");
  const background = useRef(0),
    authEpoch = useRef(0),
    current = useRef("");
  const [unlocking, setUnlocking] = useState(false);
  useEffect(() => {
    let live = true;
    async function change(s: Session | null) {
      const n = ++authEpoch.current;
      const id = s?.user.id ?? "";
      const same = id === current.current;
      current.current = id;
      if (!same) {
        setLocked(true);
        setSession(null);
      }
      try {
        const required = id ? await vault.getItem("lock-" + id) : null;
        if (!live || n !== authEpoch.current) return;
        setSession(s);
        if (!same || !id) setLocked(required === "on");
        setReady(true);
      } catch {
        if (live) {
          setErr("Secure session storage is unavailable.");
          setReady(true);
        }
      }
    }
    const { data } = db.auth.onAuthStateChange((event, s) => {
      if (event === "SIGNED_OUT" && current.current)
        void discardAccountDrafts(current.current).catch(() => {});
      if (event === "PASSWORD_RECOVERY") setReset(true);
      void change(s);
    });
    const listener = App.addListener("appStateChange", async ({ isActive }) => {
      if (!isActive) {
        background.current = Date.now();
        db.auth.stopAutoRefresh();
        return;
      }
      db.auth.startAutoRefresh();
      if (
        background.current &&
        Date.now() - background.current > 30000 &&
        current.current &&
        (await vault.getItem("lock-" + current.current)) === "on"
      )
        setLocked(true);
    });
    async function authLink(raw: string) {
      try {
        if ((await completeAuth(raw)) === "reset") setReset(true);
      } catch {
        setErr("This reset link expired. Request a new link.");
      }
    }
    const links = App.addListener("appUrlOpen", ({ url }) => authLink(url));
    void App.getLaunchUrl()
      .then((x) => x && authLink(x.url))
      .catch(() => {});
    return () => {
      live = false;
      data.subscription.unsubscribe();
      void listener.then((x) => x.remove());
      void links.then((x) => x.remove());
    };
  }, []);
  if (!ready)
    return (
      <p className="auth" role="status">
        Opening MatrixKeep…
      </p>
    );
  if (!session || reset)
    return (
      <>
        <Auth recovery={!!session && reset} onDone={() => setReset(false)} />
        {err && <p role="alert">{err}</p>}
      </>
    );
  if (locked)
    return (
      <main className="auth">
        <LockKeyhole />
        <h1>Unlock MatrixKeep</h1>
        <button
          className="primary"
          disabled={unlocking}
          onClick={async () => {
            setUnlocking(true);
            try {
              await verifyDevice();
              setLocked(false);
              setErr("");
            } catch (e) {
              setErr((e as Error).message);
            } finally {
              setUnlocking(false);
            }
          }}
        >
          Use device unlock
        </button>
        <button onClick={() => db.auth.signOut({ scope: "local" })}>Sign in again</button>
        {err && <p role="alert">{err}</p>}
      </main>
    );
  return <Workspace key={session.user.id} session={session} onLock={() => setLocked(true)} />;
}
createRoot(document.getElementById("root")!).render(<Root />);
