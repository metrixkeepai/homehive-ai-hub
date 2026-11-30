import test from "node:test";
import assert from "node:assert/strict";
import { authReturn } from "../src/auth-links.mjs";
test("password recovery, verification and sign-in return exact single PKCE code", () => {
  const origin = "https://matrixkeep.com",
    id = "com.matrixkeep.app";
  for (const kind of ["reset", "signin", "verify"]) {
    for (const url of [origin + "/mobile/auth/" + kind, id + "://auth/" + kind]) {
      assert.deepEqual(authReturn(url + "?code=returned", origin, id), { kind, code: "returned" });
      for (const suffix of ["", "?code=", "?code=a&code=b", "?code=a#access_token=x"])
        assert.equal(authReturn(url + suffix, origin, id), null);
    }
  }
  assert.equal(authReturn("com.matrixkeep.app.staging://auth/reset?code=a", origin, id), null);
});
