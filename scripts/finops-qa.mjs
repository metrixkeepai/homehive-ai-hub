import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";
const base = process.env.PREVIEW;
if (base !== "https://matrixkeep-staging-web-893477687403.europe-west2.run.app")
  assert.match(base, /^https:\/\/finops-review---matrixkeep-staging-web-[a-z0-9.-]+\.run\.app$/);
const env = process.env;
assert.equal(env.APP_ENV, "staging");
assert.equal(new URL(env.SUPABASE_URL).hostname, "cdfpupivjjamhvmfcvry.supabase.co");
assert.match(env.QA_RUN, /^\d+$/);
const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});
const browser = await chromium.launch({ args: ["--disable-gpu", "--disable-dev-shm-usage"] });
async function saveScreenshot(page, filename) {
  if (env.TEST_CONNECT_INIT !== "true" && !filename.includes("-UI-")) return;
  const bytes = await page.screenshot({
    animations: "disabled",
    fullPage: !filename.includes("-UI-"),
    timeout: 60000,
  });
  const bucket = "spend-staging-qa";
  const existing = await db.storage.listBuckets();
  assert.ifError(existing.error);
  if (!existing.data.some((b) => b.id === bucket)) {
    assert.ifError(
      (
        await db.storage.createBucket(bucket, {
          public: false,
          allowedMimeTypes: ["image/png"],
          fileSizeLimit: 2 * 1024 * 1024,
        })
      ).error,
    );
  }
  const metadata = await db.storage.getBucket(bucket);
  assert.ifError(metadata.error);
  assert.equal(metadata.data.public, false);
  const path = env.QA_RUN + "/" + filename + ".png";
  if (env.RELAY === "true" && filename.includes("-UI-")) {
    const r = await db.from("finops_qa_media").upsert({ path, data: bytes.toString("base64") });
    if (r.error) console.warn("Private evidence transfer unavailable");
  }
  assert.equal(
    (await db.storage.from(bucket).upload(path, bytes, { contentType: "image/png", upsert: true }))
      .error,
    null,
  );
}
let phase = "setup";
let QApage,
  checkpoint = "";
const checks = [];
const verify = async (label, fn) => {
  phase = label;
  checkpoint = "";
  await fn();
  assert.ifError(
    (
      await db
        .from("release_qa_checks")
        .upsert(
          { run_id: "finops-" + env.QA_RUN, check_name: label, outcome: "PASS" },
          { onConflict: "run_id,check_name" },
        )
    ).error,
  );
  checks.push(label);
  console.log("PASS", label);
};
const independently = async (label, fn) => {
  try {
    await verify(label, fn);
  } catch (error) {
    process.exitCode = 1;
    const operation = String(error?.message).match(/^(?:locator|page)\.[a-zA-Z]+/)?.[0];
    assert.ifError(
      (
        await db.from("release_qa_checks").upsert(
          {
            run_id: "finops-" + env.QA_RUN,
            check_name: label,
            outcome: ["FAIL", checkpoint, operation].filter(Boolean).join(" · "),
          },
          { onConflict: "run_id,check_name" },
        )
      ).error,
    );
  }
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
      QApage = page;
      await page.route(/https:\/\/[^/]*stripe\.com\//, (route) => route.abort());
      const plan = audience === "individual" ? "plus" : "business";
      assert.ifError(
        (
          await db
            .from("profiles")
            .update({ account_type: audience, plan, plan_source: "admin" })
            .eq("id", user)
        ).error,
      );
      assert.equal(
        (await db.from("profiles").select("plan").eq("id", user).single()).data.plan,
        plan,
      );

      if (audience === "individual")
        assert.equal((await db.from("spend_qa_users").insert({ user_id: user })).error, null);
      await verify(audience + " login", async () => {
        await page.goto(base + "/auth");
        await page.locator("form[data-interactive=true]").waitFor();
        await page.locator("input[type=email]").fill(qaEmail);
        await page.locator("input[type=password]").fill(password);
        await page.locator("form").getByRole("button", { name: "Sign in", exact: true }).click();
        await page.waitForURL(/\/app(?:\/|$)/);
      });
      const go = async (p) => page.goto(base + "/app/" + p);
      const button = (name) => page.getByRole("button", { name, exact: true });
      const label = (name) => page.getByLabel(name, { exact: true });
      const find = (t) => page.getByText(t, { exact: true }).first().waitFor();
      const metric = (k, v) =>
        page
          .locator("dt")
          .filter({ hasText: k })
          .locator("..")
          .getByText(v, { exact: true })
          .first()
          .waitFor();
      const shot = async (name, width) => {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(300);
        await page
          .waitForFunction(
            () => document.documentElement.scrollWidth <= window.innerWidth + 1,
            null,
            { timeout: 4000 },
          )
          .catch(async () => {
            checkpoint +=
              " width " +
              width +
              " " +
              (await page.evaluate(
                () =>
                  Array.from(document.querySelectorAll("main *"))
                    .find((e) => e.getBoundingClientRect().right > innerWidth + 1)
                    ?.getAttribute("class")
                    ?.slice(0, 100) || "shell",
              ));
          });
        assert(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        );
        await saveScreenshot(page, audience + "-" + name + "-" + width);
      };
      await independently(audience + " sidebar and workspace rollout", async () => {
        const nav = page
          .getByRole("navigation", {
            name: audience === "business" ? "Business navigation" : "Individual navigation",
          })
          .first();
        await nav.getByRole("button", { name: "Spend & commitments" }).waitFor();
        for (const [slug, heading] of [
          ["subscriptions", "Subscriptions"],
          ["bills", "Bills & recurring payments"],
          ["spend-insights", "Spend insights"],
          ["integrations", "Integrations"],
        ]) {
          checkpoint = slug;
          await nav.locator('a[href="/app/' + slug + '"]').click();
          await page.getByRole("heading", { name: heading, exact: true }).first().waitFor();
          await page.reload();
          await page.getByRole("heading", { name: heading, exact: true }).first().waitFor();
          if (slug === "integrations") await page.getByPlaceholder("Search integrations").waitFor();
          await shot("UI-parity-" + slug, 1440);
        }
        for (const width of [390, 768, 1024, 1440]) await shot("UI-parity-hub", width);
      });
      await independently(audience + " scope and shared quota", async () => {
        const call = (proc, args) => db.rpc(proc, args);
        const usage = async () => {
          const r = await call("connected_app_usage", { _account: user });
          assert.ifError(r.error);
          return Number(r.data);
        };
        const before = await usage();
        const args = { _actor: user, _account: user, _workspace: null, _provider: "github-pat" };
        checkpoint = "unauthorised scope";
        const denied = await call("reserve_workspace_connection", {
          ...args,
          _account: randomUUID(),
        });
        assert(denied.error);
        const bad = await call("finops_post", {
          u: user,
          w: randomUUID(),
          p: "github",
          s: "Manual",
          items: [],
        });
        assert(bad.error);
        checkpoint = "reserve without contacting provider";
        const res = await call("reserve_workspace_connection", args);
        assert.ifError(res.error);
        try {
          assert.equal(await usage(), before + 1);
        } finally {
          assert.ifError(
            (
              await db
                .from("spend_connections")
                .delete()
                .eq("id", res.data)
                .eq("user_id", user)
                .eq("status", "pending")
            ).error,
          );
        }
        assert.equal(await usage(), before);
      });
      await independently(audience + " Hub and protected routes", async () => {
        await go("integrations");
        checkpoint = "hub";
        await page.getByPlaceholder("Search integrations").waitFor();
        await page.getByPlaceholder("Search integrations").fill("GitHub");
        await page.locator('a[href$="/app-github"]').first().waitFor();
        await shot("hub", 1440);
        const counter = async (name) =>
          Number(
            await page.getByText(name, { exact: true }).locator("..").locator("strong").innerText(),
          );
        const available = await counter("Available connectors");
        const catalogue = await db
          .from("finops_catalogue")
          .select("key")
          .eq("visible", true)
          .eq("absent", false)
          .contains("capabilities", ["AUTH"])
          .neq("tier", "Coming soon")
          .not("config_key", "is", null);
        assert.ifError(catalogue.error);
        const ready = new Set(
          catalogue.data.map((v) => (v.key === "github-pat" ? "github" : v.key)),
        ).size;
        assert(available >= ready && available <= ready + 6);
        await verify(
          audience + " eligible connectors " + available + " including " + ready + " Nango",
          async () => {},
        );
        assert.equal(await counter("Connected apps"), 0);
        await page.getByPlaceholder("Search integrations").fill("");
        await page.waitForTimeout(950);
        assert.equal(await counter("Available connectors"), available);
        await shot("all-apps", 1440);
        const fixture = await db.rpc("reserve_workspace_connection", {
          _actor: user,
          _account: user,
          _workspace: null,
          _provider: "github",
        });
        assert.ifError(fixture.error);
        const own = (query) => query.eq("id", fixture.data).eq("user_id", user);
        try {
          assert.ifError(
            (
              await own(
                db
                  .from("spend_connections")
                  .update({ status: "connected", remote_id: "fixture-" + randomUUID() }),
              )
            ).error,
          );
          await go("integrations");
          await page.getByPlaceholder("Search integrations").fill("GitHub");
          const card = page.locator('a[href$="/app-github"]').first();
          await card.getByText("Manage", { exact: true }).waitFor();
          assert.equal(await counter("Connected apps"), 1);
          assert.equal(await card.getByText("Connect", { exact: true }).count(), 0);
          await go("integrations/app-github");
          await find("Connected");
          await shot("connected-fixture", 1440);
        } finally {
          assert.ifError((await own(db.from("spend_connections").delete())).error);
        }
        for (const path of ["gmail", "outlook"]) {
          await go("integrations/" + path);
          await page
            .getByRole("heading", { name: new RegExp(path, "i") })
            .first()
            .waitFor();
          assert.equal(await page.getByText("Financial passport", { exact: true }).count(), 0);
        }
      });
      if (audience === "business" && env.RELAY === "true") {
        const list = await db
          .from("finops_catalogue")
          .select("key")
          .contains("capabilities", ["AUTH"])
          .eq("visible", true)
          .eq("absent", false)
          .neq("tier", "Coming soon")
          .not("config_key", "is", null)
          .order("key");
        assert.ifError(list.error);
        assert(list.data.length > 0 && list.data.length <= 64);
        // Check the genuine hosted document response but do not run consent scripts.
        await page.context().route("https://connect.nango.dev/**", async (route) => {
          try {
            const response = await route.fetch({ timeout: 7500, maxRedirects: 0 });
            await route.fulfill({
              status: response.status(),
              contentType: "text/plain",
              body: response.ok() ? "Hosted setup reached" : "Rejected",
            });
          } catch {
            await route.abort().catch(() => {});
          }
        });
        for (const { key } of list.data.filter(
          (v) => env.TEST_CONNECT_INIT === "true" || ["linear", "github"].includes(v.key),
        )) {
          await independently("Launch " + key, async () => {
            await go("integrations/app-" + key);
            let win;
            try {
              const connect = page.getByRole("button", {
                name: /^Connect( beta| with credentials)?$/,
              });
              await connect.waitFor({ timeout: 7000 });
              [win] = await Promise.all([
                page.waitForEvent("popup", { timeout: 8000 }),
                connect.click({ timeout: 6000, noWaitAfter: true }),
              ]);
              await win.waitForURL((url) => url.origin === "https://connect.nango.dev", {
                waitUntil: "commit",
                timeout: 11000,
              });
              await win.getByText("Hosted setup reached").waitFor({ timeout: 3000 });
            } finally {
              await Promise.race([
                win?.close({ runBeforeUnload: true }).catch(() => {}),
                new Promise((r) => setTimeout(r, 1200)),
              ]);
              assert.ifError(
                (
                  await db
                    .from("spend_connections")
                    .delete()
                    .eq("user_id", user)
                    .eq("provider", key)
                    .eq("status", "pending")
                ).error,
              );
            }
          });
        }
      }
      await independently(audience + " reconciliation and five tabs", async () => {
        await go("integrations/app-github");
        checkpoint = "finance";
        await find("Financial passport");
        await button("Evidence").click();
        await page.getByText("Confirm manual evidence").click();
        for (const [kind, ref, value, count] of [
          ["Payment", "A", "100", 1],
          ["Payment", "B", "20", 2],
          ["Payment", "B", "20", 2],
          ["Refund", "C", "5", 3],
          ["Outstanding", "D", "30", 4],
          ["Monthly", "E", "10", 5],
        ]) {
          checkpoint = kind + " " + ref;
          await page.locator("select[name=kind]").selectOption(kind);
          await label("Reference").fill(ref);
          await label("Gross amount").fill(value);
          await button("Confirm evidence").click();
          await page
            .getByText(new RegExp("first .*" + count + " records"))
            .first()
            .waitFor();
          if (ref === "B" && count === 2) await page.waitForTimeout(600);
        }
        await page.getByText("Confirm manual evidence").click();
        for (const tab of ["Evidence", "Related", "Activity", "AI insight", "Overview"]) {
          checkpoint = tab;
          await button(tab).click();
          for (const width of [390, 768, 1440]) await shot(tab.replace(" ", "-"), width);
        }
        await metric("Recorded net cash", "115.00");
        await metric("Outstanding", "30.00");
        await metric("12-month fixed forecast", "120.00");
      });
      await independently(audience + " dashboard", async () => {
        await go("spend-insights");
        await find("Spend by application");
        await metric("Recorded net cash", "£115.00");
        await metric("Outstanding", "£30.00");
        await shot("dashboard", 1440);
      });
      const popupDialog = page.getByRole("dialog");
      async function dismiss() {
        await page.keyboard.press("Escape");
        await popupDialog.waitFor({ state: "hidden" });
      }
      async function capture(name, width = 1440, bottom = false) {
        await page.setViewportSize({ width, height: width === 1440 ? 1380 : 860 });
        await page.waitForTimeout(350);
        if (await popupDialog.isVisible())
          await popupDialog.evaluate((d, end) => {
            d.scrollTop = end ? d.scrollHeight : 0;
            if (d.scrollWidth > d.clientWidth + 1) throw Error("Clipping");
          }, bottom);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await page.waitForTimeout(200);
        await saveScreenshot(page, audience + "-UI-" + name + "-" + width);
      }
      async function testPassport(name, amount, days, native = false) {
        checkpoint = name + " hero";
        await button("Download passport").first().waitFor();
        if (!native) await capture(name + "-hero");
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await button("Download passport").first().click();
        await find("Choose your format");
        await page.keyboard.press("Tab");
        assert(await popupDialog.evaluate((d) => d.contains(document.activeElement)));
        if (!native) {
          await label("Report type").selectOption("Financial Summary");
          assert(!(await label("Invoices and evidence").isChecked()));
          await label("Report type").selectOption("Full Financial Passport");
          await label("Activity summary").uncheck();
          await popupDialog.getByText("Privacy & sensitive information").click();
          if (name === "Subscription") {
            for (const w of [390, 768, 1440]) await capture("Download", w);
            await capture("Privacy", 390, true);
            await page.setViewportSize({ width: 1440, height: 900 });
          }
        }
        const valid = (t) => {
          assert(t.includes(amount));
          if (!native) {
            assert(!t.includes("Activity summary"));
            assert(!t.includes("PRIVATE-INV"));
            assert(!t.includes("INV-7"));
            if (name === "Provider") assert(!t.includes(" · QA"));
            if (name === "Subscription") assert(t.includes("1200.00"));
          }
        };
        for (const format of ["PDF", "Word", "HTML"]) {
          if (!native && name === "Subscription")
            await page.setViewportSize({
              width: format === "PDF" ? 390 : format === "Word" ? 768 : 1440,
              height: 860,
            });
          checkpoint = name + " " + format;
          await popupDialog.getByText(format, { exact: true }).first().click();
          await button("Generate " + format + " Passport").click();
          await button("Download " + format).waitFor();
          let bytes;
          if (format === "PDF") {
            const opening = page.waitForEvent("popup");
            await button("Download PDF").click();
            const printed = await opening;
            await printed.locator("h1").waitFor();
            valid(await printed.locator("body").innerText());
            bytes = await printed.pdf({ format: "A4", printBackground: true });
            assert.equal(bytes.subarray(0, 4).toString(), "%PDF");
            await printed.close();
          } else {
            const pending = page.waitForEvent("download");
            await button("Download " + format).click();
            bytes = await (await import("node:fs/promises")).readFile(await (await pending).path());
            if (format === "HTML" || native) valid(bytes.toString());
            else assert.equal(bytes.subarray(0, 2).toString(), "PK");
          }
          if (!native) {
            const ext = format === "Word" ? "docx" : format.toLowerCase();
            assert.ifError(
              (
                await db.from("finops_qa_documents").upsert({
                  path: env.QA_RUN + "/" + audience + "-UI-" + name + "." + ext,
                  data: bytes.toString("base64"),
                })
              ).error,
            );
          }
          await button("Generate another format").click();
        }
        await dismiss();
        checkpoint = name + " permissions";
        await button("Share passport").first().click();
        await button(days === 1 ? "24 hours" : days + " days").click();
        if (!native) {
          await label("Activity summary").uncheck();
          await page.waitForTimeout(4700);
          await capture(name + "-Share");
          if (name === "Bill") {
            await capture("Bill-Share", 390);
            await popupDialog.getByText("Privacy & sensitive information").click();
            await capture("Share-footer", 390, true);
          }
        }
        await button("Create secure link").click();
        checkpoint = name + " create";
        await button("Copy Link").click({ timeout: 12000 });
        const url = new URL(await page.evaluate(() => navigator.clipboard.readText()));
        checkpoint = name + " origin";
        assert(
          url.origin === base ||
            (native &&
              url.origin === "https://matrixkeep-staging-web-893477687403.europe-west2.run.app"),
        );
        checkpoint = name + " snapshot";
        const token = url.pathname.split("/").at(-1);
        const table = native ? "passport_shares" : "finops_links";
        const snapshot = async () => {
          const r = await db
            .from(table)
            .select("id,html,views,expires_at")
            .eq("token", token)
            .eq("user_id", user)
            .single();
          assert.ifError(r.error);
          return r.data;
        };
        const row = await snapshot();
        if (!native) {
          const r = await db
            .from("finops_links")
            .select("section,record,workspace_id,subscription")
            .eq("user_id", user)
            .eq("id", row.id)
            .single();
          assert.equal(
            r.data.section,
            { Bill: "bills", Subscription: "subscriptions", Provider: "apps" }[name],
          );
          if (name !== "Subscription") assert.equal(r.data.subscription, null);
          assert(r.data.record);
        }
        assert(Math.abs(Date.parse(row.expires_at) - Date.now() - days * 86400000) < 60000);
        checkpoint = name + " data";
        valid(row.html);
        checkpoint = name + " guest";
        const guest = await browser.newPage();
        try {
          await guest.goto(url.href);
          await guest.frameLocator("iframe").first().locator("h1").waitFor();
          valid(await guest.frameLocator("iframe").first().locator("body").innerText());
        } finally {
          await guest.close();
        }
        assert((await snapshot()).views >= 1);
        checkpoint = name + " history";
        await dismiss();
        await button("Share passport").first().click();
        await button("Revoke").waitFor();
        await button("Copy").click();
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), url.href);
        if (!native) await capture(name + "-History", 1440, true);
        await button("Revoke").click();
        await popupDialog
          .getByText(/Revoked/)
          .first()
          .waitFor();
        const denied = async (t) => {
          const r = await db.rpc("open_passport_share", { _token: t });
          assert.ifError(r.error);
          assert.equal(r.data.length, 0);
        };
        await denied(token);
        if (name === "Bill") {
          checkpoint = "controlled expiry";
          await popupDialog.getByText("Privacy & sensitive information").click();
          await label("Include private invoice and payment references").check();
          await button("Create secure link").click();
          await button("Copy Link").click();
          const t = new URL(await page.evaluate(() => navigator.clipboard.readText())).pathname
            .split("/")
            .at(-1);
          const r = await db
            .from(table)
            .update({ expires_at: new Date(Date.now() - 60000).toISOString() })
            .eq("user_id", user)
            .eq("token", t)
            .select("html")
            .single();
          assert(r.data?.html.includes("PRIVATE-INV"));
          await denied(t);
        }
        await dismiss();
        await page.setViewportSize({ width: 1440, height: 900 });
      }
      await independently(audience + " standalone bill passport", async () => {
        await go("bills");
        await button(audience === "business" ? "Add recurring payment" : "Add bill")
          .first()
          .click();
        for (const [k, v] of Object.entries({
          Supplier: "North Energy",
          "Bill title": "Energy invoice",
          Category: "Utilities",
          Reference: "PRIVATE-INV",
          Amount: "42.25",
          Currency: "EUR",
        }))
          await label(k).fill(v);
        await button("Confirm record").click();
        await page.getByRole("link").filter({ hasText: "Energy invoice" }).first().click();
        await testPassport("Bill", "42.25", 1);
      });
      await independently(audience + " connector actions", async () => {
        for (const [key, title] of [
          ["app-linear", "Linear"],
          ["app-github", "GitHub"],
          ["gmail", "Gmail"],
          ["outlook", "Outlook"],
          ["drive", "Google Drive"],
          ["onedrive", "OneDrive"],
          ["gcal", "Google Calendar"],
        ]) {
          checkpoint = key + " heading";
          await go("integrations/" + key);
          await page
            .getByRole("heading", { name: new RegExp(title, "i") })
            .first()
            .waitFor({ timeout: 30000 });
          checkpoint = key + " overview";
          await button("Overview").first().waitFor();
          if (key.startsWith("app-") || key === "gcal") {
            if (key.startsWith("app-")) {
              checkpoint = key + " financial panel";
              await find("Financial passport");
            }
            assert.equal(
              await page
                .getByText(
                  /^(Download passport|Share passport|Download or share financial passport)$/i,
                )
                .count(),
              0,
            );
          }
          if (audience === "individual") await capture("Connector-" + key);
        }
      });
      await independently(audience + " subscription creation", async () => {
        checkpoint = "subscription anchor";
        await go("subscriptions");
        await button("Add subscription").click();
        const dialog = page.getByRole("dialog");
        for (const [k, v] of [
          ["Provider", "Microsoft 365"],
          ["Product", "QA software"],
          ["Amount", "100.00"],
          ["Currency", "GBP"],
        ])
          await dialog.getByLabel(k, { exact: true }).fill(v);
        await dialog.getByRole("combobox", { name: /^Frequency/i }).selectOption("monthly");
        await dialog.getByRole("combobox", { name: /^Status/i }).selectOption("active");
        await dialog
          .getByLabel("Renewal date", { exact: true })
          .fill(new Date(Date.now() + 86400000 * 5).toISOString().slice(0, 10));
        await dialog.getByRole("button", { name: "Save subscription" }).click();
        await page.getByRole("link").filter({ hasText: "QA software" }).first().waitFor();
      });
      await independently(audience + " cloud exports", async () => {
        for (const [provider, name] of [
          ["aws", "AWS"],
          ["mk-azure-billing", "Microsoft"],
          ["mk-google-cloud-billing", "Google Cloud"],
        ]) {
          checkpoint = provider;
          await go("integrations/app-" + provider);
          await button("Evidence").click();
          await page.getByText("Import cloud billing export").click();
          const content = [
            {
              ProviderName: name,
              BillingAccountId: "QA",
              ServiceName: "Compute",
              ChargePeriodStart: new Date().toISOString(),
              BillingCurrency: "USD",
              BilledCost: "3.15",
              RegionId: "London",
            },
          ];
          await page
            .locator("input[type=file]")
            .last()
            .setInputFiles({
              name: "focus.json",
              mimeType: "application/json",
              buffer: Buffer.from(JSON.stringify(content)),
            });
          await button("Confirm 1 cost lines").click();
          await page.getByText(/first .*1 records/).waitFor();
          await button("Overview").click();
          await metric("Month incurred", "3.15");
          await metric("Recorded net cash", "Unavailable");
        }
      });
      await independently(audience + " Spend 2 payment reconciliation", async () => {
        checkpoint = "six payments";
        const anchor = await db
          .from("home_items")
          .select("id")
          .eq("user_id", user)
          .eq("section", "subscriptions")
          .single();
        assert.ifError(anchor.error);
        const id = anchor.data.id;
        assert.ifError(
          (
            await db.from("spend_events").insert(
              Array.from({ length: 6 }, (_, i) => ({
                id: randomUUID(),
                passport_id: id,
                kind: "payment",
                event_date: new Date(
                  Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - i - 1, 1),
                )
                  .toISOString()
                  .slice(0, 10),
                facts: { amount: "100", currency: "GBP", status: "recorded", source: "manual" },
              })),
            )
          ).error,
        );
        await go("subscriptions/" + id);
        await metric("Recorded spend", "£600.00");
        await metric("12-month fixed forecast", "£1,200.00");
        checkpoint = "add bill";
        await button("Add bill").click();
        await label("Bill title").fill("Software invoice");
        await label("Category").fill("Software");
        await label("Reference").fill("INV-7");
        await button("Confirm record").click();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        await go("bills");
        await page.getByRole("link").filter({ hasText: "Software invoice" }).first().click();
        checkpoint = "bill link";
        await metric("Outstanding balance", "£100.00");
        await page.reload();
        await metric("Outstanding balance", "£100.00");
        for (const [change, balance] of [
          ["Cancelled", "£0.00"],
          ["Disputed", "£100.00"],
          ["Confirmed", "£100.00"],
        ]) {
          checkpoint = change;
          page.once("dialog", (d) => d.accept());
          await label("Change bill status").selectOption(change);
          await metric("Outstanding balance", balance);
          await page
            .getByText(change === "Confirmed" ? "Upcoming" : change, { exact: true })
            .filter({ visible: true })
            .first()
            .waitFor();
        }
        for (const [action, ref, n, origin, open] of [
          ["Record payment", "TX7", "100", "Statement reviewed", "0"],
          ["Record payment", "TX7", "100", "Receipt reviewed", "0"],
          ["Record refund", "RF7", "20", "Manual confirmation", "0"],
        ]) {
          checkpoint = origin;
          if (action === "Record refund") {
            const invoice = page.url();
            await go("subscriptions/" + id);
            await metric("Recorded spend", "£700.00");
            await page.goto(invoice);
          }
          await button(action).click();
          await label("Reference").fill(ref);
          await label("Amount").fill(n);
          if (origin === "Receipt reviewed") {
            await page.getByText(/Import evidence · CSV/).click();
            await label("Reference").fill("");
            await label("Import evidence").setInputFiles({
              name: "receipt.json",
              mimeType: "application/json",
              buffer: Buffer.from(
                JSON.stringify([
                  {
                    Reference: ref,
                    Amount: n,
                    Currency: "GBP",
                    Date: new Date().toISOString().slice(0, 10),
                  },
                ]),
              ),
            });
            await page.waitForFunction(
              () => document.querySelector("input[name=Reference]").value === "TX7",
            );
          }
          await page.locator("select[name=Origin]").selectOption(origin);
          await button("Confirm record").click();
          await page.getByRole("dialog").waitFor({ state: "hidden" });
          await metric("Outstanding balance", "£" + open + ".00");
          const data = await db.from("finops_entries").select("item").eq("user_id", user);
          assert.equal(data.data.filter((x) => x.item.kind === "Payment").length, 1);
        }
        await page.waitForTimeout(4400);
        await shot("V2-Invoice", 1440);
        await go("subscriptions/" + id);
        checkpoint = "subscription net";
        await metric("Recorded spend", "£680.00");
        await shot("V2-Subscription", 1440);
      });
      await independently(audience + " subscription passport", () =>
        testPassport("Subscription", "680.00", 7),
      );
      await independently(audience + " Spend 2 views and drilldowns", async () => {
        for (const [path, name, needle] of [
          ["subscriptions", "subscriptions", "QA software"],
          ["bills", "bills", "INV-7"],
          ["spend-insights", "applications", "Microsoft 365"],
        ]) {
          checkpoint = path;
          await go(path);
          const search = page.getByPlaceholder("Search " + name);
          await search.fill(needle);
          const records = page.locator("#records");
          await records.getByRole("link").first().waitFor();
          const dest = await records.getByRole("link").first().getAttribute("href");
          await shot("V2-" + name + "-grid", 1440);
          await button("Table view").click();
          assert.equal(await records.getByRole("link").first().getAttribute("href"), dest);
          await shot("V2-" + name + "-table", 1440);
          await records.locator("tbody tr").first().click();
          await button("AI insight").first().waitFor();
          await page.goBack();
          await button("Grid view").click();
        }
        checkpoint = "budget";
        await button("Set budget").click();
        await label("Amount").fill("1000");
        await button("Confirm record").click();
        await page
          .getByText(/19.5% used/)
          .first()
          .waitFor();
        await page.waitForTimeout(4400);
        await shot("V2-Budget", 1440);
        checkpoint = "cloud detail";
        await page.getByPlaceholder("Search applications").fill("AWS");
        await page.locator("#records a").first().click();
        await find("Charges by region");
        await page.locator(".recharts-pie-sector path").first().waitFor();
        await page.waitForTimeout(1500);
        for (const tab of ["Overview", "Evidence", "Related", "Activity", "AI insight"]) {
          await button(tab).first().click();
          await shot("V2-" + tab.replace(" ", "-"), 1440);
        }
        await button("Overview").first().click();
        for (const width of [390, 768, 1440]) await shot("V2-cloud", width);
      });
      await independently(audience + " provider passport", () =>
        testPassport("Provider", "3.15", 30),
      );
      for (const section of [
        "assets",
        audience === "individual" ? "my-home" : "locations",
        "vehicles",
      ]) {
        await independently(audience + " native " + section, async () => {
          const title = "Sample " + section;
          const r = await db
            .from("home_items")
            .insert({ user_id: user, section, title, fields: [] })
            .select("id")
            .single();
          assert.ifError(r.error);
          await go(section + "/" + r.data.id);
          await testPassport(section, title, 1, true);
        });
      }
      if (audience === "business")
        await independently(
          "Assigned member, restricted member and admin workspace navigation",
          async () => {
            const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
            const memberPage = await context.newPage(),
              email = "metrixkeepai+parity-" + randomUUID() + "@gmail.com",
              pass = randomUUID() + randomUUID();
            const actor = (
              await db.auth.admin.createUser({ email, password: pass, email_confirm: true })
            ).data.user;
            assert(actor);
            const spaces = [];
            try {
              for (const name of ["QA organisation A", "QA organisation B"]) {
                const r = await db
                  .from("workspaces")
                  .insert({ owner_id: user, name, type: "business" })
                  .select("id")
                  .single();
                assert.ifError(r.error);
                spaces.push(r.data.id);
              }
              const baseRecord = await db
                .from("home_items")
                .select("fields,title")
                .eq("user_id", user)
                .eq("section", "subscriptions")
                .limit(1)
                .single();
              assert.ifError(baseRecord.error);
              for (const w of spaces) {
                assert.ifError(
                  (
                    await db.from("home_items").insert({
                      ...baseRecord.data,
                      user_id: user,
                      workspace_id: w,
                      section: "subscriptions",
                    })
                  ).error,
                );
              }
              for (const [i, w] of spaces.entries()) {
                const grant = await db.from("workspace_members").insert({
                  owner_id: user,
                  workspace_id: w,
                  user_id: actor.id,
                  email,
                  display_name: "QA team member",
                  role: i ? "admin" : "member",
                  state: "active",
                });
                assert.ifError(grant.error);
              }
              await memberPage.goto(base + "/auth");
              await memberPage.locator("form[data-interactive=true]").waitFor();
              await memberPage.locator("input[type=email]").fill(email);
              await memberPage.locator("input[type=password]").fill(pass);
              checkpoint = "member sign in";
              await memberPage
                .locator("form")
                .getByRole("button", { name: "Sign in", exact: true })
                .click();
              await memberPage.waitForURL(/\/app(?:\/|$)/);
              async function switchTo(from, to) {
                await memberPage.getByRole("button", { name: from, exact: true }).first().click();
                await memberPage
                  .getByRole("menuitem", { name: new RegExp(to) })
                  .first()
                  .click();
              }
              for (const [i, name] of ["QA organisation A", "QA organisation B"].entries()) {
                checkpoint = "workspace " + i;
                await switchTo(i ? "QA organisation A" : "Personal", name);
                const nav = memberPage
                  .getByRole("navigation", { name: "Business navigation" })
                  .first();
                checkpoint = "workspace " + i + " sidebar";
                await nav.locator('a[href="/app/subscriptions"]').click();
                checkpoint = "workspace " + i + " subscription listing";
                await memberPage.locator("#records a").first().waitFor();
                await memberPage.reload();
                checkpoint = "workspace " + i + " open financial record";
                await memberPage.locator("#records a").first().click();
                await memberPage
                  .getByRole("button", { name: "Overview", exact: true })
                  .first()
                  .waitFor();
                assert.equal(
                  await memberPage
                    .getByRole("button", { name: "Share passport", exact: true })
                    .count(),
                  0,
                );
                checkpoint = "workspace " + i + " hub navigation";
                await nav.locator('a[href="/app/integrations"]').click();
                checkpoint = "workspace " + i + " search hub";
                await memberPage.getByPlaceholder("Search integrations").fill("Linear");
                checkpoint = "workspace " + i + " provider card";
                await memberPage.locator('a[href$="/app-linear"]').waitFor();
                await saveScreenshot(
                  memberPage,
                  "business-UI-" + (i ? "Admin" : "Member") + "-hub-1440",
                );
              }
              checkpoint = "active member with restricted assignment";
              const location = await db
                .from("home_items")
                .insert({
                  user_id: user,
                  workspace_id: spaces[1],
                  section: "locations",
                  title: "QA assigned site",
                })
                .select("id")
                .single();
              assert.ifError(location.error);
              assert.ifError(
                (
                  await db
                    .from("workspace_members")
                    .update({ role: "member", assignment_id: location.data.id })
                    .eq("owner_id", user)
                    .eq("workspace_id", spaces[1])
                    .eq("user_id", actor.id)
                ).error,
              );
              await memberPage.goto(base + "/app/subscriptions");
              await memberPage.getByPlaceholder("Search subscriptions").waitFor();
              await memberPage.getByText("No matching subscriptions.", { exact: true }).waitFor();
              assert.equal(await memberPage.locator("#records a").count(), 0);
              await saveScreenshot(memberPage, "business-UI-Member-restricted-1440");
              checkpoint = "removed member";
              assert.ifError(
                (
                  await db
                    .from("workspace_members")
                    .update({ state: "removed" })
                    .eq("owner_id", user)
                    .eq("user_id", actor.id)
                ).error,
              );
              await memberPage.reload();
              await memberPage
                .getByRole("navigation", { name: "Individual navigation" })
                .first()
                .waitFor();
              assert.equal(
                await memberPage.getByRole("navigation").locator('a[href="/app/bills"]').count(),
                0,
              );
            } finally {
              await context.close();
              await db
                .from("workspace_members")
                .delete()
                .eq("owner_id", user)
                .eq("user_id", actor.id);
              for (const w of spaces) {
                await db.from("home_items").delete().eq("user_id", user).eq("workspace_id", w);
                await db.from("workspaces").delete().eq("owner_id", user).eq("id", w);
              }
              assert.ifError((await db.auth.admin.deleteUser(actor.id)).error);
            }
          },
        );
    } finally {
      await page.close();
      assert.equal((await db.auth.admin.getUserById(user)).data.user?.email, qaEmail);
      assert.ifError((await db.from("passport_shares").delete().eq("user_id", user)).error);
      assert.ifError(
        (
          await db
            .from("home_items")
            .delete()
            .eq("user_id", user)
            .in("section", [
              "subscriptions",
              "renewals",
              "assets",
              "locations",
              "my-home",
              "vehicles",
            ])
        ).error,
      );
      assert.ifError((await db.auth.admin.deleteUser(user)).error);
      assert.ifError((await db.from("profiles").delete().eq("id", user)).error);
      await verify(audience + " cleanup", async () => {
        for (const table of [
          "finops_links",
          "finops_entries",
          "finops_rows",
          "spend_qa_users",
          "spend_connections",
          "home_items",
          "passport_shares",
        ]) {
          const res = await db
            .from(table)
            .select("user_id", { head: true, count: "exact" })
            .eq("user_id", user);
          assert.equal(res.count, 0);
        }
      });
    }
  }
  await independently("Super Admin aggregate health", async () => {
    const page = await browser.newPage();
    checkpoint = "admin login";
    let added;
    try {
      await page.goto(base + "/super-admin/login");
      await page.locator("form[data-interactive=true]").waitFor();
      await page.getByLabel("Email", { exact: true }).fill(env.SUPER_ADMIN_EMAIL);
      await page.getByLabel("Password", { exact: true }).fill(env.SUPER_ADMIN_PASSWORD);
      const tokenResponse = page.waitForResponse((r) => {
        const url = new URL(r.url());
        return (
          url.hostname === new URL(env.SUPABASE_URL).hostname &&
          url.pathname === "/auth/v1/token" &&
          r.request().method() === "POST" &&
          r.ok()
        );
      });
      await page.locator("form button[type=submit]").click();
      const id = (await (await tokenResponse).json()).user?.id;
      assert.match(id, /^[a-f0-9-]{36}$/);
      await page.waitForURL(/\/super-admin\/?$/);
      const adminRole = await db
        .from("user_roles")
        .select("user_id")
        .eq("user_id", id)
        .eq("role", "super_admin")
        .single();
      assert.ifError(adminRole.error);
      const qaAccess = await db.from("spend_qa_users").insert({ user_id: id });
      if (!qaAccess.error) added = id;
      else assert.equal(qaAccess.error.code, "23505");
      checkpoint = "catalogue and metrics";
      await page.goto(base + "/super-admin/integrations");
      await page.getByText("Consent enabled", { exact: true }).waitFor();
      await page.getByLabel("Search provider catalogue").fill("GitHub");
      await page.waitForTimeout(800);
      await saveScreenshot(page, "Admin");
    } finally {
      if (added) await db.from("spend_qa_users").delete().eq("user_id", added);
      await page.close();
    }
  });
} finally {
  await browser.close();
}
