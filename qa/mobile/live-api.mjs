import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const api = "https://matrixkeep-staging-mobile-api-893477687403.europe-west2.run.app";
const web = "https://matrixkeep-staging-web-893477687403.europe-west2.run.app";
const project = "https://cdfpupivjjamhvmfcvry.supabase.co";
const email = "metrixkeepai+mobile-review-v1@gmail.com";
const config = await (await fetch(web + "/matrixkeep-config.js", { redirect: "error" })).text();
const settings = JSON.parse(
  /^window\.__MATRIXKEEP_PUBLIC__=Object\.freeze\((\{[^\n]+\})\);\s*$/.exec(config)[1],
);
assert.equal(settings.VITE_SUPABASE_URL, project);
const db = createClient(project, settings.VITE_SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const login = await db.auth.signInWithPassword({
  email,
  password: process.env.MOBILE_QA_REVIEW_PASSWORD,
});
assert.equal(login.data.user?.user_metadata?.mobile_review_fixture, "v1");
const token = login.data.session.access_token;
async function call(op, body) {
  const res = await fetch(api + "/api/mobile/v1/" + op, {
    method: "POST",
    redirect: "error",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(115000),
  });
  if (!res.ok) throw Error("HTTP " + res.status);
  const data = await res.json();
  if (data.error) throw Error(String(data.error).slice(0, 140));
  return data;
}
async function test(name, fn) {
  try {
    await fn();
    console.log("PASS " + name);
  } catch (e) {
    console.log(
      "FAIL " +
        name +
        " " +
        String(e.message)
          .replace(/https?:\/\/\S+/g, "[url]")
          .slice(0, 160),
    );
    process.exitCode = 1;
  }
}
await test("health identity", async () => {
  const [live, ready] = await Promise.all(
    ["live", "ready"].map(async (k) => {
      const r = await fetch(api + "/health/" + k);
      assert.equal(r.status, 200);
      return r.json();
    }),
  );
  assert.equal(live.status, "ok");
  assert.match(live.source, /^[a-f0-9]{40}$/);
  assert.deepEqual(live, ready);
});
for (const op of ["getGoogleStatus", "msStatus"])
  await test(op, async () => assert.ok(await call(op, {})));
await test("Sera workspace retrieval", async () => {
  const r = await call("askSera", {
    workspaceId: null,
    messages: [{ role: "user", content: "How many assets are saved?" }],
  });
  assert.match(r.reply, /\b1\b|one/i);
});
for (const [name, file, mime, mode] of [
  ["receipt", "clear-receipt.jpg", "image/jpeg", "Scan receipt"],
  ["document", "receipt.pdf", "application/pdf", "Upload document"],
  ["photo", "photo.jpg", "image/jpeg", "Take photo"],
]) {
  await test(name + " extraction", async () => {
    const data = readFileSync(process.env.RUNNER_TEMP + "/mobile-fixtures/" + file);
    const r = await call("extractRecords", {
      mode,
      referenceDate: "2026-11-30",
      workspaceId: null,
      fileName: file,
      image: "data:" + mime + ";base64," + data.toString("base64"),
    });
    assert.ok(r.records?.length);
    if (name !== "photo") assert.match(JSON.stringify(r.records), /TWK7203|65/);
  });
}
for (const lang of ["en", "ml-human"])
  await test(
    "automatic speech " +
      lang +
      (lang === "en" ? " (synthetic audio)" : " (FLEURS human recording)"),
    async () => {
      const audio = readFileSync(
        process.env.RUNNER_TEMP + "/mobile-fixtures/" + lang + ".wav",
      ).toString("base64");
      const r = await call("transcribeToEnglish", { workspaceId: null, mime: "audio/wav", audio });
      assert.ok(r.original?.length > 4);
      if (lang === "ml-human") {
        assert.match(r.original, /[\u0d00-\u0d7f]/);
        assert.match(r.english, /highway|driving|road/i);
        assert.match(r.english, /Buffalo|Pittsburgh|Fairmont|Marion/i);
      }
    },
  );
for (const [provider, host, path] of [
  ["google_mail", "accounts.google.com", "google"],
  ["outlook", "login.microsoftonline.com", "microsoft"],
]) {
  await test(provider + " authorization request", async () => {
    const r = await call("mobileConnect", { provider });
    const u = new URL(r.authorizationUrl ?? r.url);
    assert.equal(u.hostname, host);
    assert.equal(u.searchParams.get("redirect_uri"), api + "/mobile/oauth/" + path);
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    const state = u.searchParams.get("state");
    assert.ok(state?.length >= 32);
    const cancel = new URL(u.searchParams.get("redirect_uri"));
    cancel.searchParams.set("state", state);
    cancel.searchParams.set("error", "access_denied");
    const back = await fetch(cancel, { redirect: "error" });
    assert.equal(back.status, 200);
    assert.ok(
      (await back.text()).includes(
        "com.matrixkeep.app.staging://oauth/" + path + "?state=" + state + "&amp;error=denied",
      ),
    );
  });
}
await db.auth.signOut({ scope: "local" });
