import { db } from "./session";
import { recordSection, records } from "./manifest.mjs";
export type Entry = {
  id: string;
  section: string;
  title: string;
  subtitle: string;
  fields: [string, string][];
  created_at: string;
  property_id: string | null;
  workspace_id: string | null;
};
export type Proposal = {
  section: string;
  title: string;
  subtitle: string;
  fields: { label: string; value: string }[];
  relates_to?: string;
};
const columns = "id,section,title,subtitle,fields,created_at,property_id,workspace_id";
export function fields(raw: unknown): [string, string][] {
  return Array.isArray(raw)
    ? raw.filter(
        (v): v is [string, string] =>
          Array.isArray(v) && typeof v[0] === "string" && typeof v[1] === "string",
      )
    : [];
}
export async function loadEntries(user: string, ws: string | null): Promise<Entry[]> {
  const out: Entry[] = [];
  for (let start = 0; ; start += 400) {
    let q = db
      .from("home_items")
      .select(columns)
      .eq("user_id", user)
      .in("section", Object.keys(records));
    q = ws ? q.eq("workspace_id", ws) : q.is("workspace_id", null);
    const { data, error } = await q
      .order("created_at", { ascending: false })
      .order("id")
      .range(start, start + 399);
    if (error) throw Error("Could not load your workspace. Check your connection and retry.");
    for (const row of data)
      out.push({ ...row, subtitle: row.subtitle ?? "", fields: fields(row.fields) });
    if (data.length < 400) return out;
  }
}
export async function saveRecord(
  user: string,
  ws: string | null,
  row: Pick<Entry, "id" | "section" | "title" | "subtitle" | "fields"> & {
    property_id?: string | null;
  },
  create: boolean,
) {
  if (!recordSection(row.section) || !row.title.trim())
    throw Error("Choose a supported record and enter a title.");
  const body = {
    title: row.title.trim().slice(0, 200),
    subtitle: row.subtitle.trim().slice(0, 500),
    fields: row.fields,
  };
  if (create) {
    // The certified home_items_capacity trigger resolves entitlements and enforces limits atomically.
    const saved = await db
      .from("home_items")
      .insert({
        ...body,
        user_id: user,
        id: row.id,
        section: row.section,
        property_id: row.property_id ?? null,
        workspace_id: ws,
      })
      .select("id")
      .single();
    if (!saved.error) return;
    if (saved.error.code === "23505") {
      let same = db
        .from("home_items")
        .select("id")
        .eq("id", row.id)
        .eq("user_id", user)
        .eq("section", row.section);
      same = ws ? same.eq("workspace_id", ws) : same.is("workspace_id", null);
      if ((await same.maybeSingle()).data) return;
    }
    throw Error("Record could not be saved. Your draft is still open.");
  }
  let query = db
    .from("home_items")
    .update(body)
    .eq("id", row.id)
    .eq("user_id", user)
    .eq("section", row.section);
  query = ws ? query.eq("workspace_id", ws) : query.is("workspace_id", null);
  if ((await query.select("id").single()).error)
    throw Error("Record could not be updated. Retry after reconnecting.");
}
