import { amountText } from "./spend";
import { spendInsights } from "./spend-insights";
import { scopedInsights, spendRollout } from "./spend.server";
export async function spendAnswer(
  question: string,
  user: string,
  ws: string | null,
  property: string | null,
) {
  if (
    !/subscription|recurring|saas|possible savings|paying each month|how much have i paid|services increased/i.test(
      question,
    ) ||
    !(await spendRollout(user))
  )
    return null;
  const { rows, events, canOptimise } = await scopedInsights(user, ws, property);
  const q = question.toLowerCase();
  const department = rows
    .map((r) => r.value.department)
    .find((v) => v && q.includes(v.toLowerCase()));
  const provider = rows.map((r) => r.value.provider).find((v) => v && q.includes(v.toLowerCase()));
  let matching = rows.filter(
    (r) =>
      (!department || r.value.department === department) &&
      (!provider || r.value.provider === provider),
  );
  if (/department/.test(q) && !department) matching = [];
  if (/have i paid/.test(q) && !provider) matching = [];
  if (/belong to my home/.test(q) && !property)
    return { reply: "Choose a property to see the commitments linked to it.", refs: [] };
  const now = new Date();
  const insights = spendInsights(matching, events, now.toISOString().slice(0, 10));
  const fmt = (m: Record<string, number>) =>
    Object.entries(m)
      .map(([c, n]) => amountText(n, c))
      .join(" and ");
  let reply = "";
  let ids = matching.map((r) => r.id);
  if (/renew/.test(q)) {
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
      .toISOString()
      .slice(0, 7);
    const upcoming = insights.upcoming.filter(
      (x) => !q.includes("next month") || x.date.startsWith(next),
    );
    ids = upcoming.map((x) => x.id);
    reply =
      upcoming.map((x) => x.title + " · " + x.date).join(", ") ||
      "No matching renewal date has been recorded.";
  } else if (/increased|price change/.test(q)) {
    const changes = insights.changes.filter(
      (x) => !q.includes("increased") || Number(x.percent) > 0,
    );
    ids = changes.map((x) => x.id);
    reply =
      changes.map((x) => x.title + " · " + x.before + " → " + x.after).join(", ") ||
      "No matching price changes have been recorded.";
  } else if (/savings/.test(q) && canOptimise && insights.opportunities.length) {
    ids = insights.opportunities.map((x) => x.id);
    reply =
      fmt(insights.annualSavings) +
      " in possible annual savings at renewal from removable, unused licences. Review seat usage before making changes.";
  } else if (/duplicat|savings/.test(q)) {
    ids = insights.duplicates;
    reply = ids.length
      ? "There are " + ids.length + " possible duplicates to review. Savings require confirmation."
      : "There is insufficient evidence to estimate savings.";
  } else if (/have i paid/.test(q)) {
    reply = fmt(insights.recorded)
      ? fmt(insights.recorded) + " in recorded payments."
      : "No matching payment evidence has been recorded.";
  } else {
    reply = fmt(insights.summary.monthly)
      ? fmt(insights.summary.monthly) + " per month across confirmed commitments."
      : "No matching confirmed recurring amount is available.";
  }
  return {
    reply,
    refs: matching
      .filter((r) => ids.includes(r.id))
      .slice(0, 20)
      .map((r) => ({ id: r.id, section: "subscriptions", title: r.value.product })),
  };
}
