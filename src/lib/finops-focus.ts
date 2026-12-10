import { createHash } from "node:crypto";
import { DOMParser } from "@xmldom/xmldom";
import { parquetMetadataAsync, parquetReadObjects } from "hyparquet";
import { z } from "zod";
import { validate } from "./finops-read";
import type { Item } from "./finops";

const mb = 1024 * 1024;
const segment = /^[a-zA-Z0-9_. =-]+$/;
export function exportLocation(locator: string) {
  const [region, bucket, ...parts] = locator.split("/");
  if (
    parts.pop() !== "" ||
    !region ||
    !/^[a-z]{2}-[a-z]+-\d$/.test(region) ||
    !bucket ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
    !parts.length ||
    parts.some((p) => !segment.test(p) || p === "." || p === "..")
  )
    throw Error("Invalid AWS export folder");
  return { host: "https://s3." + region + ".amazonaws.com", bucket, root: parts.join("/") + "/" };
}
type Location = ReturnType<typeof exportLocation>;
type Read = (path: string, headers: Record<string, string>) => Promise<Response>;
const encodeKey = (key: string) => key.split("/").map(encodeURIComponent).join("/");
async function bounded(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) throw Error("Missing S3 response body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw Error("S3 response exceeded the processing budget");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks, size);
}
export async function* manifests(loc: Location, read: Read) {
  const prefix = loc.root + "metadata/";
  let token = "";
  const seen = new Set<string>();
  do {
    const query = new URLSearchParams({ "list-type": "2", prefix, "max-keys": "200" });
    if (token) query.set("continuation-token", token);
    const xml = (await bounded(await read("/" + loc.bucket + "?" + query, {}), 2 * mb)).toString(
      "utf8",
    );
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error("Invalid S3 listing");
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    if (doc.documentElement?.localName !== "ListBucketResult") throw Error("Invalid S3 listing");
    for (const elem of Array.from(doc.getElementsByTagName("Contents"))) {
      const key = elem.getElementsByTagName("Key")[0]?.textContent ?? "";
      const [partition, name, ...suffix] = key.slice(prefix.length).split("/");
      if (
        key.startsWith(prefix) &&
        partition &&
        /^BILLING_PERIOD=\d{4}-(0[1-9]|1[0-2])$/.test(partition) &&
        suffix.length === 0 &&
        name === loc.root.split("/").at(-2) + "-Manifest.json"
      )
        yield { key, partition };
    }
    if (doc.getElementsByTagName("IsTruncated")[0]?.textContent !== "true") break;
    token = doc.getElementsByTagName("NextContinuationToken")[0]?.textContent || "";
    if (!token || seen.has(token) || seen.size >= 1000) throw Error("Invalid S3 pagination");
    seen.add(token);
  } while (token);
}
const manifest = z.object({
  executionId: z.string().min(1),
  exportArn: z.string().startsWith("arn:aws:bcm-data-exports:"),
  dataFiles: z.array(z.string()),
  additionalInfo: z.object({ rowCount: z.number().int().nonnegative() }),
});
const required = [
  "ChargePeriodStart",
  "BillingPeriodStart",
  "BillingCurrency",
  "BilledCost",
  "BillingAccountId",
  "ServiceName",
  "ProviderName",
];
const optional = [
  "RegionId",
  "ResourceId",
  "SubAccountId",
  "SkuId",
  "ConsumedQuantity",
  "ConsumedUnit",
  "ChargeCategory",
  "ChargeClass",
  "x_ServiceCode",
  "x_Operation",
];
const date = (v: unknown) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
export async function readDelivery(
  loc: Location,
  entry: { key: string; partition: string },
  read: Read,
  alreadyImported: (id: string) => Promise<boolean>,
  stage: (items: Item[]) => Promise<void>,
) {
  const path = "/" + loc.bucket + "/" + encodeKey(entry.key);
  const response = await read(path, {});
  const publishedAt = Date.parse(response.headers.get("last-modified") || "");
  const raw = await bounded(response, 8 * mb);
  const snapshot = createHash("sha256").update(raw).digest("hex");
  if (await alreadyImported(snapshot)) return null;
  const m = manifest.parse(JSON.parse(raw.toString("utf8")));
  const prefix = "s3://" + loc.bucket + "/" + loc.root + "data/" + entry.partition + "/";
  const keys = new Set(m.dataFiles);
  if (keys.size !== m.dataFiles.length) throw Error("Repeated manifest file");
  let count = 0;
  for (const uri of keys) {
    const leaf = uri.slice(prefix.length);
    if (!uri.startsWith(prefix) || !/^[-\w.]+\.parquet$/.test(leaf))
      throw Error("Unexpected manifest file");
    const filePath =
      "/" + loc.bucket + "/" + encodeKey(uri.slice(("s3://" + loc.bucket + "/").length));
    const probe = await read(filePath, { Range: "bytes=0-3" });
    const length = /^bytes 0-3\/(\d+)$/.exec(probe.headers.get("content-range") || "");
    const etag = probe.headers.get("etag");
    const modified = Date.parse(probe.headers.get("last-modified") || "");
    if (!Number.isFinite(publishedAt) || !Number.isFinite(modified) || modified > publishedAt)
      throw Error("Awaiting matching AWS manifest");
    if (
      ![200, 206].includes(probe.status) ||
      !length ||
      !etag ||
      (await bounded(probe, 4)).toString() !== "PAR1"
    )
      throw Error("S3 ranged reads unavailable");
    const size = Number(length[1]);
    if (!Number.isSafeInteger(size) || size < 12) throw Error("Invalid Parquet length");
    const file = {
      byteLength: size,
      async slice(start: number, end = size) {
        if (start < 0 || end > size || end <= start || end - start > 64 * mb)
          throw Error("Invalid Parquet byte range");
        const r = await read(filePath, {
          Range: "bytes=" + start + "-" + (end - 1),
          "If-Match": etag,
        });
        if (
          ![200, 206].includes(r.status) ||
          r.headers.get("etag") !== etag ||
          r.headers.get("content-range") !== "bytes " + start + "-" + (end - 1) + "/" + size
        )
          throw Error("AWS data changed during import");
        const b = await bounded(r, end - start);
        if (b.length !== end - start) throw Error("Truncated Parquet range");
        return Uint8Array.from(b).buffer;
      },
    };
    const metadata = await parquetMetadataAsync(file);
    const names = new Set(metadata.schema.map((s) => s.name));
    if (required.some((c) => !names.has(c))) throw Error("Required FOCUS columns unavailable");
    const columns = [...required, ...optional.filter((c) => names.has(c))];
    let rowStart = 0;
    for (const group of metadata.row_groups) {
      const rows = Number(group.num_rows);
      const bytes = group.columns.reduce(
        (sum, c) =>
          sum +
          (c.meta_data && columns.includes(c.meta_data.path_in_schema[0]!)
            ? Number(c.meta_data.total_uncompressed_size)
            : 0),
        0,
      );
      if (rows > 500000 || bytes > 96 * mb)
        throw Error("Parquet row group exceeds worker memory budget");
      const objects = await parquetReadObjects({
        file,
        metadata,
        columns,
        rowStart,
        rowEnd: rowStart + rows,
      });
      if (objects.length !== rows) throw Error("Incomplete row group");
      for (let i = 0; i < objects.length; i += 250) {
        const batch = objects.slice(i, i + 250).map((r, index) => {
          if (date(r["BillingPeriodStart"]).slice(0, 7) !== entry.partition.slice(15))
            throw Error("Billing partition mismatch");
          if (typeof r["BilledCost"] !== "number" || !Number.isFinite(r["BilledCost"]))
            throw Error("Invalid billed cost");
          const ref =
            "aws-focus:" +
            createHash("sha256")
              .update(JSON.stringify([m.exportArn, entry.partition, leaf, rowStart + i + index]))
              .digest("hex");
          return validate({
            kind: "Incurred",
            ref,
            day: date(r["ChargePeriodStart"]),
            amount: r["BilledCost"].toFixed(12),
            currency: r["BillingCurrency"],
            account: r["BillingAccountId"],
            project: r["SubAccountId"] ?? undefined,
            service: r["ServiceName"],
            region: r["RegionId"] ?? undefined,
            resource: r["ResourceId"] ?? undefined,
            sku: r["SkuId"] ?? r["x_ServiceCode"] ?? undefined,
            quantity:
              typeof r["ConsumedQuantity"] === "number"
                ? r["ConsumedQuantity"].toFixed(12)
                : undefined,
            unit: r["ConsumedUnit"] ?? undefined,
            basis: [
              r["ProviderName"],
              "BilledCost",
              r["ChargeCategory"],
              r["ChargeClass"],
              r["x_Operation"],
            ]
              .filter(Boolean)
              .join(" · "),
          });
        });
        await stage(batch);
      }
      rowStart += rows;
      count += rows;
    }
  }
  if (count !== m.additionalInfo.rowCount) throw Error("FOCUS row count mismatch");
  const latest = await bounded(await read(path, {}), 8 * mb);
  if (!latest.equals(raw)) throw Error("AWS manifest changed during import");
  return { snapshot, count, files: keys.size };
}
