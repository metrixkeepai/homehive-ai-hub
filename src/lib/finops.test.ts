import { describe, it, expect } from "vitest";
import { summarise, report, dates, type Row, type Kind } from "./finops";
import { focus, retrieve, validate } from "./finops-read";
const now = "2026-12-05";
function row(amount: string, kind: Kind = "Payment", ref = amount, currency = "GBP"): Row {
  return {
    id: ref,
    provider: "example",
    source: "Provider",
    posted: now,
    item: validate({ day: now, kind, currency, ref, amount }, now),
  };
}
describe("connector financial ledger", () => {
  it("replays, refunds and leaves open invoices and credits out of cash", () => {
    const entries = [
      row("100"),
      row("20"),
      row("20"),
      row("5", "Refund"),
      row("30", "Outstanding"),
      row("3", "Credit"),
    ];
    expect(
      entries.map(
        (_, i) => summarise(entries.slice(0, i + 1), now)[0]!.metrics["Recorded net cash"],
      ),
    ).toEqual(["100.00", "120.00", "120.00", "115.00", "115.00", "115.00"]);
    const g = summarise(entries, now)[0]!;
    expect(g.metrics["Outstanding"]).toBe("30.00");
    expect(g.metrics["Provider-confirmed net"]).toBe("115.00");
    expect(report("<script>", entries, ["Overview"], now)).toContain("115.00");
    expect(report("<script>", entries, ["Forecast"], now)).not.toMatch(/115.00|<script>/);
  });
  it("separates currencies, preserves small amounts and excludes future cash", () => {
    const a = summarise(
      [row("0.1"), row("0.2"), row("0.000000000001", "Incurred", "C", "USD")],
      now,
    );
    expect(a[0]!.metrics["Recorded net cash"]).toBe("0.30");
    expect(a[1]!.metrics["Recorded net cash"]).toBe("Unavailable");
    expect(() => validate({ ...row("1").item, day: "2027-01-01" }, now)).toThrow();
  });
  it("anchors dates at month end and stops at termination", () => {
    expect(
      dates({ ...row("4", "Monthly").item, day: "2028-01-31", end: "2028-03-31" }, "2028-01-10"),
    ).toEqual(["2028-01-31", "2028-02-29", "2028-03-31"]);
    expect(summarise([row("7", "Quarterly")], now)[0]!.metrics["12-month fixed forecast"]).toBe(
      "28.00",
    );
  });
  it.each([
    ["aws", "AWS"],
    ["mk-azure-billing", "Microsoft"],
    ["mk-google-cloud-billing", "Google Cloud"],
  ])("imports %s billed costs as charges", (key, name) => {
    const v = {
      ProviderName: name,
      BillingAccountId: "a",
      ServiceName: "Compute",
      RegionId: "UK",
      ChargePeriodStart: "2025-01-01",
      BilledCost: "-0.04",
      BillingCurrency: "GBP",
    };
    expect(focus(key!, [v])[0]).toMatchObject({ kind: "Incurred", amount: "-0.04", region: "UK" });
    expect(() => focus(key!, [v, v])).toThrow();
  });
  it("normalises AI costs and unit usage without cash", async () => {
    const a = await retrieve(
      "openai-admin",
      async (path) =>
        path.includes("/usage/completions")
          ? {
              has_more: false,
              data: [{ results: [{ input_tokens: 10, output_tokens: 3, num_model_requests: 1 }] }],
            }
          : {
              has_more: false,
              data: [
                {
                  start_time: Date.parse(now) / 1000,
                  results: [
                    {
                      amount: { value: 0.06, currency: "usd" },
                      line_item: "input",
                      project_id: "a",
                    },
                  ],
                },
              ],
            },
      true,
      now,
    );
    expect(a.stats["Completion input tokens"]).toBe("10");
    expect(a.stats["Completion requests"]).toBe("1");
    const b = await retrieve(
      "anthropic-admin",
      async () => ({
        has_more: false,
        data: [
          {
            starting_at: now,
            results: [{ amount: "6", currency: "USD", description: "input", workspace_id: "a" }],
          },
        ],
      }),
      true,
      now,
    );
    for (const v of [a, b]) expect(v.rows[0]).toMatchObject({ amount: "0.06", kind: "Incurred" });
    const c = await retrieve(
      "elevenlabs",
      async () => ({ tier: "starter", character_count: 3, character_limit: 100 }),
      true,
      now,
    );
    expect(c.rows).toHaveLength(0);
    expect(c.stats["Characters"]).toBe("3 / 100");
  });
  it("rejects unknown operations, unsafe identities and sales invoices", async () => {
    await expect(retrieve("gmail", async () => ({}), true, now)).rejects.toThrow();
    await expect(
      retrieve("github", async () => ({ id: 1, login: "../other" }), true, now),
    ).rejects.toThrow();
    const uuid = "161280bb-8f0e-403a-95d4-79e6fddbbd65";
    const x = (Type: string) =>
      retrieve(
        "xero",
        async (p) =>
          p === "/connections"
            ? [{ tenantId: uuid }]
            : {
                Invoices: [
                  {
                    Type,
                    InvoiceID: uuid,
                    Status: "AUTHORISED",
                    DateString: now,
                    AmountDue: 30,
                    CurrencyCode: "GBP",
                    Contact: { Name: "Vendor" },
                  },
                ],
              },
        true,
        now,
      );
    await expect(x("ACCREC")).rejects.toThrow();
    expect((await x("ACCPAY")).rows[0]!.kind).toBe("Outstanding");
  });
  it("deduplicates stable invoice identities and aggregates GitHub metering", async () => {
    const result = await retrieve(
      "digitalocean",
      async () => ({
        billing_history: [{ amount: "-20", date: now, description: "Payment", type: "Payment" }],
      }),
      true,
      now,
    );
    expect(result.rows[0]).toMatchObject({ amount: "20.00", kind: "Payment" });
    const gh = await retrieve(
      "github",
      async (p) =>
        p === "/user"
          ? { login: "qa", id: 1 }
          : {
              usageItems: [1, 2].map((quantity) => ({
                quantity,
                netAmount: 0.1,
                unitType: "minute",
                sku: "Linux",
                product: "Actions",
                date: p.includes("month=11") ? "2026-11-02" : now,
              })),
            },
      true,
      now,
    );
    expect(gh.rows).toHaveLength(2);
    expect(gh.rows[0]).toMatchObject({ amount: "0.20", quantity: "3.00" });
  });
});
it("preserves quoted CSV and rejects duplicate headers", async () => {
  const { parseFile } = await import("./finops");
  expect(parseFile('ref,amount\r\n"hello, world",0.30')).toEqual([
    { ref: "hello, world", amount: "0.30" },
  ]);
  expect(() => parseFile("ref,ref\na,b")).toThrow();
});
it("requires three recorded closed months for a usage forecast", () => {
  const a = ["09", "10", "11"].map((m) => {
    const r = row("30", "Incurred", m);
    r.item.day = "2026-" + m + "-01";
    return r;
  });
  expect(summarise(a, now)[0]!.variable?.annual).toBe("360.00");
  expect(summarise(a.slice(1), now)[0]!.variable).toBeNull();
});
it.each([
  ["aws-sigv4", "eu-west-2/billing/report.csv", "AWS", "https://s3.eu-west-2.amazonaws.com"],
  ["google-cloud-storage", "billing/report.csv", "Google Cloud", "https://storage.googleapis.com"],
  [
    "azure-blob-storage",
    "workspace/billing/report.csv",
    "Microsoft",
    "https://workspace.blob.core.windows.net",
  ],
])("bounds %s storage reads and treats export as cost", async (provider, locator, name, host) => {
  const { objectRead } = await import("./finops-read");
  expect(() => objectRead(provider!, locator!.replace("report", "../secret"))).toThrow();
  expect(() => objectRead(provider!, "https://untrusted.example/export.csv")).toThrow();
  const v = await retrieve(
    provider!,
    async (path, headers) => {
      expect(headers?.["Base-Url-Override"]).toBe(host);
      expect(path).toContain("report.csv");
      return (
        "ProviderName,BillingAccountId,ServiceName,ChargePeriodStart,BillingCurrency,BilledCost\n" +
        name +
        ",a,Compute,2025-06-01,GBP,9.99"
      );
    },
    true,
    now,
    locator,
  );
  expect(v.rows[0]).toMatchObject({ kind: "Incurred", amount: "9.99" });
});
it("does not turn Cloudflare prices or a GitHub 404 into payments", async () => {
  const c = await retrieve(
    "cloudflare",
    async () => ({ success: true, result: [{ id: "A", price: 10, currency: "USD" }] }),
    true,
    now,
    "a".repeat(32),
  );
  expect(c.rows).toHaveLength(0);
  expect(c.stats["Subscription A"]).toBe("USD 10");
  const gh = await retrieve(
    "github",
    async (path) => {
      if (path === "/user") return { login: "qa", id: 1 };
      throw Error("Provider request failed (404)");
    },
    true,
    now,
  );
  expect(gh.stats["Failure"]).toContain("404");
  expect(gh.rows).toHaveLength(0);
});
it("rejects a mismatched cloud, forged provenance and invalid currency", () => {
  expect(() => focus("aws", [{ ProviderName: "Microsoft" }])).toThrow();
  expect(() => validate({ ...row("5").item, source: "Provider" })).toThrow();
  expect(() => validate({ ...row("5").item, currency: "XXX" })).toThrow();
});

it("accepts a bounded AWS gzip CSV export and rejects excessive expansion", async () => {
  const { gzipSync } = await import("node:zlib");
  const { exportText, objectRead } = await import("./finops-read");
  expect(objectRead("aws-sigv4", "eu-west-2/bucket/billing.csv.gz").path).toBe(
    "/bucket/billing.csv.gz",
  );
  expect(exportText(gzipSync("ProviderName,BilledCost\nAWS,1.00"))).toBe(
    "ProviderName,BilledCost\nAWS,1.00",
  );
  expect(() => exportText(gzipSync(Buffer.alloc(750001)))).toThrow();
});

it("shows a consented provider with missing evidence without inventing ledger rows", async () => {
  const { project } = await import("./finops-views");
  const provider = {
    key: "openai-admin",
    name: "OpenAI (Admin)",
    categories: ["AI"],
    logo_path: null,
  };
  const before = project([], [], [], [], [provider], [provider.key]);
  expect(before.apps).toHaveLength(0);
  const after = project([], [], [], [], [{ ...provider, monitored: true }], [provider.key]);
  expect(after.apps.map((c) => c.id)).toEqual(["connector-openai-admin"]);
  expect(after.all).toEqual([]);
  expect(after.subscriptions).toEqual([]);
  expect(after.bills).toEqual([]);
});
