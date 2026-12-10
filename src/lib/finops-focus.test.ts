import { describe, it, expect } from "vitest";
import { exportLocation, manifests, readDelivery } from "./finops-focus";
import type { Item } from "./finops";
const loc = exportLocation("eu-west-2/test-bucket/billing exports/test-export/");
const entry = {
  partition: "BILLING_PERIOD=2026-01",
  key: loc.root + "metadata/BILLING_PERIOD=2026-01/test-export-Manifest.json",
};
// Synthetic Snappy Parquet: 620 identical negative USD incurred charges with an AWS operation and region.
const bytes = Buffer.from(
  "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",
  "base64",
);
const delivery = {
  executionId: "test-1",
  exportArn: "arn:aws:bcm-data-exports:us-east-1:111122223333:export/test-export",
  dataFiles: [1, 2].map(
    (i) =>
      "s3://test-bucket/" +
      loc.root +
      "data/" +
      entry.partition +
      "/test-export-" +
      i +
      ".snappy.parquet",
  ),
  additionalInfo: { rowCount: 1240 },
};
function reader(manifest = delivery) {
  return async (path: string, headers: Record<string, string>) => {
    const modified = "Tue, 03 Feb 2026 09:00:00 GMT";
    if (path.endsWith(".json"))
      return new Response(JSON.stringify(manifest), { headers: { "last-modified": modified } });
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(headers["Range"]!)!;
    return new Response(bytes.subarray(Number(a), Number(b) + 1), {
      status: 206,
      headers: {
        etag: '"abc"',
        "last-modified": modified,
        "content-range": "bytes " + a + "-" + b + "/" + bytes.length,
      },
    });
  };
}
describe("AWS FOCUS deliveries", () => {
  it("reads all manifest files, retaining currency and credit signs in bounded batches", async () => {
    const rows: Item[] = [];
    const result = await readDelivery(
      loc,
      entry,
      reader(),
      async () => false,
      async (batch) => {
        expect(batch.length).toBeLessThanOrEqual(250);
        rows.push(...batch);
      },
    );
    expect(result).toMatchObject({ count: 1240, files: 2 });
    expect(new Set(rows.map((r) => r.ref)).size).toBe(1240);
    expect(rows[0]).toMatchObject({
      kind: "Incurred",
      amount: "-0.01",
      currency: "USD",
      region: "eu-west-2",
    });
  });
  it("skips a published checkpoint before requesting data files", async () => {
    let calls = 0;
    const read = reader();
    expect(
      await readDelivery(
        loc,
        entry,
        async (p, h) => {
          calls++;
          return read(p, h);
        },
        async () => true,
        async () => {},
      ),
    ).toBeNull();
    expect(calls).toBe(1);
  });
  it("rejects a cross-bucket object and an incomplete delivery", async () => {
    for (const m of [
      { ...delivery, dataFiles: ["s3://different-bucket/x.parquet"] },
      { ...delivery, additionalInfo: { rowCount: 2 } },
    ]) {
      await expect(
        readDelivery(
          loc,
          entry,
          reader(m),
          async () => false,
          async () => {},
        ),
      ).rejects.toThrow();
    }
  });
  it("follows listing pagination and ignores non-manifest keys", async () => {
    let pages = 0;
    const entries = [];
    for await (const e of manifests(
      loc,
      async () =>
        new Response(
          ++pages === 1
            ? "<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>next</NextContinuationToken></ListBucketResult>"
            : "<ListBucketResult><Contents><Key>" +
                entry.key +
                "</Key></Contents><IsTruncated>false</IsTruncated></ListBucketResult>",
        ),
    ))
      entries.push(e);
    expect(entries).toEqual([entry]);
    expect(pages).toBe(2);
  });
});
