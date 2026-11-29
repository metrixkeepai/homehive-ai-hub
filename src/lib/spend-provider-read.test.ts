import { describe, expect, it, vi } from "vitest";
import { readProvider } from "./spend-provider-read";
describe("staging connector reads", () => {
  it("accepts only test-mode Stripe balances and creates no spending evidence", async () => {
    await expect(
      readProvider("stripe-api-key", async () => ({ object: "balance", livemode: false })),
    ).resolves.toEqual([]);
    await expect(
      readProvider("stripe-api-key", async () => ({ object: "balance", livemode: true })),
    ).rejects.toThrow();
  });
  it("does not interpret a Slack workspace as a paid subscription", async () => {
    await expect(
      readProvider("slack", async () => ({ ok: true, team: { id: "T1" } })),
    ).resolves.toEqual([]);
  });
  it("rejects ambiguous accounting tenants before reading invoices", async () => {
    const id = "dda683f2-0f5e-4d42-b236-309302089595";
    const read = vi.fn().mockResolvedValue([{ tenantId: id }, { tenantId: id }]);
    await expect(readProvider("xero", read)).rejects.toThrow("one Xero");
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("returns only evidenced repeating payables with a tenant-scoped key", async () => {
    const id = "dda683f2-0f5e-4d42-b236-309302089595";
    const invoice = {
      RepeatingInvoiceID: id,
      Status: "AUTHORISED",
      Contact: { Name: "Demo vendor" },
      Schedule: { Period: 3, Unit: "MONTHLY" },
      CurrencyCode: "GBP",
      Total: 36,
    };
    const read = vi
      .fn()
      .mockResolvedValueOnce([{ tenantId: id }])
      .mockResolvedValueOnce({
        RepeatingInvoices: [
          { ...invoice, Type: "ACCREC" },
          { ...invoice, Type: "ACCPAY" },
        ],
      });
    const rows = await readProvider("xero", read);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: "xero:" + id + ":" + id,
      facts: { frequency: "quarterly", amount: "36", currency: "GBP" },
    });
  });
});
