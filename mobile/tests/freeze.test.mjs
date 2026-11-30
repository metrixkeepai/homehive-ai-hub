import test from "node:test";
import assert from "node:assert/strict";
import { modules, providers, recordLink } from "../src/manifest.mjs";
const origin = "https://matrixkeep.com",
  id = "0842d2fe-4c0a-4c06-8004-a8d6a2a3fc02";
test("V1 module catalogue is closed to unapproved modules", () => {
  assert.deepEqual(
    [...modules].sort(),
    "overview my-home locations rooms assets vehicles documents warranties renewals insurance maintenance tasks services family integrations profile notifications plan add sera digital-passport"
      .split(" ")
      .sort(),
  );
  assert.deepEqual(providers, ["gmail", "drive", "calendar", "outlook", "onedrive"]);
});
test("record links accept canonical approved records only", () => {
  assert.deepEqual(recordLink(origin + "/app/warranties/" + id, origin), {
    section: "warranties",
    id,
  });
  for (const path of [
    "/app/spend-commitments/",
    "/app/subscriptions/",
    "/app/bills/",
    "/app/subscription-passport/",
    "/app/plans/",
    "/app/nango/",
    "/app/__proto__/",
  ])
    assert.equal(recordLink(origin + path + id, origin), null);
  for (const link of [
    "https://matrixkeep.com.example/app/assets/" + id,
    origin + "/app/assets/" + id + "?x=1",
    origin + "/app/assets/not-an-id",
    "https://user@matrixkeep.com/app/assets/" + id,
    "http://matrixkeep.com/app/assets/" + id,
  ])
    assert.equal(recordLink(link, origin), null);
});
