import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:4688";
const server = spawn(
  process.execPath,
  ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", "4688", "--strictPort"],
  {
    env: {
      ...process.env,
      APP_ENV: "staging",
      SUPABASE_URL: origin,
      SUPABASE_SERVICE_ROLE_KEY: "local-preview-only",
      VITE_SUPABASE_URL: origin,
      VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_local_preview",
    },
    stdio: "ignore",
  },
);
let browser;
try {
  let ready = false;
  for (let n = 0; n < 60; n++) {
    if (server.exitCode !== null) throw Error("The local feature preview stopped.");
    try {
      if ((await fetch(origin + "/subscriptions", { signal: AbortSignal.timeout(4000) })).ok) {
        ready = true;
        break;
      }
    } catch {
      /* Dev server may still be compiling. */
    }
    await delay(500);
  }
  assert.ok(ready, "The public preview did not start.");
  browser = await chromium.launch({ args: ["--disable-dev-shm-usage", "--disable-gpu"] });
  await mkdir("spend-preview-evidence", { recursive: true });
  for (const [width, height] of [
    [1440, 900],
    [768, 1024],
    [390, 844],
  ]) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
    await page.route("**/*", (r) =>
      new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
    );
    const navigation = await page.goto(origin + "/subscriptions", {
      waitUntil: "domcontentloaded",
    });
    assert.equal(navigation?.status(), 200);
    await page.getByRole("heading", { name: /Know everything you’re paying for/i }).waitFor();
    await page.getByRole("heading", { name: "Subscription Passports", exact: true }).waitFor();
    await page
      .getByRole("heading", { name: "Build your recurring-spend picture", exact: true })
      .waitFor();
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      "Horizontal overflow at " + width,
    );
    await page.screenshot({
      path: "spend-preview-evidence/subscriptions-" + width + ".png",
      animations: "disabled",
      scale: "css",
      timeout: 60000,
    });
    await page.close();
    console.log("Verified public subscriptions preview at " + width + " × " + height);
  }
} finally {
  await browser?.close();
  server.kill("SIGTERM");
}
