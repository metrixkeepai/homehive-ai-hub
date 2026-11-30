// Only the isolated mobile HTTP route imports this module on the server.
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { getAppOrigin } from "./app-origin.server";
import { requireConnectorPlan } from "./connector-review.server";
import { beginConsent } from "./google-consent.server";
import { requireFeature } from "./feature-access.server";
import { start } from "./ms-connector.server";

const input = z.object({
  provider: z.enum(["google_mail", "google_drive", "google_calendar", "outlook", "onedrive"]),
});

export async function startMobileConsent(request: Request, data: unknown) {
  if (process.env["MOBILE_API_ENABLED"] !== "true") throw Error("Mobile service unavailable");
  const { provider } = input.parse(data);
  const token = request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/)?.[1];
  if (!token) throw Error("Sign in again.");
  const { data: auth, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !auth.user) throw Error("Sign in again.");
  const id = auth.user.id;
  const profile = await supabaseAdmin.from("profiles").select("suspended").eq("id", id).single();
  if (profile.error || !profile.data || profile.data.suspended) throw Error("Account unavailable");
  const origin = getAppOrigin(process.env);
  if (provider === "outlook" || provider === "onedrive") {
    return { authorizationUrl: await start(id, provider, origin, "mobile") };
  }
  await requireFeature(id, "google_integrations");
  await requireConnectorPlan(id, provider);
  return beginConsent(id, provider, origin, "mobile");
}
