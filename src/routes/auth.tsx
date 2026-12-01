import {
  onboardingPassword,
  acceptMembership,
  resolveMembershipLink,
} from "@/lib/membership.functions";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { isGoogleAuthEnabled, supabase } from "@/integrations/supabase/client";
import { Logo } from "@/components/hv/Logo";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ArrowLeft,
  ArrowRight,
  Home,
  Eye,
  EyeOff,
  ShieldCheck,
  BriefcaseBusiness,
} from "lucide-react";
import authHome from "@/assets/auth-home.jpg";
import { COUNTRIES } from "@/lib/countries";

const authSelectTrigger =
  "h-auto w-full rounded-xl border border-input bg-background px-4 py-2.5 text-sm shadow-none focus:ring-2 focus:ring-ring data-[placeholder]:text-muted-foreground";
const authSelectContent =
  "max-h-56 rounded-xl border border-border bg-card p-1 text-card-foreground shadow-lg";
const authSelectItem =
  "cursor-pointer rounded-lg py-2 pl-3 pr-8 text-sm focus:bg-primary/10 focus:text-primary data-[state=checked]:bg-primary/10 data-[state=checked]:text-primary";

function AuthSelect({
  value,
  onValueChange,
  placeholder,
  options,
  "aria-label": ariaLabel,
}: {
  value: string;
  onValueChange: (value: string) => void;
  placeholder: string;
  options: string[];
  "aria-label"?: string;
}) {
  return (
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger aria-label={ariaLabel ?? placeholder} className={authSelectTrigger}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent
        side="bottom"
        position="popper"
        avoidCollisions={false}
        className={authSelectContent}
      >
        {options.map((option) => (
          <SelectItem key={option} value={option} className={authSelectItem}>
            {option}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in — MatrixKeep AI" },
      { name: "description", content: "Sign in or create your MatrixKeep AI account." },
      { property: "og:title", content: "Sign in — MatrixKeep AI" },
      { property: "og:description", content: "Sign in or create your MatrixKeep AI account." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: AuthPage,
});

const schema = z.object({
  email: z.string().trim().email("Enter a valid email").max(255),
  password: z.string().min(8, "Password must be at least 8 characters").max(72),
});

function AuthPage() {
  const navigate = useNavigate();
  const [inviteSession, setInviteSession] = useState(false);
  const [inviteError, setInviteError] = useState("");
  const [inviteReady, setInviteReady] = useState(false);
  const [reference, setReference] = useState<string | null>(null);
  const attempt = useRef("");
  useEffect(() => {
    let active = true;
    const url = new URL(window.location.href);
    const token =
      new URLSearchParams(url.hash.slice(1)).get("membership") ||
      (url.searchParams.get("membership") === "1"
        ? sessionStorage.getItem("membership-invitation")
        : null);
    async function initialise() {
      let ref = url.searchParams.get("membership");
      if (token) {
        const invitation = await resolveMembershipLink({ data: { token } });
        if (!active) return;
        ref = invitation.reference;
        if (invitation.email) setEmail(invitation.email);
        url.searchParams.set("membership", ref ?? "invalid");
        url.hash = "";
        window.history.replaceState(null, "", url.pathname + url.search);
        sessionStorage.removeItem("membership-invitation");
      }
      if (
        (ref && !/^[0-9a-f-]{36}$/i.test(ref)) ||
        (!ref && (token || url.searchParams.has("membership")))
      ) {
        setInviteSession(true);
        setInviteError("This invitation is no longer valid.");
      } else setReference(ref);
      setInviteReady(true);
    }
    void initialise().catch(() => {
      if (active) {
        setInviteSession(true);
        setInviteError("The invitation could not be checked. Reopen the email to retry.");
      }
    });
    return () => {
      active = false;
    };
  }, []);
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [changing, setChanging] = useState(false);
  const [replacement, setReplacement] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"individual" | "business">("individual");
  const [org, setOrg] = useState("");
  const [btype, setBtype] = useState("");
  const [industry, setIndustry] = useState("");
  const [size, setSize] = useState("");
  const [country, setCountry] = useState("United Kingdom");
  const [voucher, setVoucher] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [checkingSession, setCheckingSession] = useState(false);

  useEffect(() => {
    let active = true;
    isGoogleAuthEnabled()
      .then((enabled) => {
        if (active) setGoogleEnabled(enabled);
      })
      .catch(() => {
        if (active) setGoogleEnabled(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!inviteReady) return;
    let active = true;
    async function goToWorkspace(userId: string) {
      if (!reference) {
        if (!new URLSearchParams(location.search).has("membership"))
          void navigate({ to: "/app", replace: true });
        return;
      }
      setInviteSession(true);
      const key = userId + reference;
      if (attempt.current === key) return;
      attempt.current = key;
      try {
        const result = await acceptMembership({ data: { reference } });
        if (!active) return;
        if (result.id && (result.state === "joined" || result.state === "already_joined")) {
          localStorage.setItem("hv-ws", "member-" + result.id);
          if (result.state === "already_joined") {
            setInviteError("You have already joined this workspace.");
            return;
          }
          window.location.replace("/app");
        } else {
          setInviteError(
            result.state === "wrong_account"
              ? "This invitation was sent to another email address."
              : result.state === "expired"
                ? "This invitation has expired. Ask the workspace owner to resend it."
                : "This invitation is no longer valid.",
          );
        }
      } catch (e) {
        if (active)
          setInviteError(
            e instanceof Error
              ? e.message
              : "The invitation could not be accepted. Please try again.",
          );
      }
    }
    (async () => {
      const params = new URLSearchParams(window.location.search);
      const code = params.get("code");
      if (code) {
        setCheckingSession(true);
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        if (!active) return;
        if (error && !(await supabase.auth.getSession()).data.session)
          toast.error("Please sign in to continue.");
      }
      const { data } = await supabase.auth.getSession();
      if (!active) return;
      if (data.session) {
        void goToWorkspace(data.session.user.id);
        return;
      }
    })()
      .catch(() => {
        if (active) toast.error("Could not check your previous session. Please sign in again.");
      })
      .finally(() => {
        if (active) setCheckingSession(false);
      });
    const { data } = supabase.auth.onAuthStateChange((_e, s) => {
      if (s)
        setTimeout(() => {
          if (active) void goToWorkspace(s.user.id);
        }, 0);
    });
    return () => {
      active = false;
      attempt.current = "";
      data.subscription.unsubscribe();
    };
  }, [navigate, reference, inviteReady]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const p = schema.safeParse({ email, password });
    if (!p.success) {
      toast.error(p.error.issues[0]?.message);
      return;
    }
    if (mode === "up" && kind !== "individual" && !org.trim()) {
      toast.error("Please enter your organisation name");
      return;
    }
    setBusy(true);
    if (mode === "up") {
      if (voucher.trim()) localStorage.setItem("hv-voucher", voucher.trim().slice(0, 40));
      const b = kind !== "individual";
      const { error } = await supabase.auth.signUp({
        ...p.data,
        options: {
          emailRedirectTo:
            window.location.origin +
            (reference ? "/auth?membership=" + encodeURIComponent(reference) : "/app/plans"),
          data: {
            full_name: name.trim().slice(0, 100),
            account_type: kind,
            org_name: b ? org.trim().slice(0, 200) : undefined,
            business_type: b ? btype : undefined,
            sector: b ? industry : undefined,
            org_size: b ? size : undefined,
            country: b && country ? country : undefined,
          },
        },
      });
      if (error) toast.error(error.message);
      else setSent(true);
    } else {
      try {
        if (reference) {
          if (changing && (replacement !== confirmation || !replacement))
            throw Error("Enter the same new password twice.");
          const state = await onboardingPassword({
            data: { reference, ...p.data, ...(changing ? { replacement } : {}) },
          });
          if (state === "change") {
            setChanging(true);
            return;
          }
          if (changing && state !== "changed")
            throw Error("Reopen the latest invitation and sign in again.");
        }
        const { error } = await supabase.auth.signInWithPassword({
          ...p.data,
          password: changing ? replacement : p.data.password,
        });
        if (error) toast.error(error.message);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Sign-in failed.");
      } finally {
        setBusy(false);
      }
    }
    setBusy(false);
  };

  const google = async () => {
    if (!googleEnabled) return;
    const r = await supabase.auth.signInWithOAuth({
      provider: "google",
      // Land on the app shell so a successful SSO never paints the login form.
      options: {
        redirectTo:
          window.location.origin +
          (reference ? "/auth?membership=" + encodeURIComponent(reference) : "/app"),
      },
    });
    if (r.error) toast.error(r.error.message ?? "Google sign-in failed");
  };

  if (changing && !inviteSession)
    return (
      <main className="mx-auto max-w-md space-y-5 px-6 py-16">
        <Logo />
        <h1 className="font-display text-3xl">Create your password</h1>
        <form onSubmit={submit} className="grid gap-4">
          <label>
            New password
            <input
              required
              minLength={8}
              maxLength={72}
              type="password"
              autoComplete="new-password"
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
              className="block w-full rounded-xl border p-2"
            />
          </label>
          <label>
            Confirm password
            <input
              required
              type="password"
              autoComplete="new-password"
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
              className="block w-full rounded-xl border p-2"
            />
          </label>
          <Button disabled={busy}>Save password &amp; continue</Button>
        </form>
        <Toaster />
      </main>
    );

  if (inviteSession)
    return (
      <main className="mx-auto max-w-md space-y-5 px-6 py-16">
        <Logo />
        <h1 className="font-display text-3xl">Join your shared workspace</h1>
        <p>Your workspace owner provides the subscription.</p>
        {inviteError && <p role="alert">{inviteError}</p>}
        {!inviteError && <p role="status">Joining your workspace…</p>}
        {inviteError === "You have already joined this workspace." && (
          <Button onClick={() => window.location.replace("/app")}>Open workspace</Button>
        )}
        <Button
          variant="outline"
          onClick={async () => {
            await supabase.auth.signOut();
            attempt.current = "";
            setInviteSession(false);
            setInviteError("");
          }}
        >
          Use another login
        </Button>
      </main>
    );
  if (!inviteReady || checkingSession) {
    return (
      <div className="auth-experience flex min-h-screen items-center justify-center bg-background px-6">
        <div className="text-center">
          <Logo />
          <p className="mt-6 text-sm text-muted-foreground">Signing you in…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-experience min-h-screen bg-background">
      <header className="flex items-center justify-between border-b bg-card px-6 py-5 md:px-10">
        <Logo />
        <Button asChild variant="ghost">
          <Link to="/">
            <ArrowLeft />
            Back to website
          </Link>
        </Button>
      </header>
      <main className="grid min-h-[calc(100vh-81px)] lg:grid-cols-[0.95fr_1.05fr]">
        <section className="relative hidden overflow-hidden lg:block">
          <img
            src={authHome}
            width={1536}
            height={1024}
            alt="A sunlit home with carefully kept belongings"
            className="absolute inset-0 h-full w-full object-cover"
          />
          <div className="auth-image-shade absolute inset-0" />
          <div className="relative flex h-full flex-col justify-end p-12 text-midnight-foreground">
            <p className="text-sm uppercase tracking-wider">MatrixKeep</p>
            <h2 className="mt-4 max-w-lg font-display text-5xl leading-tight">
              Keep what matters.
              <br />
              Know what’s next.
            </h2>
            <p className="mt-5 max-w-md text-lg text-midnight-foreground/85">
              One place for everything you own, operate and need to remember.
            </p>
            <div className="mt-8 flex items-center gap-2 border-t border-midnight-foreground/25 pt-6 text-sm">
              <ShieldCheck className="h-5 w-5" />
              Your records. Your workspace.
            </div>
          </div>
        </section>
        <section className="flex items-center justify-center px-5 py-10 md:px-12">
          <div className="w-full max-w-lg animate-rise">
            {sent ? (
              <div className="mt-8 space-y-3">
                <h1 className="font-display text-3xl">Check your email</h1>
                <p className="text-sm text-muted-foreground">
                  We sent a confirmation link to {email}. Click it to open your MatrixKeep.
                </p>
              </div>
            ) : (
              <>
                <h1 className="font-display text-4xl">
                  {mode === "in" ? "Welcome back" : "Create your MatrixKeep"}
                </h1>
                <p className="mt-3 text-sm text-muted-foreground">
                  {mode === "in"
                    ? "Your home and business, right where you left them."
                    : "Start a new chapter for your home or organisation."}
                </p>
                <div className="mt-6 grid grid-cols-2 border-b">
                  <Button
                    variant="ghost"
                    onClick={() => setMode("in")}
                    className={`rounded-none border-b-2 ${mode === "in" ? "border-primary text-primary" : "border-transparent text-muted-foreground"}`}
                  >
                    Sign in
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => setMode("up")}
                    className={`rounded-none border-b-2 ${mode === "up" ? "border-primary text-primary" : "border-transparent text-muted-foreground"}`}
                  >
                    Create account
                  </Button>
                </div>
                {googleEnabled && mode === "in" && (
                  <>
                    <Button variant="outline" onClick={google} className="mt-6 h-11 w-full">
                      <span aria-hidden="true" className="text-lg font-bold">
                        G
                      </span>
                      Continue with Google
                    </Button>
                    <div className="my-5 flex items-center gap-4 text-xs text-muted-foreground">
                      <span className="h-px flex-1 bg-border" />
                      or with email
                      <span className="h-px flex-1 bg-border" />
                    </div>
                  </>
                )}
                <form
                  ref={(form) => {
                    if (form) form.dataset["interactive"] = "true";
                  }}
                  onSubmit={submit}
                  className={`space-y-3 ${mode === "up" || !googleEnabled ? "mt-6" : ""}`}
                >
                  {mode === "up" && (
                    <div className="grid grid-cols-2 gap-2">
                      {(["individual", "business"] as const).map((k) => (
                        <Button
                          type="button"
                          variant="outline"
                          key={k}
                          onClick={() => setKind(k)}
                          aria-pressed={kind === k}
                          className={`h-20 flex-col gap-2 px-2 text-xs ${kind === k ? "border-primary bg-primary/5 text-primary" : ""}`}
                        >
                          {k === "individual" ? <Home /> : <BriefcaseBusiness />}
                          {k === "individual" ? "Individual" : "Business"}
                        </Button>
                      ))}
                    </div>
                  )}
                  {mode === "up" && kind !== "individual" && (
                    <div className="grid grid-cols-2 gap-2">
                      <AuthSelect
                        value={btype}
                        onValueChange={setBtype}
                        placeholder="Business type"
                        options={[
                          "Sole trader",
                          "Partnership",
                          "Limited company",
                          "Charity",
                          "Public sector",
                          "Franchise",
                        ]}
                      />
                      <AuthSelect
                        value={industry}
                        onValueChange={setIndustry}
                        placeholder="Industry"
                        options={[
                          "Retail",
                          "Restaurant & hospitality",
                          "Office & professional services",
                          "School & education",
                          "Clinic & healthcare",
                          "Garage & automotive",
                          "Construction",
                          "Property management",
                          "Warehouse & logistics",
                          "Manufacturing",
                          "Technology",
                          "Charity",
                          "Other",
                        ]}
                      />
                      <AuthSelect
                        value={size}
                        onValueChange={setSize}
                        placeholder="Organisation size"
                        options={["1–9", "10–49", "50–249", "250–999", "1,000+"]}
                      />
                      <AuthSelect
                        value={country}
                        onValueChange={setCountry}
                        placeholder="Country"
                        aria-label="Country"
                        options={COUNTRIES}
                      />
                    </div>
                  )}
                  {mode === "up" && kind !== "individual" && (
                    <input
                      value={org}
                      onChange={(e) => setOrg(e.target.value)}
                      placeholder="Organisation name"
                      maxLength={200}
                      className="w-full rounded-xl border bg-background px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-ring"
                    />
                  )}
                  {mode === "up" && (
                    <input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Your name"
                      className="w-full rounded-xl border bg-background px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-ring"
                    />
                  )}
                  <label className="block text-sm font-medium">
                    Email
                    <input
                      aria-label="Email"
                      required
                      autoComplete="email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="mt-1 w-full rounded-md border bg-card px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-ring"
                    />
                  </label>
                  <label className="block text-sm font-medium">
                    Password
                    <div className="relative mt-1">
                      <input
                        aria-label="Password"
                        required
                        autoComplete={mode === "in" ? "current-password" : "new-password"}
                        type={showPassword ? "text" : "password"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={mode === "up" ? "At least 8 characters" : "Your password"}
                        className="w-full rounded-md border bg-card px-4 py-2.5 pr-12 text-sm outline-none focus:ring-2 focus:ring-ring"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="absolute right-1 top-0.5"
                        aria-label={showPassword ? "Hide password" : "Show password"}
                        onClick={() => setShowPassword(!showPassword)}
                      >
                        {showPassword ? <EyeOff /> : <Eye />}
                      </Button>
                    </div>
                  </label>
                  {mode === "in" && (
                    <div className="text-right">
                      <a href="/reset-password" className="text-xs text-primary hover:underline">
                        Forgot password?
                      </a>
                    </div>
                  )}
                  {mode === "up" && (
                    <input
                      value={voucher}
                      onChange={(e) => setVoucher(e.target.value)}
                      placeholder="Voucher code (optional)"
                      maxLength={40}
                      className="w-full rounded-xl border bg-background px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-ring uppercase"
                    />
                  )}
                  <Button disabled={busy} className="h-11 w-full">
                    {busy ? "Please wait…" : mode === "in" ? "Sign in" : "Create account"}
                    <ArrowRight />
                  </Button>
                </form>
                <Button
                  variant="ghost"
                  onClick={() => setMode(mode === "in" ? "up" : "in")}
                  className="mt-5 w-full text-sm text-muted-foreground"
                >
                  {mode === "in"
                    ? "New here? Create an account"
                    : "Already have an account? Sign in"}
                </Button>
              </>
            )}
          </div>
        </section>
      </main>
      <Toaster />
    </div>
  );
}
