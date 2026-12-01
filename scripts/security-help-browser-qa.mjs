import assert from "node:assert/strict";
import { chromium } from "playwright";
import { randomBytes } from "node:crypto";
const origin = "https://matrixkeep-staging-web-893477687403.europe-west2.run.app";
assert.equal(process.env.GITHUB_REF, "refs/heads/staging/membership-compatibility");
const browser = await chromium.launch();
try {
  for (const [name, email] of [
    ["INDIVIDUAL", "zaineluvathingal+matrixkeep-public-individual@gmail.com"],
    ["BUSINESS", "zaineluvathingal@gmail.com"],
  ]) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(origin + "/auth");
      const login = page.locator("form[data-interactive=true]");
      await login.locator("input[type=email]").fill(email);
      await login.locator("input[type=password]").fill(process.env[name + "_PASSWORD"]);
      await login.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL((url) => url.origin === origin && url.pathname.startsWith("/app"));
      await page.goto(origin + "/app/security");
      await page.getByText(email, { exact: true }).last().waitFor();
      const current = page.getByLabel("Current password", { exact: true }),
        next = page.getByLabel("New password", { exact: true }),
        confirm = page.getByLabel("Confirm new password", { exact: true }),
        submit = page.getByRole("button", { name: "Change password", exact: true });
      const generated = "Test!9" + randomBytes(25).toString("hex");
      await current.fill("DefinitelyIncorrect!" + randomBytes(12).toString("hex"));
      await next.fill(generated);
      await confirm.fill("mismatch");
      await submit.click();
      await page.getByText("The new passwords must match.").waitFor();
      await next.fill("short");
      await confirm.fill("short");
      await submit.click();
      await page.getByText(/Choose a different password/).waitFor();
      await next.fill(generated);
      await confirm.fill(generated);
      await submit.click();
      await page.getByText("Could not verify your current password.").waitFor();
      await page.getByRole("button", { name: "Send password reset email" }).click();
      await page.getByText("Check your email for password recovery instructions.").waitFor();
      await page.getByRole("button", { name: "Account menu" }).click();
      assert.equal(await page.getByRole("menuitem", { name: "Privacy", exact: true }).count(), 0);
      await page.goto(origin + "/app/help");
      await page.getByRole("heading", { name: "Getting started" }).waitFor();
      const search = page.getByRole("textbox", { name: "Search help articles" });
      await search.fill("coverage end date");
      await page.getByRole("link", { name: "Documents and warranties" }).click();
      await page.getByRole("heading", { name: "Documents and warranties" }).waitFor();
      await page.getByRole("link", { name: "Back to Help" }).click();
      await search.fill("no-such-topic-987968");
      await page.getByText(/No articles found/).waitFor();
      await search.fill("");
      for (const width of [390, 768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        for (const path of ["/app/help", "/app/security"]) {
          await page.goto(origin + path);
          await page
            .getByRole("heading", {
              name: path.endsWith("help") ? "Help & Support" : "Account security",
            })
            .waitFor();
          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          );
        }
      }
      await page.getByRole("button", { name: "Ask Sera", exact: true }).click();
      await page.getByRole("button", { name: "Close Sera" }).click();
      await page
        .getByRole("button", { name: "Add anything", exact: true })
        .filter({ visible: true })
        .first()
        .click();
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await page.goto(origin + "/app/billing");
      await page
        .getByText(/subscription/i)
        .first()
        .waitFor();
      await page.goto(origin + "/app/integrations");
      await page.getByRole("heading", { name: "Integrations", exact: true }).first().waitFor();
      console.log(
        name +
          " passed Help search, article, empty state, responsive layout, security validation, wrong current password and reset request.",
      );
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
