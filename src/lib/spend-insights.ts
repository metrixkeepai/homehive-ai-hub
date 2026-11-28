import { amountText, similar, totals, type Commitment } from "./spend";
type Row = { id: string; value: Commitment };
type Event = {
  passport_id: string;
  kind: string;
  event_date: string;
  facts: Record<string, string>;
};
export function spendInsights(rows: Row[], events: Event[], today: string) {
  const recorded: Record<string, number> = {},
    lastYear: Record<string, number> = {},
    trend: Record<string, Record<string, number>> = {};
  const cut = new Date(today + "T00:00:00Z");
  cut.setUTCFullYear(cut.getUTCFullYear() - 1);
  const start = cut.toISOString().slice(0, 10);
  const titles = new Map(rows.map((r) => [r.id, r.value.product]));
  const changes: {
    id: string;
    title: string;
    date: string;
    before: string;
    after: string;
    percent: number | null;
  }[] = [];
  for (const e of events) {
    if (!titles.has(e.passport_id)) continue;
    const c = e.facts["currency"];
    if (!c || !/^[A-Z]{3}$/.test(c) || e.event_date > today) continue;
    if (e.kind === "payment") {
      const raw = e.facts["amount"];
      if (!raw || !Number.isFinite(Number(raw))) continue;
      const n = Number(raw);
      recorded[c] = (recorded[c] ?? 0) + n;
      if (e.event_date > start) {
        lastYear[c] = (lastYear[c] ?? 0) + n;
        const month = e.event_date.slice(0, 7);
        const values = (trend[month] ??= {});
        values[c] = (values[c] ?? 0) + n;
      }
    }
    if (e.kind === "price_change") {
      const before = Number(e.facts["previous"]),
        after = Number(e.facts["current"]);
      if (Number.isFinite(before) && Number.isFinite(after))
        changes.push({
          id: e.passport_id,
          title: titles.get(e.passport_id)!,
          date: e.event_date,
          before: amountText(before, c),
          after: amountText(after, c),
          percent: before > 0 ? ((after - before) / before) * 100 : null,
        });
    }
  }
  const categories: Record<string, number> = {},
    duplicates: string[] = [];
  const seen = new Map<string, Commitment>();
  for (const r of rows) {
    if (r.value.status === "archived") continue;
    const category = r.value.category || "Uncategorised";
    categories[category] = (categories[category] ?? 0) + 1;
    const k = [r.value.provider, r.value.product]
      .map((s) => s.normalize("NFKC").trim().toLowerCase())
      .join("\u0000");
    if (seen.has(k) && similar(seen.get(k)!, r.value)) duplicates.push(r.id);
    seen.set(k, r.value);
  }
  const upcoming = rows
    .filter((r) => ["trial", "active"].includes(r.value.status))
    .map((r) => ({
      id: r.id,
      title: r.value.product,
      date: (r.value.status === "trial" ? r.value.trialEnd : "") || r.value.due,
    }))
    .filter((r) => r.date && r.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    recorded,
    lastYear,
    trend,
    categories,
    duplicates,
    changes,
    upcoming,
    summary: totals(
      rows.map((r) => r.value),
      today,
    ),
  };
}
