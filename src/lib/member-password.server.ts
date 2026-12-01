import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { sealInvitationPassword } from "../../server/email/invitation-envelope.mjs";

function settings() {
  const environment = process.env["APP_ENV"];
  const key = process.env["MEMBERSHIP_OUTBOX_KEY"];
  if (
    !environment ||
    !["staging", "production"].includes(environment) ||
    !key ||
    !/^[A-Za-z0-9+/]{43}=$/.test(key)
  )
    throw Error("Invitation configuration unavailable.");
  return { environment, key };
}

export function verifier(reference: string, password: string) {
  const { key, environment } = settings();
  return createHmac("sha256", Buffer.from(key, "base64"))
    .update(JSON.stringify(["member-password-v1", environment, reference, password]))
    .digest("hex");
}

export function prepareCredential(email: string, supplied?: string) {
  const { environment, key } = settings();
  const dispatch = randomUUID();
  const password = supplied ?? randomBytes(18).toString("base64url");
  return {
    _dispatch: dispatch,
    _verifier: verifier(dispatch, password),
    _envelope: sealInvitationPassword(password, environment, email, dispatch, key),
  };
}
