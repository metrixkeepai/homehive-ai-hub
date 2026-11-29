import { describe, it, expect } from "vitest";
import { commitment, discover, fieldsFor, fromFields, similar, totals } from "./spend";
import { spendInsights } from "./spend-insights";
const rec = (v: Record<string, string> = {}) =>
  commitment.parse({ provider: "Broadband", product: "Fibre", status: "active", ...v });
describe("Subscription Intelligence", () => {
  it("round trips manual facts without filling in unknown dates or amounts", () => {
    const v = rec();
    expect(v.currency).toBe("");
    expect(v.amount).toBe("");
    expect(fromFields(fieldsFor(v))).toEqual({ success: true, data: v });
  });
  it("keeps monthly equivalents separate for each currency", () => {
    const s = totals([
      rec({ amount: "120", currency: "GBP", frequency: "yearly" }),
      rec({ amount: "30", currency: "EUR", frequency: "quarterly" }),
      rec({ amount: "3", currency: "GBP", frequency: "weekly" }),
      rec(),
    ]);
    expect(s.monthly).toEqual({ GBP: 23, EUR: 10 });
    expect(s.unpriced).toBe(1);
  });
  it("counts an imminent trial conversion but excludes trials and cancelled contracts from committed spend", () => {
    const s = totals(
      [
        rec({
          status: "trial",
          trialEnd: "2026-12-29",
          amount: "40",
          frequency: "monthly",
          currency: "GBP",
        }),
        rec({ status: "cancelled", due: "2026-12-10" }),
      ],
      "2026-11-29",
    );
    expect(s).toMatchObject({ active: 0, renewals: 1, monthly: {} });
  });
  it("keeps one-off receipts out of recurring discovery", () =>
    expect(discover("Shopping receipt", [["Amount", "GBP 70"]])).toBeNull());
  it("extracts only supported recurring evidence and never assigns an ambiguous currency", () => {
    expect(
      discover("Monthly subscription", [
        ["Provider", "Example"],
        ["Recurring price", "£14.99"],
        ["Renewal date", "2027-02-29"],
      ]),
    ).toEqual({
      product: "Monthly subscription",
      provider: "Example",
      frequency: "monthly",
      amount: "14.99",
      currency: "GBP",
    });
    expect(discover("Subscription invoice", [["Total", "$10.00"]])).not.toHaveProperty("amount");
  });
  it("requires meaningful provider and product agreement for duplicate suggestions", () => {
    expect(similar({ product: "A" }, { product: "A" })).toBe(false);
    expect(
      similar({ provider: " ABC ", product: "Cloud" }, { provider: "abc", product: "cloud" }),
    ).toBe(true);
  });
  it("labels recorded spend from dated payments and keeps forecast out of history", () => {
    const r = { id: "sub", value: rec({ currency: "GBP", amount: "20", frequency: "monthly" }) };
    const events = [
      {
        passport_id: "sub",
        kind: "payment",
        event_date: "2026-11-01",
        facts: { amount: "19", currency: "GBP" },
      },
      {
        passport_id: "other",
        kind: "payment",
        event_date: "2026-11-01",
        facts: { amount: "99", currency: "GBP" },
      },
    ];
    const s = spendInsights([r], events, "2026-11-29");
    expect(s.recorded).toEqual({ GBP: 19 });
    expect(s.trend).toEqual({ "2026-11": { GBP: 19 } });
    expect(s.summary.monthly).toEqual({ GBP: 20 });
  });
  it("does not count future or unrecorded payments as historical spend", () => {
    expect(
      spendInsights(
        [{ id: "sub", value: rec() }],
        [
          {
            passport_id: "sub",
            kind: "payment",
            event_date: "2027-08-01",
            facts: { currency: "GBP", amount: "10" },
          },
        ],
        "2026-11-29",
      ).recorded,
    ).toEqual({});
  });
  it("rejects unsupported links, impossible dates and impossible licence counts", () => {
    expect(() => rec({ cancellationUrl: "javascript:void(0)" })).toThrow();
    expect(() => rec({ due: "2026-02-30" })).toThrow();
    expect(() => rec({ seats: "5", activeSeats: "6" })).toThrow();
  });
});
describe("evidence for seat savings", () => {
  const value = rec({
    seats: "5",
    activeSeats: "3",
    amount: "100",
    seatPrice: "20",
    frequency: "monthly",
    currency: "GBP",
    usageDate: "2026-11-25",
    removableSeats: "yes",
  });
  const estimate = (changes: Record<string, string> = {}) =>
    spendInsights(
      [{ id: "licence", value: commitment.parse({ ...value, ...changes }) }],
      [],
      "2026-11-29",
    );
  it("uses an explicit price per removable licence and verified recent seat use", () => {
    expect(estimate().annualSavings).toEqual({ GBP: 480 });
    expect(estimate().opportunities[0]?.unused).toBe(2);
  });
  it("withholds estimates for flat rates, unknown or stale use and non-removable seats", () => {
    for (const change of [
      { seatPrice: "" },
      { usageDate: "2026-07-01" },
      { usageDate: "2026-12-01" },
      { amount: "10" },
      { removableSeats: "no" },
      { activeSeats: "" },
      { status: "trial" },
    ] as Record<string, string>[])
      expect(estimate(change).annualSavings).toEqual({});
  });
});
