import { useState } from "react";
import { db, environment } from "./session";
import { House, LockKeyhole } from "lucide-react";
export function Auth({ recovery = false, onDone }: { recovery?: boolean; onDone?: () => void }) {
  const [mode, setMode] = useState<"login" | "reset">("login"),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <main className="auth">
      <div className="brand-mark">
        <House />
      </div>
      <p className="wordmark">MatrixKeep</p>
      <h1>
        {recovery
          ? "Set a new password"
          : mode === "login"
            ? "Open your workspace"
            : "Reset your password"}
      </h1>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            const r = recovery
              ? await db.auth.updateUser({ password })
              : mode === "login"
                ? await db.auth.signInWithPassword({ email: email.trim(), password })
                : await db.auth.resetPasswordForEmail(email.trim(), {
                    redirectTo: environment.origin + "/mobile/auth/reset",
                  });
            if (r.error) throw r.error;
            if (recovery) onDone?.();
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
        {(recovery || mode === "login") && (
          <label>
            Password
            <input
              type="password"
              autoComplete={recovery ? "new-password" : "current-password"}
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
      {error && <p role="status">{error}</p>}
    </main>
  );
}
