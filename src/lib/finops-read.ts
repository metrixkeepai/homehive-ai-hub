import { z } from "zod";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import {
  parseFile,
  stores,
  cloud,
  units,
  decimal,
  kinds,
  cadence,
  month,
  today,
  type Item,
} from "./finops";
const short = z.string().trim().max(300);
const day = z.iso.date().refine((d) => d >= "1900-01-01" && d < "2200-01-01");
const money = z.string().regex(/^-?\d{1,18}(\.\d{1,12})?$/);
const codes = new Set(Intl.supportedValuesOf("currency"));
const shape = z
  .object({
    kind: z.enum(kinds),
    ref: short.min(1),
    day,
    amount: money,
    currency: z.string().refine((v) => codes.has(v)),
    service: short.optional(),
    region: short.optional(),
    resource: short.optional(),
    account: short.optional(),
    project: short.optional(),
    sku: short.optional(),
    unit: short.optional(),
    quantity: money.optional(),
    end: day.optional(),
    tax: money.optional(),
    basis: short.optional(),
  })
  .strict();
export function validate(raw: unknown, now = today()): Item {
  const r = shape.parse(raw);
  if (
    (units(r.amount) < 0n && r.kind !== "Incurred") ||
    (!cadence(r.kind) && r.day > now) ||
    (r.end && r.end < r.day)
  )
    throw Error("Invalid date or amount");
  return JSON.parse(JSON.stringify({ ...r, amount: decimal(units(r.amount)) })) as Item;
}
const id = (keys: unknown[]) => createHash("sha256").update(JSON.stringify(keys)).digest("hex");
export function focus(key: string, raw: unknown) {
  if (!cloud.slice(0, 3).includes(key)) throw Error("Unsupported cloud");
  const names: Record<string, string[]> = {
    aws: ["aws", "amazon web services"],
    "mk-azure-billing": ["microsoft", "microsoft azure", "azure"],
    "mk-google-cloud-billing": ["google cloud", "gcp", "google"],
  };
  const rows = z
    .array(z.record(z.string(), z.string().max(1500)))
    .min(1)
    .max(500)
    .parse(raw);
  const keys = new Set<string>();
  return rows.map((r) => {
    const owner = (r["ProviderName"] || r["ServiceProviderName"] || "").toLowerCase();
    if (
      !names[key]!.includes(owner) ||
      !r["BillingAccountId"] ||
      !r["ServiceName"] ||
      !r["ChargePeriodStart"]
    )
      throw Error("Check cloud, account, service and charge period");
    const ref =
      r["x_LineItemId"] ||
      "focus-" +
        id(
          [
            "BillingAccountId",
            "ChargePeriodStart",
            "ChargePeriodEnd",
            "ServiceName",
            "RegionId",
            "SubAccountId",
            "SkuId",
            "ResourceId",
            "ChargeCategory",
            "ChargeDescription",
            "SkuPriceId",
            "BillingCurrency",
            "ChargeClass",
          ].map((k) => r[k] ?? ""),
        );
    if (keys.has(ref)) throw Error("Ambiguous rows. Provide stable x_LineItemId values.");
    keys.add(ref);
    return validate({
      kind: "Incurred",
      ref,
      day: r["ChargePeriodStart"].slice(0, 10),
      amount: r["BilledCost"],
      currency: r["BillingCurrency"],
      service: r["ServiceName"],
      region: r["RegionId"],
      resource: r["ResourceId"],
      account: r["BillingAccountId"],
      project: r["SubAccountId"],
      sku: r["SkuId"],
      quantity: r["ConsumedQuantity"] || undefined,
      unit: r["ConsumedUnit"],
      basis: "BilledCost · " + (r["ChargeCategory"] || "Unclassified"),
    });
  });
}
export function exportText(bytes: Buffer) {
  const compressed = bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (bytes.length > 750000) throw Error("Export too large");
  return (compressed ? gunzipSync(bytes, { maxOutputLength: 750000 }) : bytes).toString("utf8");
}
export function objectRead(key: string, locator: string) {
  const parts = locator.split("/");
  const zone = key === "google-cloud-storage" ? "" : (parts.shift() ?? "");
  const bucket = parts.shift() ?? "";
  if (
    !stores.includes(key) ||
    !/^[-a-z0-9]{3,63}$/.test(bucket) ||
    !parts.length ||
    parts.some((t) => !/^[-a-zA-Z0-9_.=]+$/.test(t) || t === ".." || t === ".") ||
    !(
      /[.](csv|json)$/i.test(parts.at(-1)!) ||
      (key === "aws-sigv4" && /[.]csv[.]gz$/i.test(parts.at(-1)!))
    ) ||
    locator.length > 300
  )
    throw Error("Invalid export path");
  let host: string;
  let path = "/" + bucket + "/" + parts.map(encodeURIComponent).join("/");
  if (key === "aws-sigv4") {
    if (!/^[a-z]{2}-[a-z]+-[1-9]$/.test(zone)) throw Error("Invalid region");
    host = "https://s3." + zone + ".amazonaws.com";
  } else if (key === "azure-blob-storage") {
    if (!/^[a-z0-9]{3,24}$/.test(zone)) throw Error("Invalid account");
    host = "https://" + zone + ".blob.core.windows.net";
  } else {
    host = "https://storage.googleapis.com";
    path = "/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(parts.join("/")) + "?alt=media";
  }
  return { path, host };
}
type Read = (path: string, headers?: Record<string, string>) => Promise<unknown>;
const numeric = z.union([z.string(), z.number().finite()]).transform(String);
export async function retrieve(
  key: string,
  read: Read,
  initial: boolean,
  now = today(),
  locator = "",
) {
  const rows: Item[] = [],
    stats: Record<string, string> = {};
  const add = (v: unknown) => rows.push(validate(v, now));
  if (stores.includes(key)) {
    const { path, host } = objectRead(key, locator);
    const content = await read(path, { "Base-Url-Override": host, Accept: "*/*" });
    if (typeof content !== "string") throw Error("Expected a text export");
    const lines = focus(cloud[stores.indexOf(key)]!, parseFile(content));
    rows.push(...lines);
    stats["Coverage"] = "Selected customer export · incurred costs only";
  } else if (key === "cloudflare") {
    if (!/^[a-f0-9]{32}$/.test(locator)) throw Error("Invalid billing account");
    const res = z
      .object({
        success: z.literal(true),
        result: z
          .array(
            z.object({
              id: short,
              state: short.optional(),
              price: numeric.optional(),
              currency: short.optional(),
              current_period_end: short.optional(),
              frequency: short.optional(),
              rate_plan: z.object({ id: short.optional() }).nullish(),
            }),
          )
          .max(100),
      })
      .parse(await read("/v4/accounts/" + locator + "/subscriptions"));
    stats["Coverage"] = "Account subscription snapshot · no payments or invoices";
    stats["Subscriptions"] = String(res.result.length);
    for (const r of res.result) {
      stats["Subscription " + r.id] = [
        r.rate_plan?.id,
        r.state,
        r.price && r.currency ? r.currency + " " + r.price : "Price unavailable",
        r.frequency,
        r.current_period_end?.slice(0, 10),
      ]
        .filter(Boolean)
        .join(" · ");
    }
  } else if (key === "github" || key === "github-pat") {
    const user = z
      .object({
        login: z.string().regex(/^[a-zA-Z0-9-]{1,39}$/),
        id: z.number().int(),
        created_at: z.string().optional(),
        plan: z.object({ name: short }).nullish(),
      })
      .parse(await read("/user"));
    stats["Account"] = user.login;
    if (user.created_at) stats["Account created"] = user.created_at.slice(0, 10);
    if (user.plan) stats["Plan"] = user.plan.name;
    const gaps: string[] = [];
    for (const from of [month(now, -1), now]) {
      const period = from.slice(0, 7);
      const base = "/users/" + user.login + "/settings/billing/usage";
      const args = "?year=" + period.slice(0, 4) + "&month=" + Number(period.slice(5));
      const headers = {
        "X-GitHub-Api-Version": "2026-03-10",
        Accept: "application/vnd.github+json",
      };
      let payload: unknown;
      try {
        payload = await read(base + args, headers);
      } catch (e) {
        if (!(e instanceof Error) || !e.message.includes("(404)")) throw e;
        try {
          payload = await read(base + "/summary" + args, headers);
        } catch (f) {
          if (!(f instanceof Error) || !f.message.includes("(404)")) throw f;
          gaps.push(period);
          continue;
        }
      }
      const items = z
        .object({
          usageItems: z
            .array(
              z.object({
                date: short,
                product: short,
                sku: short,
                quantity: numeric,
                unitType: short,
                netAmount: numeric,
              }),
            )
            .max(10000),
        })
        .parse(payload).usageItems;
      const buckets = new Map<string, Item>();
      for (const v of items) {
        if (!v.date.startsWith(period)) throw Error("Wrong period");
        const ref = "gh-" + id([user.id, period, v.product, v.sku, v.unitType]);
        const b = buckets.get(ref) ?? {
          kind: "Incurred" as const,
          ref,
          currency: "USD",
          amount: "0",
          day: period + "-01",
          service: v.product,
          sku: v.sku,
          account: String(user.id),
          unit: v.unitType,
          quantity: "0",
          basis: "Monthly metered net charges",
        };
        b.amount = decimal(units(b.amount) + units(v.netAmount));
        b.quantity = decimal(units(b.quantity!) + units(v.quantity));
        buckets.set(ref, b);
      }
      for (const v of buckets.values()) add(v);
    }
    stats["Coverage"] = gaps.length
      ? "Billing report and summary unavailable (HTTP 404) for " + gaps.join(", ")
      : "Two calendar months · personal metered usage only";
    if (gaps.length === 2)
      stats["Failure"] = "Account verified · both personal billing endpoints returned HTTP 404";
  } else if (key === "digitalocean") {
    const data = z
      .object({
        billing_history: z
          .array(
            z.object({
              type: short,
              invoice_uuid: short.nullish(),
              amount: money,
              date: short,
              description: short,
            }),
          )
          .max(100),
      })
      .parse(await read("/v2/customers/my/billing_history?per_page=100"));
    for (const r of data.billing_history) {
      if (!["Payment", "Invoice"].includes(r.type)) continue;
      const n = units(r.amount);
      if (r.type === "Payment" && n >= 0n) throw Error("Unexpected payment sign");
      add({
        kind: r.type,
        ref:
          r.type === "Invoice" && r.invoice_uuid
            ? r.invoice_uuid
            : "do-" + id([r.type, r.date, r.description, r.amount]),
        day: r.date.slice(0, 10),
        amount: decimal(r.type === "Payment" ? -n : n),
        currency: "USD",
      });
    }
    stats["Coverage"] = "Latest 100 entries · issued invoices and payments only";
  } else if (key === "elevenlabs") {
    const v = z
      .object({
        tier: short,
        character_count: z.number().int().nonnegative(),
        character_limit: z.number().int().nonnegative(),
      })
      .parse(await read("/v1/user/subscription"));
    stats["Plan"] = v.tier;
    stats["Characters"] = v.character_count + " / " + v.character_limit;
  } else if (key === "xero") {
    const t = z
      .array(z.object({ tenantId: z.uuid() }))
      .length(1)
      .parse(await read("/connections"))[0]!.tenantId;
    const data = z
      .object({
        Invoices: z
          .array(
            z.object({
              InvoiceID: z.uuid(),
              Type: z.literal("ACCPAY"),
              Status: short,
              DateString: short,
              CurrencyCode: short,
              AmountDue: numeric,
              Contact: z.object({ Name: short }),
            }),
          )
          .max(100),
      })
      .parse(
        await read(
          "/api.xro/2.0/Invoices?where=Type%3D%3D%22ACCPAY%22&order=UpdatedDateUTC%20DESC&page=1",
          { "Xero-Tenant-Id": t },
        ),
      );
    for (const inv of data.Invoices) {
      if (!["AUTHORISED", "PAID", "VOIDED"].includes(inv.Status)) continue;
      add({
        ref: inv.InvoiceID,
        kind: "Outstanding",
        amount: inv.Status === "AUTHORISED" ? inv.AmountDue : "0",
        currency: inv.CurrencyCode,
        day: inv.DateString.slice(0, 10),
        service: inv.Contact.Name,
        account: t,
        basis: "Supplier invoice · " + inv.Status,
      });
    }
    stats["Coverage"] = "100 most recently updated supplier bills · balances may be stale";
  } else if (key === "openai-admin" || key === "anthropic-admin") {
    const start = new Date(Date.parse(now) - (initial ? 7 : 3) * 86400000);
    if (key === "openai-admin") {
      const monthStart = new Date(now.slice(0, 7) + "-01T00:00:00Z");
      if (initial) start.setTime(monthStart.getTime());
      const v = z
        .object({
          has_more: z.literal(false),
          data: z.array(
            z.object({
              start_time: z.number(),
              results: z.array(
                z.object({
                  amount: z.object({ value: numeric, currency: short }),
                  line_item: short.nullable(),
                  project_id: short.nullable(),
                }),
              ),
            }),
          ),
        })
        .parse(
          await read(
            "/v1/organization/costs?start_time=" +
              start.getTime() / 1000 +
              "&limit=31&group_by=line_item&group_by=project_id",
          ),
        );
      for (const b of v.data)
        for (const r of b.results)
          add({
            ref: id([b.start_time, r.line_item, r.project_id]),
            day: new Date(b.start_time * 1000).toISOString().slice(0, 10),
            kind: "Incurred",
            amount: /^-?\d+(?:\.\d+)?e[-+]\d+$/i.test(r.amount.value)
              ? Number(r.amount.value).toFixed(12)
              : r.amount.value,
            currency: r.amount.currency.toUpperCase(),
            service: r.line_item ?? "",
            project: r.project_id ?? "",
          });
      const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
      const usage = z
        .object({
          has_more: z.literal(false),
          data: z.array(
            z.object({
              results: z.array(
                z.object({
                  model: short.nullish(),
                  input_tokens: count,
                  output_tokens: count,
                  num_model_requests: count,
                }),
              ),
            }),
          ),
        })
        .parse(
          await read(
            "/v1/organization/usage/completions?start_time=" +
              monthStart.getTime() / 1000 +
              "&bucket_width=1d&limit=31&group_by=model",
          ),
        );
      const results = usage.data.flatMap((bucket) => bucket.results);
      stats["Completion usage since"] = monthStart.toISOString().slice(0, 10);
      const models = new Map<string, bigint[]>();
      for (const row of results) {
        const name = row.model || "Unattributed model";
        const totals = models.get(name) ?? [0n, 0n, 0n];
        models.set(name, [
          totals[0]! + BigInt(row.input_tokens),
          totals[1]! + BigInt(row.output_tokens),
          totals[2]! + BigInt(row.num_model_requests),
        ]);
      }
      for (const [name, totals] of models) {
        stats["Completion usage · " + name] =
          `${totals[0]} input tokens, ${totals[1]} output tokens, ${totals[2]} requests`;
      }
      for (const [label, field] of [
        ["Completion input tokens", "input_tokens"],
        ["Completion output tokens", "output_tokens"],
        ["Completion requests", "num_model_requests"],
      ] as const) {
        stats[label] = results.reduce((sum, row) => sum + BigInt(row[field]), 0n).toString();
      }
    } else {
      const v = z
        .object({
          has_more: z.literal(false),
          data: z.array(
            z.object({
              starting_at: short,
              results: z.array(
                z.object({
                  amount: money,
                  currency: z.literal("USD"),
                  description: short.nullable(),
                  workspace_id: short.nullable(),
                }),
              ),
            }),
          ),
        })
        .parse(
          await read(
            "/v1/organizations/cost_report?starting_at=" +
              start.toISOString() +
              "&group_by[]=description&group_by[]=workspace_id",
            { "anthropic-version": "2023-06-01" },
          ),
        );
      for (const b of v.data)
        for (const r of b.results) {
          const n = units(r.amount);
          if (n % 100n) throw Error("Precision");
          add({
            ref: id([b.starting_at, r.description, r.workspace_id]),
            day: b.starting_at.slice(0, 10),
            kind: "Incurred",
            amount: decimal(n / 100n),
            currency: r.currency,
            service: r.description ?? "",
            project: r.workspace_id ?? "",
          });
        }
    }
    stats["Coverage"] = "Recent daily provider costs only";
  } else throw Error("Unsupported operation");
  if (rows.length > 500 || new Set(rows.map((r) => r.kind + " " + r.ref)).size !== rows.length)
    throw Error("Ambiguous or oversized batch");
  stats["Records returned"] = String(rows.length);
  return { rows, stats };
}
