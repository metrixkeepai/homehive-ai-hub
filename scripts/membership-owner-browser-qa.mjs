import assert from "node:assert/strict";
import { chromium } from "playwright";

assert.equal(process.env.GITHUB_REF, "refs/heads/staging/membership-compatibility");
const origin = "https://matrixkeep-staging-web-893477687403.europe-west2.run.app";
const recipient = "metrixkeepai+membership-qa-nov30@gmail.com";
const browser = await chromium.launch();
const failures = [];
try {
  for (const audience of ["individual", "business"]) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const email =
        audience === "business"
          ? "sain.sabu@talksandtalks.ai"
          : "zaineluvathingal+matrixkeep-public-individual@gmail.com";
      const password = process.env[audience.toUpperCase() + "_PASSWORD"];
      assert.ok(password, "Protected staging " + audience + " QA credential unavailable");
      await page.goto(origin + "/auth");
      const form = page.locator('form[data-interactive="true"]');
      await form.locator('input[type="email"]').fill(email);
      await form.locator('input[type="password"]').fill(password);
      await form.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL((url) => url.origin === origin && url.pathname.startsWith("/app"));
      await page.goto(origin + (audience === "individual" ? "/app/family" : "/app/team"));
      const invite = page.getByRole("button", { name: "Invite member" });
      await invite.waitFor();
      const existing = page.getByRole("link").filter({ hasText: recipient });
      if (await existing.count()) {
        await existing.click();
        await page.getByRole("button", { name: /resend/i }).click();
        await page.getByText("Invitation queued for delivery.").waitFor();
        console.log(audience + " owner resend passed");
      } else {
        const text = await page.locator("main").innerText();
        await invite.click();
        if (/1\s*\/\s*1 seats/.test(text)) {
          await page.getByRole("dialog").waitFor();
          assert.equal(await page.getByRole("button", { name: "Send invitation" }).count(), 0);
          console.log(audience + " seat limit gate passed");
        } else {
          const dialog = page.getByRole("dialog");
          await dialog.getByLabel("Name", { exact: true }).fill("Membership QA");
          await dialog.getByLabel("Email", { exact: true }).fill(recipient);
          await dialog.getByRole("button", { name: "Send invitation" }).click();
          await page.getByText("Invitation queued for delivery.").waitFor();
          console.log(audience + " owner invite passed");
        }
      }
    } catch (error) {
      failures.push(audience + ": " + error.message.split("\n")[0]);
    } finally {
      await context.close();
    }
  }
  assert.equal(failures.length, 0, failures.join(" | "));
} finally {
  await browser.close();
}
