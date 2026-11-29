import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";
const base = "https://matrixkeep-staging-web-893477687403.europe-west2.run.app";
const env = process.env;
assert.equal(env.APP_ENV, "staging");
assert.equal(new URL(env.SUPABASE_URL).hostname, "cdfpupivjjamhvmfcvry.supabase.co");
assert.match(env.QA_RUN, /^\d+$/);
const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});
const browser = await chromium.launch();
let phase = "setup";
const checks = [];
const verify = async (label, fn) => {
  phase = label;
  await fn();
  checks.push(label);
  console.log("PASS", label);
};
try {
  for (const audience of ["individual", "business"]) {
    const qaEmail = "metrixkeepai+spend-" + randomUUID() + "@gmail.com",
      password = randomUUID() + randomUUID();
    const created = await db.auth.admin.createUser({
      email: qaEmail,
      password,
      email_confirm: true,
      user_metadata: { account_type: audience, full_name: "Spend staging QA" },
    });
    assert.ok(!created.error && created.data.user);
    const user = created.data.user.id;
    const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
    try {
      assert.equal((await db.from("spend_qa_users").insert({ user_id: user })).error, null);
      const plan = audience === "individual" ? "home" : "business";
      assert.equal(
        (
          await db
            .from("profiles")
            .update({ account_type: audience, plan, plan_source: "admin" })
            .eq("id", user)
        ).error,
        null,
      );
      await verify(audience + " login", async () => {
        await page.goto(base + "/auth");
        await page.locator("form[data-interactive=true]").waitFor();
        await page.locator("input[type=email]").fill(qaEmail);
        await page.locator("input[type=password]").fill(password);
        await page.locator("form").getByRole("button", { name: "Sign in", exact: true }).click();
        await page.waitForURL(/\/app(?:\/|$)/);
      });
      const name = "QA recurring software";
      let passport;
      await verify(audience + " manual passport and reopen", async () => {
        await page.goto(base + "/app/subscriptions");
        await page.getByRole("button", { name: "Add manually" }).click();
        const dialog = page.getByRole("dialog");
        for (const [k, v] of [
          ["Provider", "Example software"],
          ["Product", name],
          ["Amount", "12.50"],
          ["Currency", "GBP"],
        ])
          await dialog.getByLabel(k, { exact: true }).fill(v);
        await dialog.getByLabel("Frequency", { exact: true }).selectOption("monthly");
        await dialog.getByLabel("Status", { exact: true }).selectOption("active");
        await dialog.getByLabel("Renewal date", { exact: true }).fill("2027-12-15");
        await dialog.getByRole("button", { name: "Save subscription" }).click();
        await page.getByRole("link").filter({ hasText: name }).click();
        await page.getByRole("heading", { name, exact: true }).waitFor();
        passport = page.url();
        await page.reload();
        await page.getByRole("heading", { name, exact: true }).waitFor();
      });
      await verify(audience + " payment history", async () => {
        await page.getByRole("button", { name: "Payments", exact: true }).click();
        await page.getByLabel("date", { exact: true }).fill("2026-11-01");
        await page.getByLabel("amount", { exact: true }).fill("12.50");
        await page.getByRole("button", { name: "Record payment" }).click();
        await page.getByText("Recorded spend · £12.50", { exact: true }).waitFor();
      });
      await verify(audience + " mobile passport", async () => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(passport);
        await page.getByRole("heading", { name, exact: true }).waitFor();
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        );
        const bytes = await page.screenshot();
        const path = "spend-staging-qa/" + env.QA_RUN + "/" + audience + "-mobile.png";
        assert.equal(
          (
            await db.storage
              .from("evidence")
              .upload(path, bytes, { contentType: "image/png", upsert: true })
          ).error,
          null,
        );
      });
      await verify(audience + " dashboard and linked renewal", async () => {
        await page.goto(base + "/app");
        await page.getByText("£12.50", { exact: true }).first().waitFor();
        await page.goto(base + "/app/renewals");
        await page.getByText(name, { exact: true }).first().waitFor();
      });
      await verify(audience + " native integration detail", async () => {
        for (const key of ["gmail", "outlook", "drive", "onedrive"]) {
          await page.goto(base + "/app/integrations/" + key);
          await page.locator("h1").first().waitFor();
          assert.ok(
            !(await page.getByText("We couldn’t find that record", { exact: true }).count()),
          );
        }
      });
    } finally {
      await page.close();
      await db.auth.admin.deleteUser(user);
    }
  }
} catch {
  console.error("Staging Spend QA failed during", phase);
  process.exitCode = 1;
} finally {
  await browser.close();
  console.log(JSON.stringify({ checks, run: env.QA_RUN }));
}
