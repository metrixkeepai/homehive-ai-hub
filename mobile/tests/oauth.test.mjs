import test from "node:test";
import assert from "node:assert/strict";
import { callback } from "../src/links.mjs";
const origin = "https://matrixkeep.com",
  id = "com.matrixkeep.app",
  state = "s".repeat(42),
  query = "?state=" + state + "&code=returned-code";
test("Universal and custom return paths carry only the expected provider, state and code", () => {
  for (const provider of ["google", "microsoft"])
    for (const url of [origin + "/mobile/oauth/" + provider, id + "://oauth/" + provider])
      assert.deepEqual(callback(url + query, origin, id), {
        provider,
        state,
        code: "returned-code",
      });
});
test("Unrelated links, replay-shaped parameters, and cross-environment callbacks are rejected", () => {
  for (const u of [
    origin + ".example/mobile/oauth/google",
    "http://matrixkeep.com/mobile/oauth/google",
    "com.matrixkeep.app.staging://oauth/google",
    origin + "/api/oauth/google/return",
    id + "://oauth/other",
    "https://user@matrixkeep.com/mobile/oauth/google",
  ])
    assert.equal(callback(u + query, origin, id), null);
  for (const q of [
    query + "&state=" + state,
    query + "&code=second",
    query + "#token",
    query + "&error=denied",
    "?code=a",
  ])
    assert.equal(callback(origin + "/mobile/oauth/google" + q, origin, id), null);
});
