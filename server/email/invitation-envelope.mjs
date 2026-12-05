import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function settings(environment, recipient, dispatch, secret) {
  if (
    !["production", "staging"].includes(environment) ||
    !recipient ||
    !/^[a-f0-9-]{36}$/i.test(dispatch)
  )
    throw Error("Invalid invitation envelope context");
  if (!/^[A-Za-z0-9+/]{43}=$/.test(secret ?? ""))
    throw Error("Invalid invitation encryption configuration");
  return {
    key: Buffer.from(secret, "base64"),
    aad: Buffer.from(
      JSON.stringify(["membership-v1", environment, recipient.trim().toLowerCase(), dispatch]),
    ),
  };
}

export function sealInvitationPassword(password, environment, recipient, dispatch, secret) {
  const { key, aad } = settings(environment, recipient, dispatch, secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}

export function openInvitationPassword(payload, environment, recipient, dispatch, secret) {
  const { key, aad } = settings(environment, recipient, dispatch, secret);
  const bytes = Buffer.from(payload, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAAD(aad);
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
}
