import { chromium } from "playwright";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
const origin = "https://matrixkeep-staging-web-893477687403.europe-west2.run.app";
assert.equal(process.env.GITHUB_REF, "refs/heads/staging/membership-compatibility");
assert.match(process.env.GITHUB_RUN_ID, /^\d+$/);
const browser = await chromium.launch();
try {
  await Promise.all(
    ["individual", "business"].map(async (audience) => {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      let phase = "create fixture";
      try {
        await page.goto(origin + "/auth");
        const conf = await page.evaluate(() => window.__MATRIXKEEP_PUBLIC__);
        assert.equal(conf.VITE_SUPABASE_URL, "https://cdfpupivjjamhvmfcvry.supabase.co");
        const db = createClient(conf.VITE_SUPABASE_URL, conf.VITE_SUPABASE_PUBLISHABLE_KEY, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const email =
          "metrixkeepai+security-" +
          audience +
          "-" +
          process.env.GITHUB_RUN_ID +
          "-" +
          process.env.GITHUB_RUN_ATTEMPT +
          "@gmail.com";
        const secret = () => "Tmp!9" + randomBytes(25).toString("base64url");
        const old = secret(),
          replacement = secret();
        const created = await db.auth.signUp({
          email,
          password: old,
          options: {
            emailRedirectTo: origin + "/app",
            data: {
              account_type: audience,
              full_name: "Security QA",
              ...(audience === "business" ? { org_name: "Security QA" } : {}),
            },
          },
        });
        assert(!created.error);
        console.log(audience + " fixture confirmation requested");
        phase = "confirmed fixture sign-in";
        let confirmed = false;
        for (let i = 0; i < 30; i++) {
          await new Promise((done) => setTimeout(done, 20000));
          const login = await db.auth.signInWithPassword({ email, password: old });
          if (!login.error) {
            confirmed = true;
            break;
          }
          if (login.error.code !== "email_not_confirmed")
            throw Error("Staging fixture authentication failed");
        }
        assert(confirmed);
        const form = page.locator("form[data-interactive=true]");
        await form.locator("[type=email]").fill(email);
        await form.locator("[type=password]").fill(old);
        await form.getByRole("button", { name: "Sign in", exact: true }).click();
        await page.waitForURL((url) => url.origin === origin && url.pathname.startsWith("/app"));
        await page.goto(origin + "/app/security");
        await page.getByText(email, { exact: true }).last().waitFor();
        phase = "password replacement";
        await page.getByLabel("Current password", { exact: true }).fill(old);
        await page.getByLabel("New password", { exact: true }).fill(replacement);
        await page.getByLabel("Confirm new password", { exact: true }).fill(replacement);
        await page.getByRole("button", { name: "Change password", exact: true }).click();
        await page.getByText("Your password has been changed.").waitFor();
        phase = "credential verification";
        assert.equal(
          (await db.auth.signInWithPassword({ email, password: old })).error?.code,
          "invalid_credentials",
        );
        assert(!(await db.auth.signInWithPassword({ email, password: replacement })).error);
        phase = "recovery";
        await page.getByRole("button", { name: "Send password reset email" }).click();
        await page.getByText("Check your email for password recovery instructions.").waitFor();
        console.log(audience + " password changed, old rejected, new accepted, recovery requested");
      } catch {
        throw Error(audience + " failed at " + phase);
      } finally {
        await ctx.close();
      }
    }),
  );
} finally {
  await browser.close();
}
