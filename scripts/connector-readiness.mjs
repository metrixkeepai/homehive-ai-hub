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
    if (ready && process.env.CHECK_CONSENT_START === "true" && (await connect.isVisible())) {
      const google = ["gmail", "drive", "gcal"].includes(slug);
      // Only start fresh consent. Never approve a provider grant in unattended CI.
      const [popup] = await Promise.all([page.waitForEvent("popup"), connect.click()]);
      try {
        await popup.waitForURL(
          (u) =>
            google
              ? u.hostname === "accounts.google.com"
              : ["login.microsoftonline.com", "login.live.com"].includes(u.hostname),
          { timeout: 20000 },
        );
        await popup.locator("body").waitFor();
        await popup
          .getByText(/sign in|choose an account|error|access blocked|pick an account/i)
          .first()
          .waitFor({ timeout: 15000 })
          .catch(() => {});
        const body = await popup.locator("body").innerText();
        const error = body.match(
          /AADSTS\d+|redirect_uri_mismatch|invalid_client|deleted_client|invalid_scope|access_denied|unauthorized_client/i,
        )?.[0];
        if (error || /access blocked|application was not found|invalid request/i.test(body)) {
          console.log(slug, "provider rejected request", error || "access blocked");
          failed.push(slug);
        } else if (/sign in|choose an account|pick an account/i.test(body)) {
          console.log(slug, "provider account selection or sign-in reached");
        } else {
          console.log(slug, "provider screen unrecognised");
          failed.push(slug);
        }
      } catch {
        console.log(slug, "provider account selection unavailable");
        failed.push(slug);
      } finally {
        await popup.close().catch(() => {});
      }
    }
  }
  assert.equal(failed.length, 0, "Unavailable production integrations: " + failed.join(", "));
} finally {
  await browser.close();
}
