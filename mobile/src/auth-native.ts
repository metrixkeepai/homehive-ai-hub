import { Browser } from "@capacitor/browser";
import { db, environment, vault } from "./session";
import { authReturn } from "./auth-links.mjs";
export const authOrigin = (kind: string) => environment.origin + "/mobile/auth/" + kind;
export async function markAuth(kind: string) {
  await vault.setItem(
    "auth-attempt",
    JSON.stringify({ kind, expires: Date.now() + (kind === "signin" ? 10 : 60) * 60000 }),
  );
}
export async function googleLogin() {
  await markAuth("signin");
  const { data, error } = await db.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: authOrigin("signin"), skipBrowserRedirect: true },
  });
  if (error) throw error;
  const u = new URL(data.url);
  if (
    u.origin !== environment.supabase ||
    u.pathname !== "/auth/v1/authorize" ||
    u.searchParams.get("provider") !== "google" ||
    u.searchParams.get("redirect_to") !== authOrigin("signin") ||
    u.searchParams.get("code_challenge_method")?.toLowerCase() !== "s256"
  )
    throw Error("Invalid sign-in link.");
  await Browser.open({ url: u.href });
}
const handling = new Set<string>();
export async function completeAuth(raw: string) {
  const r = authReturn(
    raw,
    environment.origin,
    environment.env === "staging" ? "com.matrixkeep.app.staging" : "com.matrixkeep.app",
  );
  if (!r || handling.has(r.code)) return null;
  handling.add(r.code);
  try {
    const p = await vault.getItem("auth-attempt");
    if (!p) return null;
    const a = JSON.parse(p);
    if (a.kind !== r.kind || a.expires < Date.now()) return null;
    const { error } = await db.auth.exchangeCodeForSession(r.code);
    if (error) throw error;
    await vault.removeItem("auth-attempt");
    await Browser.close().catch(() => {});
    return r.kind;
  } finally {
    handling.delete(r.code);
  }
}
