import type { Item } from "@/components/hv/data";

const tracked = new Set([
  "tasks",
  "maintenance",
  "services",
  "renewals",
  "warranties",
  "insurance",
  "documents",
  "contracts",
  "compliance",
  "subscriptions",
  "bills",
  "licences",
]);
export function workspaceAttention(
  added: Record<string, Item[]>,
  changes: { id: string; date: string; title: string; percent: number | null }[],
  today: string,
) {
  const end = new Date(Date.parse(today + "T00:00:00Z") + 30 * 86400000).toISOString().slice(0, 10);
  const cues = new Map<
    string,
    {
      id: string;
      t: string;
      d: string;
      a: string;
      tone: string;
      sec: string;
      item: string;
      date: string;
    }
  >();
  const put = (sec: string, i: Pick<Item, "id" | "title">, kind: string, date: string) => {
    const key = sec + "/" + i.id + "/" + kind + "/" + date;
    cues.set(key, {
      id: key,
      t: i.title,
      d: [kind, date].filter(Boolean).join(" · "),
      a: "View record",
      tone: date && date <= today ? "warning" : "primary",
      sec,
      item: i.id,
      date,
    });
  };
  for (const [sec, items] of Object.entries(added)) {
    if (!tracked.has(sec)) continue;
    for (const i of items) {
      const f = Object.fromEntries(i.fields.map(([k, v]) => [k.toLowerCase(), v]));
      if (/^(complete[d]?|done|archived|cancelled|closed)$/i.test(f["status"] ?? "")) continue;
      if (
        sec === "renewals" &&
        i.subtitle === "Subscription renewal" &&
        added["subscriptions"]?.some(
          (s) =>
            s.title === i.title &&
            s.fields.some(
              ([k, v]) => ["Trial end", "Renewal date"].includes(k) && v === f["renewal date"],
            ),
        )
      )
        continue;
      let dated = false;
      for (const [k, v] of Object.entries(f)) {
        if (
          !/^(trial end|renewal date|expiry date|expires on|end date|contract end|next payment|payment date|due date|next due|next service|next service date|reminder date|scheduled date|notice deadline)$/.test(
            k,
          ) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(v)
        )
          continue;
        dated = true;
        if (v <= end) put(sec, i, k[0]!.toUpperCase() + k.slice(1), v);
      }
      if (!dated && sec === "tasks") put(sec, i, "Open task", "");
    }
  }
  for (const c of changes)
    if (
      c.percent !== null &&
      c.percent > 0 &&
      c.date <= today &&
      Date.parse(today) - Date.parse(c.date) <= 30 * 86400000
    )
      put("subscriptions", c, "Price increase", c.date);
  return [...cues.values()].sort(
    (a, b) => (a.date || "9999").localeCompare(b.date || "9999") || a.id.localeCompare(b.id),
  );
}
