import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = "https://matrixkeep.com";
const browser = await chromium.launch();
try {
  const password = process.env.INDIVIDUAL_PASSWORD;
  assert.ok(password, "QA account credential unavailable");
  const page = await browser.newPage();
  await page.goto(base + "/auth");
  await page.locator("form[data-interactive=true]").waitFor();
  await page.locator("input[type=email]").fill("sain.sabu41@gmail.com");
  await page.locator("input[type=password]").fill(password);
  await page.locator("form").getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/app(?:\/|$)/);
  const failed = [];
  for (const slug of ["gmail", "gcal", "drive", "outlook", "onedrive"]) {
    await page.goto(base + "/app/integrations/" + slug);
    const state = page.getByText(
      /^(Connect|Connected|Reconnect needed|Setup required|Temporarily unavailable|Status unavailable)$/,
    );
    const locked = page.getByText(/isn't included in your current plan$/);
    await state.or(locked).first().waitFor();
    if (await locked.isVisible()) {
      console.log(slug, "excluded by the published plan");
      continue;
    }
    const connect = page.getByRole("button", { name: "Connect", exact: true });
    const ready =
      (await connect.isEnabled({ timeout: 1500 }).catch(() => false)) ||
      (await page.getByText("Connected", { exact: true }).first().isVisible()) ||
      ((await page
        .getByRole("button", { name: /^Reconnect/ })
        .first()
        .isVisible()) &&
        (await page
          .getByRole("button", { name: /^Reconnect/ })
          .first()
          .isEnabled()));
    console.log(slug, ready ? "configured" : await state.first().innerText());
    if (!ready) failed.push(slug);
  }
  assert.equal(failed.length, 0, "Unavailable production integrations: " + failed.join(", "));
} finally {
  await browser.close();
}
