import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
export const mobileConnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        provider: z.enum(["google_mail", "google_drive", "google_calendar", "outlook", "onedrive"]),
      })
      .parse(d),
  )
  .handler(async ({ context, data }) => {
    if (process.env["MOBILE_API_ENABLED"] !== "true") throw Error("Mobile service unavailable");
    const { getAppOrigin } = await import("./app-origin.server");
    const origin = getAppOrigin(process.env),
      p = data.provider;
    if (p === "outlook" || p === "onedrive") {
      const url = await (
        await import("./ms-connector.server")
      ).start(context.userId, p, origin, "mobile");
      return { authorizationUrl: url };
    }
    const { requireFeature } = await import("./feature-access.server");
    await requireFeature(context.userId, "google_integrations");
    await (await import("./connector-review.server")).requireConnectorPlan(context.userId, p);
    return (await import("./google-consent.server")).beginConsent(
      context.userId,
      p,
      origin,
      "mobile",
    );
  });
