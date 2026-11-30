import { Browser } from "@capacitor/browser";
import { db, environment, vault } from "./session";
import { invoke } from "./transport";
import { callback } from "./links.mjs";
const inFlight = new Set<string>();
export async function beginConsent(provider: string, user: string) {
  const { authorizationUrl } = await invoke<{ authorizationUrl: string }>("mobileConnect", {
    provider,
  });
  const u = new URL(authorizationUrl),
    google = provider.startsWith("google_");
  const host = google ? "accounts.google.com" : "login.microsoftonline.com";
  const state = u.searchParams.get("state");
  if (
    u.protocol !== "https:" ||
    u.host !== host ||
    (google
      ? u.pathname !== "/o/oauth2/v2/auth"
      : !/^\/[a-zA-Z0-9.-]+\/oauth2\/v2\.0\/authorize$/.test(u.pathname)) ||
    u.username ||
    u.password ||
    !state ||
    state.length < 32 ||
    u.searchParams.get("code_challenge_method") !== "S256" ||
    u.searchParams.get("redirect_uri") !==
      environment.origin + "/mobile/oauth/" + (google ? "google" : "microsoft")
  )
    throw Error("MatrixKeep could not validate the consent link.");
  await vault.setItem(
    "oauth-" + user,
    JSON.stringify({ provider, state, expires: Date.now() + 600000 }),
  );
  await Browser.open({ url: u.href });
}
export async function finishConsent(raw: string) {
  const r = callback(
    raw,
    environment.origin,
    environment.env === "staging" ? "com.matrixkeep.app.staging" : "com.matrixkeep.app",
  );
  if (!r || inFlight.has(r.state)) return false;
  inFlight.add(r.state);
  try {
    const {
      data: { session },
    } = await db.auth.getSession();
    if (!session) return false;
    const key = "oauth-" + session.user.id,
      saved = await vault.getItem(key);
    if (!saved) return false;
    const pending = JSON.parse(saved);
    if (pending.expires < Date.now()) {
      await vault.removeItem(key);
      return false;
    }
    const google = pending.provider.startsWith("google_");
    if (r.state !== pending.state || r.provider !== (google ? "google" : "microsoft")) return false;
    await Browser.close().catch(() => {});
    if (!r.code) {
      await vault.removeItem(key);
      throw Error("Connection cancelled.");
    }
    await invoke(google ? "completeGoogleConnect" : "msFinish", {
      [google ? "connector" : "provider"]: pending.provider,
      state: r.state,
      code: r.code,
    });
    await vault.removeItem(key);
    window.dispatchEvent(new Event("matrixkeep-connector-updated"));
    return true;
  } finally {
    inFlight.delete(r.state);
  }
}
