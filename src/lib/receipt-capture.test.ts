import { beforeEach, describe, expect, it, vi } from "vitest";
import { runExtraction } from "./capture.server";

const mocks = vi.hoisted(() => ({
  provider: vi.fn(),
  cache: vi.fn(),
  reserve: vi.fn(),
}));
vi.mock("./capture-media.server", () => ({ validateCaptureMedia: vi.fn() }));
vi.mock("./operation.server", () => ({
  allowanceAccount: async (actor: string) => actor,
  reserveOperation: mocks.reserve,
  reserveQualityRetry: vi.fn(),
}));
vi.mock("./openai.server", () => ({
  responseText: mocks.provider,
  AIProviderError: class extends Error {},
}));
vi.mock("./ai-cache.server", () => ({ cachedOperation: mocks.cache }));

const fictionalReference = "MK-00421-A/09";
const record = (reference?: string) => ({
  summary: "Fictional receipt fixture",
  records: [
    {
      section: "documents",
      title: "Fictional receipt",
      subtitle: "",
      relates_to: "",
      fields: [
        { label: "Document type", value: "Receipt" },
        { label: "Retailer", value: "Elm Appliances" },
        ...(reference ? [{ label: "Reference", value: reference }] : []),
      ],
    },
  ],
});
describe("Receipt reference fidelity", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.cache.mockImplementation(async (...args: unknown[]) =>
      (args[5] as () => Promise<unknown>)(),
    );
    mocks.reserve.mockResolvedValue("fixture-reservation");
  });
  it("requests literal reference transcription and invalidates the older receipt cache", async () => {
    mocks.provider.mockResolvedValue(JSON.stringify(record(fictionalReference)));
    const output = await runExtraction(
      {
        mode: "Scan receipt",
        text: "Fictional QA receipt",
        image: "data:image/jpeg;base64,fixture",
      },
      "fixture",
    );
    expect(mocks.provider).toHaveBeenCalledWith(
      expect.objectContaining({
        promptVersion: "capture-receipt-v2",
        instructions: expect.stringContaining("Preserve every letter, digit, leading zero"),
      }),
    );
    expect(mocks.cache.mock.calls[0]?.[3]).toBe("capture-receipt-v2");
    expect(output).toMatchObject({
      records: [
        { fields: expect.arrayContaining([{ label: "Reference", value: fictionalReference }]) },
      ],
    });
  });
  it("preserves genuinely unavailable reference fields as absent", async () => {
    mocks.provider.mockResolvedValue(JSON.stringify(record()));
    const output = await runExtraction(
      { mode: "Scan receipt", text: "No readable reference" },
      "fixture",
    );
    expect(
      "records" in output && output.records[0]?.fields.some((f) => f.label === "Reference"),
    ).toBe(false);
  });
  it("leaves the non-receipt capture cache and prompt unchanged", async () => {
    mocks.provider.mockResolvedValue(JSON.stringify(record()));
    await runExtraction({ mode: "Take photo", text: "Fictional fixture" }, "fixture");
    expect(mocks.cache.mock.calls[0]?.[3]).toBe("capture-v1-luna-sol-schema1");
    expect(mocks.provider.mock.calls[0]?.[0].instructions).not.toContain("RECEIPT FIDELITY RULES");
  });
});
