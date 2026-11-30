import { CapacitorHttp } from "@capacitor/core";
import { db, environment, native } from "./session";
type Operation =
  | "extractRecords"
  | "transcribeToEnglish"
  | "askSera"
  | "getGoogleStatus"
  | "msStatus"
  | "startGoogleConnect"
  | "completeGoogleConnect"
  | "msStart"
  | "msFinish"
  | "connectorInbox";
export async function invoke<T>(operation: Operation, data: unknown = {}): Promise<T> {
  const {
    data: { session },
  } = await db.auth.getSession();
  if (!session) throw Error("Sign in again to continue.");
  const url = environment.origin + "/api/mobile/v1/" + operation;
  const headers = {
    Authorization: "Bearer " + session.access_token,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const result = native
    ? await CapacitorHttp.post({
        url,
        headers,
        data,
        disableRedirects: true,
        readTimeout: 120000,
        connectTimeout: 15000,
        responseType: "json",
      })
    : await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(data),
        redirect: "error",
        signal: AbortSignal.timeout(120000),
      }).then(async (r) => ({
        status: r.status,
        data: r.headers.get("content-type")?.includes("application/json") ? await r.json() : null,
      }));
  if (
    result.status < 200 ||
    result.status >= 300 ||
    typeof result.data !== "object" ||
    !result.data
  )
    throw Error(
      result.status === 401
        ? "Sign in again to continue."
        : "The mobile service is unavailable. Your draft is still open.",
    );
  if (result.data.error) throw Error(result.data.error);
  return result.data as T;
}
