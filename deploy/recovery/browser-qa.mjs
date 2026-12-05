// Protected environment credentials belong to the named customer QA fixtures.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { hasExactGbp } from "../../src/lib/speech-facts.ts";

const target = process.env.APP_ENV;
assert.ok(["staging", "production"].includes(target));
const role = process.env.QA_ROLE;
assert.ok(["individual", "business"].includes(role));
const prod = target === "production";
const preview = process.env.QA_PREVIEW_RUN;
if (preview) assert.ok(!prod && /^\d+-\d+$/.test(preview));
const origin = prod
  ? "https://matrixkeep.com"
  : preview
    ? `https://membership-${preview}---matrixkeep-staging-web-msp44mt5hq-nw.a.run.app`
    : "https://matrixkeep-staging-web-893477687403.europe-west2.run.app";
const email = prod
  ? role === "business"
    ? "sain.sabu@talksandtalks.ai"
    : "sain.sabu41@gmail.com"
  : role === "business"
    ? "zaineluvathingal@gmail.com"
    : "zaineluvathingal+matrixkeep-public-individual@gmail.com";
const password = process.env.QA_PASSWORD;
const dir = mkdtempSync(join(tmpdir(), "matrixkeep-qa-"));
const ref = "MK-" + process.env.GITHUB_RUN_ID + "-" + process.env.GITHUB_RUN_ATTEMPT + "-" + role;
const results = [];
const report = (mode, status) => {
  results.push({ mode, status });
  console.log(mode, status);
  if (status.startsWith("QA ENVIRONMENT /")) {
    console.warn("::warning::Incomplete automated coverage for " + mode + ": " + status);
    process.exitCode ||= 2;
    return;
  }
  if (status !== "PASS" && status !== "EXPECTED ENTITLEMENT BLOCK") process.exitCode = 1;
};
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
async function reopenAsset(page, id, mode) {
  assert.ok(uuid.test(id));
  await page.goto(origin + "/app/assets/" + id);
  const field = page
    .locator("dl div")
    .filter({ has: page.getByText("Captured via", { exact: true }) });
  await field
    .locator("dd")
    .filter({ hasText: new RegExp("^" + mode + "$") })
    .waitFor();
  assert.equal(new URL(page.url()).pathname, "/app/assets/" + id);
  assert.ok((await page.locator("h1").last().innerText()).trim());
}
let browser;
async function run() {
  if (!password) {
    report("sign-in", "QA CREDENTIAL UNAVAILABLE");
    throw new Error("Protected " + target + " " + role + " QA credential unavailable");
  }
  if (!process.env.QA_REOPEN_IDS)
    execFileSync("python3", ["scripts/ai-benchmark-fixtures.py", dir, ref]);
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(origin + "/auth");
  const form = page.locator('form[data-interactive="true"]');
  await form.waitFor({ timeout: 45000 });
  if (password.length < 8 || password.length > 72) {
    report("sign-in", "QA CREDENTIAL FAILS LOGIN FORM VALIDATION");
    throw new Error("Protected QA password does not meet the customer form requirements");
  }
  await form.locator('input[type="email"]').fill(email);
  await form.locator('input[type="password"]').fill(password);
  const authResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/auth/v1/token",
  );
  await form.getByRole("button", { name: "Sign in", exact: true }).click();
  const login = await authResponse;
  if (!login.ok()) {
    report("sign-in", "SIGN-IN REJECTED (HTTP " + login.status() + ")");
    throw new Error("Customer sign-in failed");
  }
  await page.waitForURL((url) => url.origin === origin && url.pathname.startsWith("/app"));
  await page.goto(origin + "/app/profile");
  await page.waitForFunction(
    (expected) =>
      Array.from(document.querySelectorAll("input[disabled]")).some(
        (input) => input.value === expected,
      ),
    email,
  );
  if (process.env.QA_REOPEN_IDS) {
    assert.ok(prod && role === "business");
    const groups = JSON.parse(process.env.QA_REOPEN_IDS);
    assert.deepEqual(Object.keys(groups).sort(), ["Scan room", "Take photo"]);
    for (const [label, ids] of Object.entries(groups)) {
      assert.ok(Array.isArray(ids) && ids.length > 0 && ids.length <= 30);
      assert.equal(new Set(ids).size, ids.length);
      for (const id of ids) await reopenAsset(page, id, label);
      report(label + " reopen (" + ids.length + ")", "PASS");
    }
    return;
  }
  const imagesOnly = process.env.QA_IMAGES_ONLY === "true";
  if (prod && imagesOnly) {
    await page.goto(origin + "/app/security");
    await page.getByText(email, { exact: true }).last().waitFor();
    const menu = page.getByRole("button", { name: "Account menu" });
    await menu.click();
    const popup = page.getByRole("menu");
    await popup.getByText(email, { exact: true }).waitFor();
    await popup.getByText(role === "business" ? /· business/i : /Household · Individual/).waitFor();
    await popup.getByRole("menuitem", { name: "Security", exact: true }).waitFor();
    assert.equal(await popup.getByRole("menuitem", { name: "Privacy", exact: true }).count(), 0);
    const mask = [page.getByText(email, { exact: true }), popup.locator("p").first()];
    await page.screenshot({ path: role + "-profile.png", mask, animations: "disabled" });
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "detached" });
    await page.screenshot({
      path: role + "-security.png",
      mask: [page.getByText(email, { exact: true })],
      animations: "disabled",
    });
    await page.goto(origin + (role === "business" ? "/app/team" : "/app/family"));
    await page.getByRole("button", { name: "Invite member" }).waitFor();
  }
  if (prod && role === "business") {
    await page.goto(origin + "/app/billing");
    const meter = await page.getByText(/^Account AI captures/).innerText();
    const match = meter.match(/(\d+) \/ (\d+|Unlimited)/);
    assert.ok(match, "Internal QA capture meter unavailable");
    if (match[2] !== "Unlimited" && Number(match[2]) - Number(match[1]) < (imagesOnly ? 2 : 10)) {
      report("business suite", "QA ENVIRONMENT / ALLOWANCE LIMIT");
      throw new Error("Internal QA account needs sufficient available captures for this run");
    }
  }
  const state = await page.context().storageState();
  let receiptAsset, receiptDocument;
  const correctedReference = ref + "-REVIEWED";
  for (const [mode, label] of Object.entries({
    receipt: "Scan receipt",
    duplicate: "Scan receipt",
    en: "Speak",
    ml: "Speak",
    photo: "Take photo",
    document: "Upload document",
    room: "Scan room",
    email: "Import email",
  })) {
    if (imagesOnly && !["photo", "room"].includes(mode)) continue;
    const speech = mode === "en" || mode === "ml";
    if (mode === "ml" && !process.env.QA_HUMAN_AUDIO_PATH) {
      report(mode, "QA ENVIRONMENT / FIXTURE UNAVAILABLE");
      continue;
    }
    const file = mode === "ml" ? process.env.QA_HUMAN_AUDIO_PATH : join(dir, "en.wav");
    const client = await chromium.launch({
      args: speech
        ? [
            "--use-fake-device-for-media-stream",
            "--use-fake-ui-for-media-stream",
            "--use-file-for-fake-audio-capture=" + file + "%noloop",
          ]
        : [],
    });
    let phase = "allowance";
    try {
      const context = await client.newContext({
        storageState: state,
        permissions: speech ? ["microphone"] : [],
        timezoneId: "Europe/London",
      });
      const p = await context.newPage();
      await p.goto(origin + "/app/billing");
      const usage = await p.getByText(/^Account AI captures/).innerText();
      const quota = usage.match(/(\d+) \/ (\d+|Unlimited)/);
      assert.ok(quota);
      const remaining = quota[2] === "Unlimited" ? Infinity : Number(quota[2]) - Number(quota[1]);
      await p.goto(origin + "/app");
      if ((prod || imagesOnly) && role === "business") {
        await p.getByRole("button", { name: "Account menu" }).click();
        const menu = p.getByRole("menu");
        await menu.getByText(email, { exact: true }).waitFor();
        await menu.getByText(/· business/i).waitFor();
        await p.keyboard.press("Escape");
        await menu.waitFor({ state: "detached" });
      }
      await p
        .getByRole("button", { name: "Add anything", exact: true })
        .filter({ visible: true })
        .first()
        .click();
      await p.getByRole("button", { name: label, exact: true }).click();
      if (
        ["room", "email"].includes(mode) &&
        (await p.getByText(/^Not included in your .+ plan$/i).isVisible())
      ) {
        if (imagesOnly && role === "business") throw Error("Business capture unexpectedly gated");
        report(mode, "EXPECTED ENTITLEMENT BLOCK");
        continue;
      }
      if (remaining < (speech ? 2 : 1)) {
        report(mode, "QA ENVIRONMENT / ALLOWANCE LIMIT");
        continue;
      }
      phase = "capture";
      if (speech) {
        assert.equal(await p.getByRole("combobox", { name: /language/i }).count(), 0);
        await p.getByText("Detect automatically", { exact: true }).waitFor();
        await p.getByRole("button", { name: "Tap and speak" }).click();
        const stop = p.getByRole("button", { name: /Listening.*finish/ });
        await stop.waitFor();
        await new Promise((resolve) => setTimeout(resolve, statSync(file).size / 32 + 400));
        await stop.click();
        await p.waitForFunction(() => document.querySelector("textarea")?.value, null, {
          timeout: 105000,
        });
        await p.getByText("Original transcript", { exact: true }).click();
        const original = await p.locator("details[open] p").innerText();
        assert.ok(mode === "ml" ? /[\u0D00-\u0D7F]/u.test(original) : original.trim().length);
        const english = await p.locator("textarea").inputValue();
        assert.ok(hasExactGbp(english, mode === "ml" ? 599 : 65));
        if (mode === "ml")
          assert.ok(
            [
              /Dyson\s*V15/i,
              /vacuum/i,
              /currys/i,
              /today/i,
              /(?:two|2)[ -]years?|24 months/i,
            ].every((x) => x.test(english)),
          );
      } else if (mode === "email") {
        await p
          .locator("textarea")
          .fill(
            "From: Elm Appliances\nSubject: Your receipt " +
              ref +
              "\nOne Bosch TWK7203 kettle for GBP 65.00 on 18 March 2026.",
          );
      } else {
        const source = {
          room: "src/assets/auth-home.jpg",
          photo: "src/assets/passport-tv.jpg",
          document: join(dir, "receipt.pdf"),
          receipt: join(dir, "clear-receipt.jpg"),
          duplicate: join(dir, "clear-receipt.jpg"),
        };
        await p.locator("input[type=file]").setInputFiles(source[mode]);
      }
      phase = "review";
      await p.getByRole("button", { name: "Let the AI read it" }).click();
      const save = p.getByRole("button", { name: /Save \d+ record/ });
      // Distinguish an absent review from incomplete extraction; never print extracted content.
      try {
        await save.waitFor({ timeout: 100000 });
      } catch {
        if (["receipt", "duplicate"].includes(mode))
          console.log(mode, "sanitized receipt review: no saveable review appeared");
        throw Error("AI review did not become available");
      }
      const review = await p
        .locator("input,dd,dt")
        .evaluateAll((els) => els.map((e) => e.value ?? e.textContent).join(" "));
      if (["receipt", "document", "duplicate"].includes(mode)) {
        const checks = {
          reference: new RegExp(ref, "i").test(review),
          merchant: /elm appliances/i.test(review),
          model: /TWK7203/i.test(review),
          date: /2026-03-18/.test(review),
          amount: /65/.test(review),
        };
        const missing = Object.entries(checks)
          .filter(([, present]) => !present)
          .map(([field]) => field);
        if (missing.length)
          console.log(mode, "sanitized missing receipt fields:", missing.join(", "));
        assert.ok(missing.length === 0, "Expected receipt fixture fields were not all present");
      }
      if (mode === "photo") assert.match(review, /television|\bTV\b/i);
      if (mode === "room") assert.match(review, /sofa|chair|table/i);
      if (mode === "ml")
        assert.ok(
          /Dyson\s*V15/i.test(review) && /Currys/i.test(review) && hasExactGbp(review, 599),
        );
      if (mode === "receipt") {
        phase = "receipt field correction";
        const documentCard = p.locator("div.rounded-2xl.border.p-4").filter({
          has: p.locator('select option[value="documents"]:checked'),
        });
        const reference = documentCard.getByLabel("Reference", { exact: true });
        assert.equal(await reference.inputValue(), ref);
        await reference.fill(correctedReference);
        assert.equal(await reference.inputValue(), correctedReference);
      }
      phase = "save";
      const imageCapture = mode === "room" || mode === "photo";
      const inserted = [];
      const writeStatus = [];
      const expected = Number((await save.innerText()).match(/Save (\d+)/)?.[1]);
      if (imageCapture) {
        p.on("response", (response) => {
          if (
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === "/rest/v1/home_items"
          ) {
            writeStatus.push(response.status());
            if (response.ok()) inserted.push(response.json());
          }
        });
      }
      if (mode === "duplicate") {
        // Observe all requests made by the customer page across the cancel action.
        const writes = [];
        const onRequest = (request) => {
          if (["PUT", "PATCH", "POST", "DELETE"].includes(request.method()))
            writes.push(request.method());
        };
        const confirmDuplicate = async (accept) => {
          const handled = p.waitForEvent("dialog").then(async (dialog) => {
            const duplicate =
              dialog.type() === "confirm" &&
              /^This file was already uploaded as .+Save it again anyway\?$/.test(dialog.message());
            if (duplicate && accept) await dialog.accept();
            else await dialog.dismiss();
            assert.ok(duplicate, "Expected duplicate receipt confirmation");
          });
          await Promise.all([handled, save.click()]);
        };
        p.on("request", onRequest);
        await confirmDuplicate(false);
        assert.ok(await save.isVisible());
        p.off("request", onRequest);
        assert.equal(writes.length, 0, "Duplicate cancellation submitted a write");
        await confirmDuplicate(true);
      } else {
        p.once("dialog", async (d) => {
          if (
            ["photo", "room"].includes(mode) &&
            d.type() === "confirm" &&
            /^This file was already uploaded as /.test(d.message())
          )
            await d.accept();
          else await d.dismiss();
        });
        await save.click();
      }
      if (imageCapture) {
        phase = "persisted records";
        const deadline = Date.now() + 100000;
        while (inserted.length < expected && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        const rows = (await Promise.all(inserted)).flat();
        console.log(
          mode,
          "reviewed",
          expected,
          "written",
          rows.length,
          "HTTP",
          writeStatus.join(","),
        );
        if (rows.length !== expected) {
          const limit = await p.getByRole("heading", { name: /reached your .* limit/i }).count();
          const partial = await p.getByText(/record\(s\) couldn't be saved/).count();
          console.log(mode, "limit dialog", limit, "partial save notice", partial);
        }
        assert.ok(expected > 0 && rows.length === expected);
        assert.equal(new Set(rows.map((row) => row.id)).size, expected);
        phase = "reopen";
        const reader = await p.context().newPage();
        for (const row of rows) {
          if (row.section === "assets") await reopenAsset(reader, row.id, label);
          else {
            assert.ok(uuid.test(row.id));
            await reader.goto(origin + "/app/" + encodeURIComponent(row.section) + "/" + row.id);
          }
          await reader.getByRole("heading", { name: row.title, exact: true }).waitFor();
        }
        await reader.close();
        report(mode, "PASS");
        continue;
      }
      const result = p
        .locator("div.space-y-4")
        .filter({
          has: p.getByRole("button", { name: "Add more", exact: true }),
        })
        .filter({ has: p.locator("p.font-display").filter({ hasText: /^Saved to / }) })
        .last();
      phase = "save confirmation";
      await result.waitFor({ timeout: 100000 });
      phase = "saved record links";
      const links = await result
        .locator('a[href^="/app/"]')
        .evaluateAll((els) =>
          els.map((e) => [e.getAttribute("href"), e.querySelector("span")?.textContent]),
        );
      assert.ok(links.length);
      if (mode === "receipt")
        for (const route of ["assets", "documents", "warranties"])
          assert.ok(links.some(([url]) => url.startsWith("/app/" + route + "/")));
      phase = "reopen";
      for (const [url, title] of links) {
        await p.goto(origin + url);
        await p.getByText(title, { exact: true }).first().waitFor();
        if (mode === "receipt" && url.startsWith("/app/documents/")) {
          await p.getByText(correctedReference, { exact: true }).first().waitFor();
          receiptDocument = url;
        }
        if (mode === "receipt" && url.startsWith("/app/assets/")) receiptAsset = url;
        if (mode === "ml") {
          const saved = await p.locator("main").innerText();
          const date = await p.evaluate(() =>
            new Intl.DateTimeFormat("en-CA", {
              timeZone: "Europe/London",
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
            }).format(new Date()),
          );
          if (url.startsWith("/app/assets/"))
            assert.ok(
              /Dyson\s*V15/i.test(saved) &&
                /Currys/i.test(saved) &&
                hasExactGbp(saved, 599) &&
                saved.includes(date),
            );
          if (url.startsWith("/app/warranties/")) {
            const expiry = new Date(date + "T12:00:00Z");
            expiry.setUTCFullYear(expiry.getUTCFullYear() + 2);
            assert.ok(saved.includes(expiry.toISOString().slice(0, 10)));
          }
        }
      }
      if (mode === "ml")
        for (const route of ["assets", "warranties"])
          assert.ok(links.some(([url]) => url.startsWith("/app/" + route + "/")));
      report(mode, "PASS");
    } catch {
      report(mode, phase.toUpperCase() + " FAILED");
    } finally {
      await client.close();
    }
  }
  if (!imagesOnly && receiptAsset && receiptDocument) {
    // Independent acceptance on the actual fictional receipt and its linked asset.
    let passportPhase = "open fixture asset";
    try {
      await page.goto(origin + receiptAsset);
      await page.getByRole("button", { name: "Download passport", exact: true }).click();
      passportPhase = "choose HTML format";
      await page.getByRole("button", { name: "Select HTML format", exact: true }).click();
      passportPhase = "generate passport";
      await page.getByRole("button", { name: "Generate HTML Passport" }).click();
      await page.getByRole("heading", { name: "Your Digital Passport is ready" }).waitFor();
      passportPhase = "download passport";
      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download HTML", exact: true }).click();
      const download = await downloadPromise;
      assert.match(download.suggestedFilename(), /^matrixkeep-passport-.*\.html$/);
      const path = join(dir, "qa-passport.html");
      await download.saveAs(path);
      passportPhase = "open downloaded HTML";
      // Use an explicit isolated context: browser.newPage() owns its implicit context.
      const readerContext = await browser.newContext();
      try {
        const reader = await readerContext.newPage();
        await reader.goto(pathToFileURL(path).href);
        passportPhase = "verify downloaded fixture fields";
        const body = await reader.locator("body").innerText();
        assert.match(body, /TWK7203/i);
        assert.ok(body.includes(correctedReference), "Linked fictional receipt must be included");
      } finally {
        await readerContext.close();
      }
      report("digital passport (HTML download and reopen)", "PASS");
    } catch {
      console.log("Passport sanitized failure phase:", passportPhase);
      report("digital passport (HTML download and reopen)", "FAIL");
    }
    let seraPhase = "read initial usage";
    try {
      const seraUsed = async () => {
        await page.goto(origin + "/app/billing");
        const meter = page.getByText("Sera questions", { exact: true }).first();
        await meter.waitFor();
        const match = (await meter.locator("..").innerText()).match(
          /([0-9,]+)\s*\/\s*(?:[0-9,]+|Contracted)/,
        );
        assert.ok(match, "Sera usage meter unavailable");
        return Number(match[1].replaceAll(",", ""));
      };
      const before = await seraUsed();
      seraPhase = "open assistant";
      await page.goto(origin + receiptAsset);
      await page.getByRole("button", { name: "Ask Sera", exact: true }).click();
      await page
        .getByPlaceholder("Where's the receipt for the TV?")
        .fill(
          "What model is the kettle associated with receipt reference " + correctedReference + "?",
        );
      await page.getByRole("button", { name: "Send", exact: true }).click();
      seraPhase = "grounded response";
      const answer = page.locator("p.mr-8.bg-secondary").filter({ hasText: /TWK7203/i });
      await answer.waitFor({ timeout: 100000 });
      assert.match(await answer.innerText(), /TWK7203/i);
      const cited = await answer
        .locator("a")
        .evaluateAll((links) => links.map((a) => a.getAttribute("href")));
      assert.ok(
        cited.includes(receiptAsset) || cited.includes(receiptDocument),
        "Expected a citation to a QA record",
      );
      seraPhase = "verify usage increment";
      assert.equal(await seraUsed(), before + 1, "Sera question usage must be recorded");
      report("sera (grounded answer and usage)", "PASS");
    } catch {
      console.log("Sera sanitized failure phase:", seraPhase);
      report("sera (grounded answer and usage)", "FAIL");
    }
  } else if (!imagesOnly) {
    report(
      "digital passport (HTML download and reopen)",
      "QA ENVIRONMENT / RECEIPT FIXTURE UNAVAILABLE",
    );
    report("sera (grounded answer and usage)", "QA ENVIRONMENT / RECEIPT FIXTURE UNAVAILABLE");
  }
}
try {
  await run();
} finally {
  await browser?.close();
  rmSync(dir, { recursive: true, force: true });
  writeFileSync(
    "browser-" + target + "-" + role + ".json",
    JSON.stringify({ target, role, results }),
  );
}
