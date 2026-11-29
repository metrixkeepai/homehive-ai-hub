import { z } from "zod";
type Read = (path: string, headers?: Record<string, string>) => Promise<unknown>;
type Evidence = { key: string; facts: Record<string, string> };
const accountReads = {
  slack: {
    path: "/team.info",
    schema: z.object({ ok: z.literal(true), team: z.object({ id: z.string().min(1) }) }),
  },
  "salesforce-sandbox": {
    path: "/services/oauth2/userinfo",
    schema: z.object({ organization_id: z.string().min(1) }),
  },
  "gusto-demo": { path: "/v1/token_info", schema: z.object({ scope: z.string() }) },
  "stripe-api-key": {
    path: "/v1/balance",
    schema: z.object({ object: z.literal("balance"), livemode: z.literal(false) }),
  },
};
export async function readProvider(provider: string, read: Read): Promise<Evidence[]> {
  if (Object.hasOwn(accountReads, provider)) {
    const a = accountReads[provider as keyof typeof accountReads];
    if (!a.schema.safeParse(await read(a.path)).success)
      throw Error("The provider returned an unexpected account or environment.");
    return [];
  }
  if (provider === "github") {
    const user = z
      .object({ id: z.number(), plan: z.object({ name: z.string() }).nullish() })
      .parse(await read("/user"));
    return user.plan
      ? [
          {
            key: "github:" + user.id + ":plan:" + user.plan.name,
            facts: { provider: "GitHub", product: "GitHub", plan: user.plan.name },
          },
        ]
      : [];
  }
  if (provider !== "xero") throw Error("Sync is unavailable for this provider.");
  const tenants = z.array(z.object({ tenantId: z.uuid() })).parse(await read("/connections"));
  if (tenants.length !== 1) throw Error("Connect one Xero organisation for this workspace.");
  const tenant = tenants[0]!.tenantId;
  const result = z
    .object({
      RepeatingInvoices: z.array(
        z.object({
          Type: z.string(),
          Status: z.string(),
          RepeatingInvoiceID: z.uuid(),
          Contact: z.object({ Name: z.string().min(1) }),
          CurrencyCode: z.string().length(3).optional(),
          Total: z.number().nonnegative().optional(),
          Schedule: z.object({ Period: z.number(), Unit: z.string() }).optional(),
        }),
      ),
    })
    .parse(await read("/api.xro/2.0/RepeatingInvoices", { "Xero-Tenant-Id": tenant }));
  return result.RepeatingInvoices.filter(
    (i) => i.Type === "ACCPAY" && i.Status === "AUTHORISED",
  ).map((i) => {
    const schedule = i.Schedule;
    const frequency =
      schedule?.Unit === "MONTHLY"
        ? ({ 1: "monthly", 3: "quarterly", 12: "yearly" } as Record<number, string>)[
            schedule.Period
          ]
        : schedule?.Unit === "WEEKLY" && schedule.Period === 1
          ? "weekly"
          : undefined;
    const facts: Record<string, string> = {
      provider: i.Contact.Name,
      product: "Recurring supplier bill",
    };
    if (frequency) facts["frequency"] = frequency;
    if (i.CurrencyCode && i.Total !== undefined) {
      facts["currency"] = i.CurrencyCode;
      facts["amount"] = String(i.Total);
    }
    return { key: "xero:" + tenant + ":" + i.RepeatingInvoiceID, facts };
  });
}
