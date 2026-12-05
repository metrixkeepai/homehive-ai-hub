import { it, expect } from "vitest";
import { project, type Entry } from "./finops-views";
import { commitment } from "./spend";
import { summarise, report } from "./finops";
it("projects one linked invoice without adding it to forecast, including partial settlement and cash refunds", () => {
  const now = "2026-12-05";
  const v = commitment.parse({
    provider: "Microsoft 365",
    product: "Business",
    currency: "GBP",
    amount: "100",
    frequency: "monthly",
    due: now,
    status: "active",
  });
  const events = Array.from({ length: 6 }, (_, i) => ({
    id: "receipt" + i,
    passport_id: "sub",
    facts: { status: "recorded", amount: "100", currency: "GBP" },
    event_date: "2026-" + String(i + 6).padStart(2, "0") + "-05",
    kind: "payment",
  }));
  const invoice: Entry = {
    id: "bill",
    bill: null,
    posted: now,
    item: {
      kind: "Outstanding",
      title: "Invoice",
      category: "Software",
      supplier: v.provider,
      ref: "inv",
      day: now,
      amount: "100",
      currency: "GBP",
      subscription: "sub",
      origin: "Manual",
      period: "",
      cycle: "monthly",
    },
  };
  const entries = [invoice];
  const check = (net: string, open: string) => {
    const p = project([{ id: "sub", value: v }], entries, events, [], [], [], now);
    expect(p.bills).toHaveLength(7);
    for (const rows of [p.all, p.subscriptions[0]!.rows, p.apps[0]!.rows]) {
      const m = summarise(rows, now)[0]!.metrics;
      expect(m["Recorded net cash"]).toBe(net);
      expect(m["Outstanding"]).toBe(open);
      expect(m["12-month fixed forecast"]).toBe("1200.00");
      expect(report(v.product, rows, ["Overview"], now)).toContain(net);
    }
  };
  check("600.00", "100.00");
  for (const [kind, n, net, open] of [
    ["Payment", "40", "640.00", "60.00"],
    ["Payment", "60", "700.00", "0.00"],
    ["Refund", "20", "680.00", "0.00"],
  ] as const) {
    entries.push({
      ...invoice,
      id: n,
      bill: "bill",
      item: { ...invoice.item, ref: n, amount: n, kind },
    });
    check(net, open);
  }
});
