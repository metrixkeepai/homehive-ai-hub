import { connect } from "node:http2";
import { createHash, sign } from "node:crypto";
import postgres from "postgres";
const env = process.env,
  origin = "https://matrixkeep-staging-mobile-api-893477687403.europe-west2.run.app";
if (
  env.APP_ENV !== "staging" ||
  env.APP_ORIGIN !== origin ||
  env.EXPECTED_SUPABASE_REF !== "cdfpupivjjamhvmfcvry"
)
  throw Error("Staging push configuration required");
const dbUrl = new URL(env.MOBILE_PUSH_DATABASE_URL);
if (!(
  dbUrl.hostname.includes("cdfpupivjjamhvmfcvry") ||
  decodeURIComponent(dbUrl.username).endsWith(".cdfpupivjjamhvmfcvry")
))
  throw Error("Staging database identity mismatch");
const db = postgres(dbUrl.href, {
  ssl: "verify-full",
  max: 1,
  idle_timeout: 5,
  connect_timeout: 10,
});
const title = "MatrixKeep",
  body = "You have an upcoming reminder.";
const base64url = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
async function apns(token, url, id) {
  const {
    MOBILE_APNS_KEY_ID: kid,
    MOBILE_APPLE_TEAM_ID: iss,
    MOBILE_APNS_P8: key,
    MOBILE_APNS_CHANNEL: channel,
  } = env;
  if (!kid || !iss || !key || !["development", "distribution"].includes(channel))
    throw Error("APNs configuration missing");
  const signingInput =
    base64url({ alg: "ES256", kid }) + "." + base64url({ iss, iat: Math.floor(Date.now() / 1000) });
  const jwt =
    signingInput +
    "." +
    sign("sha256", Buffer.from(signingInput), { key, dsaEncoding: "ieee-p1363" }).toString(
      "base64url",
    );
  const client = connect(
    channel === "development" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com",
  );
  try {
    await new Promise((resolve, reject) => {
      client.on("error", reject);
      const req = client.request({
        ":method": "POST",
        ":path": "/3/device/" + encodeURIComponent(token),
        authorization: "bearer " + jwt,
        "apns-topic": "com.matrixkeep.app.staging",
        "apns-push-type": "alert",
        "apns-collapse-id": id,
        "apns-expiration": String(Math.floor(Date.now() / 1000) + 3600),
      });
      req.setTimeout(12000, () => req.destroy(Error("Push timeout")));
      let status;
      req.on("response", (h) => {
        status = h[":status"];
      });
      req.on("error", reject);
      req.on("data", () => {});
      req.on("end", () => (status === 200 ? resolve() : reject(Error("APNs status " + status))));
      req.end(JSON.stringify({ aps: { alert: { title, body } }, url, eventId: id }));
    });
  } finally {
    client.close();
    client.destroy();
  }
}
async function fcm(token, url, id) {
  if (env.MOBILE_FIREBASE_PROJECT !== "matrixkeep-staging")
    throw Error("Staging Firebase project required");
  const identity = await fetch(
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
    {
      headers: { "Metadata-Flavor": "Google" },
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    },
  );
  if (!identity.ok) throw Error("FCM workload identity unavailable");
  const { access_token } = await identity.json();
  const r = await fetch("https://fcm.googleapis.com/v1/projects/matrixkeep-staging/messages:send", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    headers: { authorization: "Bearer " + access_token, "content-type": "application/json" },
    body: JSON.stringify({
      message: {
        token,
        notification: { title, body },
        data: { url, eventId: id },
        android: { notification: { tag: id } },
      },
    }),
  });
  if (!r.ok) throw Error("FCM status " + r.status);
}
try {
  const reminders =
    await db`select distinct d.token,d.platform,i.id,i.section,r.due from matrixkeep_mail.due_reminders r join public.home_items i on i.id=r.source_id join matrixkeep_mobile.devices d on d.user_id=i.user_id and d.environment='staging' where i.section in ('warranties','maintenance','insurance','documents') order by r.due,i.id`;
  let delivered = 0,
    failed = 0;
  for (const r of reminders) {
    const id = createHash("sha256").update([r.id, r.due, r.token].join("/")).digest("hex");
    const lease =
      await db`insert into matrixkeep_mobile.push_sent(id,lease_until) values(${id},now()+ interval '3 minutes') on conflict(id) do update set lease_until=excluded.lease_until where matrixkeep_mobile.push_sent.sent_at is null and matrixkeep_mobile.push_sent.lease_until<now() returning id`;
    if (!lease.length) continue;
    try {
      const url = origin + "/app/" + r.section + "/" + r.id;
      await (r.platform === "ios" ? apns : fcm)(r.token, url, id);
      await db`update matrixkeep_mobile.push_sent set sent_at=now() where id=${id}`;
      delivered++;
    } catch {
      failed++;
    }
  }
  await db`delete from matrixkeep_mobile.push_sent where lease_until<now()-interval '60 days'`;
  console.log(JSON.stringify({ delivered, failed }));
  if (failed) process.exitCode = 1;
} finally {
  await db.end();
}
