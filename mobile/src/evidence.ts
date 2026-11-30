import { db } from "./session";
import type { Media } from "./device";
type Saved = { id: string; title: string; section: string; relates_to?: string };
export async function finishCapture(
  user: string,
  ws: string | null,
  kept: Saved[],
  media: Media[],
  mode: string,
) {
  const first = kept[0];
  if (!first) return;
  const doc = kept.find((r) => r.section === "documents");
  const relationships: Record<string, string> = {
    warranties: "WARRANTY_FOR",
    insurance: "INSURANCE_FOR",
    renewals: "RENEWAL_FOR",
    maintenance: "MAINTENANCE_FOR",
    tasks: "TASK_FOR",
  };
  const links = kept.flatMap((r) => {
    const targets: { id: string; kind: string }[] = [];
    if (doc && r.id !== doc.id) targets.push({ id: doc.id, kind: "EXTRACTED_FROM" });
    const parent =
      r.relates_to &&
      kept.find(
        (p) => p.id !== r.id && p.title.trim().toLowerCase() === r.relates_to!.trim().toLowerCase(),
      );
    if (parent) targets.push({ id: parent.id, kind: relationships[r.section] ?? "RELATED_TO" });
    if (!doc && !targets.length && r.id !== first.id)
      targets.push({ id: first.id, kind: "SAME_SOURCE" });
    return targets.map((t) => ({
      source_item_id: r.id,
      target_item_id: t.id,
      relationship_type: t.kind,
      source_document_id: doc?.id ?? null,
      source_extraction_id: first.id,
      source_capture_type: mode,
      workspace_id: ws,
    }));
  });
  if (links.length) {
    const { error } = await db.from("record_links").upsert(links, {
      onConflict: "source_item_id,target_item_id,relationship_type",
      ignoreDuplicates: true,
    });
    if (error) throw Error("Your records were saved. Retry to finish linking them.");
  }
  const item = (doc ?? first).id;
  for (const file of media) {
    const blob = await (await fetch(file.url)).blob();
    const hash = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())),
      (n) => n.toString(16).padStart(2, "0"),
    ).join("");
    const name = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120) || "capture";
    const path = user + "/" + item + "/" + hash + "-" + name;
    const exists = () =>
      db
        .from("evidence_files")
        .select("id")
        .eq("item_id", item)
        .eq("path", path)
        .limit(1)
        .maybeSingle();
    const before = await exists();
    if (before.error) throw Error("Could not verify the attachment. Retry to finish saving.");
    if (before.data) continue;
    const bucket = db.storage.from("evidence");
    const uploaded = await bucket.upload(path, blob, { contentType: blob.type, upsert: false });
    if (
      uploaded.error &&
      !["409", "Duplicate", "ResourceAlreadyExists"].includes(
        String(uploaded.error.statusCode ?? uploaded.error.name),
      )
    )
      throw Error("Your records were saved. Reconnect and retry to attach the original.");
    const result = await db
      .from("evidence_files")
      .insert({ item_id: item, path, name, mime: blob.type, size: blob.size });
    if (result.error && !(await exists()).data)
      throw Error("Your records were saved. Retry to register the attachment.");
  }
}
