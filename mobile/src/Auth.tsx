import { capabilities } from "./capabilities";
import { markAuth, authOrigin, googleLogin } from "./auth-native";
import { useState, useEffect } from "react";
import { db } from "./session";
import brand from "../assets/icon.svg?url";
import { LockKeyhole } from "lucide-react";
export function Auth({ recovery = false, onDone }: { recovery?: boolean; onDone?: () => void }) {
  const [mode, setMode] = useState<"login" | "reset" | "signup">("login"),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [accounts, setAccounts] = useState(false);
  useEffect(() => {
    let live = true;
    void capabilities().then((c) => live && setAccounts(c.accounts));
    return () => {
      live = false;
    };
  }, []);
  return (
    <main className="auth">
      <img className="brand-mark" src={brand} alt="" width="54" height="54" />
      <p className="wordmark">MatrixKeep</p>
      <h1>
        {recovery
          ? "Set a new password"
          : mode === "login"
            ? "Open your workspace"
            : mode === "signup"
              ? "Create your account"
              : "Reset your password"}
      </h1>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            if (!recovery && mode !== "login")
              await markAuth(mode === "reset" ? "reset" : "verify");
            const r = recovery
              ? await db.auth.updateUser({ password })
              : mode === "login"
                ? await db.auth.signInWithPassword({ email: email.trim(), password })
                : mode === "signup" && accounts
                  ? await db.auth.signUp({
                      email: email.trim(),
                      password,
                      options: {
                        emailRedirectTo: authOrigin("verify"),
                        data: { account_type: "individual" },
                      },
                    })
                  : await db.auth.resetPasswordForEmail(email.trim(), {
                      redirectTo: authOrigin("reset"),
                    });
            if (r.error) throw r.error;
            if (recovery) onDone?.();
            else if (mode === "signup") setError("Check your email to verify your account.");
            else if (mode === "reset") setError("Check your email for a reset link.");
          } catch (err) {
            setError(err instanceof Error ? err.message : "Could not contact MatrixKeep.");
          } finally {
            setBusy(false);
          }
        }}
      >
        {!recovery && (
          <label>
            Email
            <input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </label>
        )}
        {(recovery || mode !== "reset") && (
          <label>
            Password
            <input
              type="password"
              autoComplete={recovery || mode === "signup" ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
        )}
        <button className="primary" disabled={busy}>
          <LockKeyhole size={17} />
          {busy
            ? "Please wait…"
            : recovery
              ? "Save password"
              : mode === "login"
                ? "Sign in"
                : mode === "signup"
                  ? "Create account"
                  : "Send reset email"}
        </button>
      </form>
      {!recovery && (
        <button
          className="plain"
          onClick={() => {
            setMode(mode === "login" ? "reset" : "login");
            setError("");
          }}
        >
          {mode === "login" ? "Forgot password?" : "Back to sign in"}
        </button>
      )}
      {!recovery && mode === "login" && (
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await googleLogin();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          Continue with Google
        </button>
      )}
      {!recovery && mode === "login" && accounts && (
        <button
          onClick={() => {
            setMode("signup");
            setError("");
          }}
        >
          Create an individual account
        </button>
      )}
      {error && <p role="status">{error}</p>}
    </main>
  );
}
