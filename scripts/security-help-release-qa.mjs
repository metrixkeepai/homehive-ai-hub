import assert from "node:assert/strict";
import { chromium } from "playwright";
import { randomBytes } from "node:crypto";
const production = process.env.APP_ENV === "production";
const origin = process.env.QA_ORIGIN;
assert.equal(process.env.GITHUB_REF, "refs/heads/main");
if (production) assert.equal(origin, "https://matrixkeep.com");
else
  assert.match(
    origin,
    /^https:\/\/membership-\d+-\d+---matrixkeep-staging-web-msp44mt5hq-nw\.a\.run\.app$/,
  );
const browser = await chromium.launch();
try {
  for (const [name, email] of [
    [
      "INDIVIDUAL",
      production
        ? "sain.sabu41@gmail.com"
        : "zaineluvathingal+matrixkeep-public-individual@gmail.com",
    ],
    ["BUSINESS", production ? "sain.sabu@talksandtalks.ai" : "zaineluvathingal@gmail.com"],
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
      const mask = [page.getByText(email, { exact: true })];
      await page.screenshot({ path: name + "-security.png", mask });
      for (const [label, input] of [
        ["current password", current],
        ["new password", next],
        ["confirm new password", confirm],
      ]) {
        await input.fill("visibility-check");
        await page.getByRole("button", { name: "Show " + label, exact: true }).click();
        assert.equal(await input.getAttribute("type"), "text");
        await page.getByRole("button", { name: "Hide " + label, exact: true }).click();
        assert.equal(await input.getAttribute("type"), "password");
        await input.fill("");
      }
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
      await page.getByRole("menuitem", { name: /security/i }).waitFor();
      await page.screenshot({ path: name + "-menu.png", mask });
      await page.goto(origin + "/app/help");
      await page.getByRole("heading", { name: "Getting Started" }).waitFor();
      for (const category of [
        "Getting Started",
        "Add Anything",
        "Properties and Assets",
        "Vehicles",
        "Documents",
        "Warranties",
        "Insurance",
        "Renewals",
        "Maintenance",
        "Tasks and Services",
        "Family and Team",
        "Sera AI",
        "Integrations",
        "Subscription and Billing",
        "Digital Passport",
        "Account and Security",
        "Troubleshooting",
      ]) {
        await page.getByRole("heading", { name: category, exact: true }).waitFor();
      }
      await page.screenshot({ path: name + "-help.png", fullPage: true });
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
