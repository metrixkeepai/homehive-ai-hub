import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { sealInvitationPassword, openInvitationPassword } from "./invitation-envelope.mjs";

test("each encrypted delivery is bound to its environment, recipient and dispatch", () => {
  const args = ["staging", "member@example.test", randomUUID(), randomBytes(32).toString("base64")];
  const password = randomBytes(18).toString("base64url");
  const envelope = sealInvitationPassword(password, ...args);
  assert.notEqual(sealInvitationPassword(password, ...args), envelope);
  assert.equal(openInvitationPassword(envelope, ...args), password);
  for (const [i, change] of [
    "production",
    "other@example.test",
    randomUUID(),
    randomBytes(32).toString("base64"),
  ].entries()) {
    const modified = [...args];
    modified[i] = change;
    assert.throws(() => openInvitationPassword(envelope, ...modified));
  }
  const damaged = Buffer.from(envelope, "base64");
  damaged[damaged.length - 1] ^= 1;
  assert.throws(() => openInvitationPassword(damaged.toString("base64"), ...args));
});
