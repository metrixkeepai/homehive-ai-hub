import { createFileRoute, useRouteContext } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/_authenticated/app/security")({
  head: () => ({ meta: [{ title: "Account security — MatrixKeep" }] }),
  component: Security,
});
function Security() {
  const { user } = useRouteContext({ from: "/_authenticated" });
  const account = useQuery({
    queryKey: ["security-account", user.id],
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.auth.getUser();
      if (error || !data.user) throw Error("Sign in again to manage your account.");
      return data.user;
    },
  });
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const [passwordMessage, setPasswordMessage] = useState("");
  const pending = useRef(false);
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const email = account.data?.email;
  const provider = account.data?.app_metadata.provider;
  const supportsPassword = Boolean(
    account.data &&
    (provider === "email" ||
      account.data.identities?.some((identity) => identity.provider === "email")),
  );
  async function change(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !email || !supportsPassword) return;
    setPasswordMessage("");
    const form = event.currentTarget,
      values = new FormData(form);
    const current = String(values.get("current") ?? ""),
      next = String(values.get("new") ?? "");
    if (!current || !next || !values.get("confirm")) {
      setPasswordMessage("Enter your current password and both new password fields.");
      return;
    }
    if (next !== values.get("confirm")) {
      setPasswordMessage("The new passwords must match.");
      return;
    }
    if (
      next === current ||
      next.length < 12 ||
      next.length > 72 ||
      !/[A-Z]/.test(next) ||
      !/[0-9]/.test(next) ||
      !/[^A-Za-z0-9]/.test(next)
    ) {
      setPasswordMessage(
        "Choose a different password of 12–72 characters with a capital letter, a number and a symbol.",
      );
      return;
    }
    pending.current = true;
    setBusy(true);
    try {
      // Verify the current credential with the provider before updating the
      // password, even when provider-side current-password policy is optional.
      const auth = await supabase.auth.signInWithPassword({ email, password: current });
      if (auth.error?.code === "weak_password") {
        setPasswordMessage(
          "Your current password no longer meets the security policy. Use password recovery to choose a new one.",
        );
        return;
      }
      if (auth.error || auth.data.user?.id !== user.id) {
        setPasswordMessage("Could not verify your current password.");
        return;
      }
      const updated = await supabase.auth.updateUser({ current_password: current, password: next });
      if (updated.error || updated.data.user?.id !== user.id) {
        const code = updated.error?.code;
        setPasswordMessage(
          code === "weak_password"
            ? "The new password does not meet the account security policy. Choose another password."
            : code === "reauthentication_needed"
              ? "Your session needs additional verification. Use password recovery or sign in again before retrying."
              : "Password change failed. Please try again or use password recovery.",
        );
        return;
      }
      setPasswordMessage("Your password has been changed.");
    } catch {
      setPasswordMessage(
        "Could not reach the authentication service. Sign in again before retrying.",
      );
    } finally {
      form.reset();
      setVisible({});
      pending.current = false;
      setBusy(false);
    }
  }
  async function action(reset: boolean) {
    if (!email || pending.current || (reset && !supportsPassword)) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    try {
      const result = reset
        ? await supabase.auth.resetPasswordForEmail(email, {
            redirectTo: window.location.origin + "/reset-password",
          })
        : await supabase.auth.signOut({ scope: "others" });
      setMessage(
        result.error
          ? "The request could not be completed. Please try again."
          : reset
            ? "Check your email for password recovery instructions."
            : "Other sessions have been signed out.",
      );
    } catch {
      setMessage("Could not reach the authentication service.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const card = "space-y-4 rounded-2xl border bg-card p-6";
  return (
    <main className="mx-auto max-w-3xl space-y-6 px-5 py-8">
      <h1 className="font-display text-3xl">Account security</h1>
      <section className={card}>
        <p>
          {email ??
            (account.isError ? "Sign in again to manage your account." : "Loading account…")}
        </p>
        {account.data?.app_metadata.provider && (
          <p>Authentication provider · {String(account.data.app_metadata.provider)}</p>
        )}
        <h2 className="font-display text-2xl">Change password</h2>
        {supportsPassword ? (
          <form className="space-y-4" onSubmit={change} noValidate aria-busy={busy}>
            <input type="hidden" name="username" autoComplete="username" value={email ?? ""} />
            {(
              [
                ["current", "Current password", "current-password"],
                ["new", "New password", "new-password"],
                ["confirm", "Confirm new password", "new-password"],
              ] as const
            ).map(([name, label, autoComplete]) => (
              <div key={name}>
                <label htmlFor={name}>{label}</label>
                <div className="flex items-center gap-2">
                  <Input
                    id={name}
                    type={visible[name] ? "text" : "password"}
                    name={name}
                    autoComplete={autoComplete}
                    required
                    disabled={busy}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    aria-controls={name}
                    aria-label={`${visible[name] ? "Hide" : "Show"} ${label.toLowerCase()}`}
                    onClick={() =>
                      setVisible((previous) => ({ ...previous, [name]: !previous[name] }))
                    }
                  >
                    {visible[name] ? "Hide" : "Show"}
                  </Button>
                </div>
              </div>
            ))}
            <Button type="submit" disabled={busy || !email}>
              {busy ? "Please wait…" : "Change password"}
            </Button>
            <p role="status" aria-live="polite" className="text-sm" id="password-change-status">
              {passwordMessage}
            </p>
          </form>
        ) : account.isSuccess ? (
          <p className="text-sm text-muted-foreground">
            This account uses an external sign-in provider. Manage your password and security with
            that provider.
          </p>
        ) : null}
      </section>
      <section className={card}>
        <h2 className="font-display text-2xl">Password recovery</h2>
        {supportsPassword ? (
          <Button variant="outline" disabled={busy || !email} onClick={() => action(true)}>
            Send password reset email
          </Button>
        ) : account.isSuccess ? (
          <p className="text-sm text-muted-foreground">
            Use your sign-in provider to recover access.
          </p>
        ) : null}
      </section>
      <section className={card}>
        <h2 className="font-display text-2xl">Sessions</h2>
        <Button variant="outline" disabled={busy || !email} onClick={() => action(false)}>
          Sign out other sessions
        </Button>
      </section>
      <p role="status" aria-live="polite">
        {message}
      </p>
    </main>
  );
}
