import { CapacitorHttp } from "@capacitor/core";
import { environment } from "./session";
export async function capabilities() {
  try {
    const r = await CapacitorHttp.get({
      url: environment.origin + "/mobile/capabilities",
      disableRedirects: true,
      connectTimeout: 4000,
      readTimeout: 4000,
      responseType: "json",
    });
    if (r.status === 200 && r.data?.version === 1)
      return { push: r.data.push === true, accounts: r.data.accounts === true };
  } catch {
    /* Core sign-in remains available when the staging API is offline. */
  }
  return { push: false, accounts: false };
}
