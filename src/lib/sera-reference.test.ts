import { describe, expect, it } from "vitest";
import { explicitReceiptReference } from "./sera-reference";

describe("Explicit receipt lookup", () => {
  it("preserves the complete printed identifier including punctuation and case", () => {
    expect(
      explicitReceiptReference("What model is associated with receipt reference MK-00421-A/09?"),
    ).toBe("MK-00421-A/09");
  });
  it("does not turn ordinary receipt questions into exact identifier filters", () => {
    expect(explicitReceiptReference("Find my receipt for the kettle")).toBeNull();
    expect(explicitReceiptReference("What is the receipt reference number?")).toBeNull();
  });
  it("accepts equivalent printed invoice or transaction identifiers", () => {
    expect(explicitReceiptReference("What is on invoice number: INV-002?")).toBe("INV-002");
    expect(explicitReceiptReference("Find transaction id TX/93")).toBe("TX/93");
  });
});
