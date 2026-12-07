import { z } from "zod";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { flagOn } from "./features";

/** Feature switches for the signed-in user: keys mapped to on/off. Unknown keys are unavailable. */
export const myFeatures = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) =>
    z.object({ workspace: z.uuid().nullable(), owner: z.uuid().optional() }).optional().parse(v),
  )
  .handler(async ({ context, data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: flags }, { data: p }] = await Promise.all([
      supabaseAdmin.from("feature_flags").select("key,enabled,audiences,rollout"),
      context.supabase
        .from("profiles")
        .select("account_type")
        .eq("id", context.userId)
        .maybeSingle(),
    ]);
    const out: Record<string, boolean> = {};
    for (const f of flags ?? [])
      out[f.key] = flagOn(f, (p?.account_type as string) ?? "individual", context.userId);
    out["subscription_intelligence"] = await (
      await import("./spend.server")
    ).spendRollout(context.userId, data?.workspace ?? null, data?.owner ?? context.userId);
    return out;
  });
