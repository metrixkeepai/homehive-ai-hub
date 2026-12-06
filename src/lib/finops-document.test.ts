import { expect, it } from "vitest";
import { choices, documentFor, privacyOptions } from "./finops-document";
import { project } from "./finops-views";

it("keeps billing identities and business allocations private even in headings and repeated fields", () => {
  const item = {
    kind: "Incurred" as const,
    day: "2026-11-01",
    ref: "PRIVATE-REF",
    amount: "8.13",
    currency: "GBP",
    account: "PRIVATE-ACCOUNT",
    project: "PRIVATE-PROJECT",
    resource: "PRIVATE-RESOURCE",
    service: "Compute",
    region: "London",
    basis: "Do not export private notes",
  };
  const p = project(
    [],
    [],
    [],
    [{ item, provider: "aws", source: "Manual", posted: item.day, id: "line" }],
    [],
    [],
  );
  const card = p.apps[0]!;
  const sections = choices("apps", card, card.rows, true).all;
  const doc = (s: string[], options: string[] = []) =>
    documentFor("apps", card, p, true, s, options);
  const result = doc(sections);
  expect(result.title).not.toContain("PRIVATE");
  expect(result.html).not.toContain("PRIVATE");
  expect(result.html).toContain("8.13");
  expect(result.html).toContain("London");
  expect(doc(["Financial overview"]).html).not.toContain("London");
  const expanded = doc(sections, [...privacyOptions]);
  for (const name of [item.account, item.ref, item.project, item.resource])
    expect(expanded.html).toContain(name);
  expect(expanded.html).not.toContain(item.basis);
  expect(() => doc(["Rooms"])).toThrow();
  expect(() => documentFor("apps", card, p, false, ["Sera financial insights"], [])).toThrow();
});
