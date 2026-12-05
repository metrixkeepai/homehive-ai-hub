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
  const bytes = await page.screenshot({ animations: "disabled", fullPage: true, timeout: 60000 });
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
  if (
    env.RELAY === "true" &&
    (filename.includes("-V2-") ||
      filename === "Admin" ||
      (filename.startsWith("business-") && filename.endsWith("-1440")) ||
      filename.startsWith("individual-Overview") ||
      filename === "individual-dashboard-1440")
  ) {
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
        assert(available > 0);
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
        for (const { key } of list.data) {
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
      await independently(audience + " downloadable passport", async () => {
        await go("integrations/app-github");
        await page.getByText("Download or share financial passport").click();
        for (const k of ["HTML", "Word"]) {
          const result = page.waitForEvent("download");
          await button(k).click();
          const bytes = await (
            await import("node:fs/promises")
          ).readFile(await (await result).path(), "utf8");
          assert(
            bytes.includes("115.00") && bytes.includes("30.00") && !bytes.includes("Manual ·"),
          );
        }
      });
      await independently(audience + " print PDF and secure share", async () => {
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
        await go("integrations/app-github");
        await page.getByText("Download or share financial passport").click();
        checkpoint = "PDF";
        const popup = page.waitForEvent("popup", { timeout: 15000 });
        await button("Print / PDF").click();
        const print = await popup;
        await print.getByText(/Recorded net cash .*115.00/).waitFor();
        assert((await print.pdf()).subarray(0, 4).toString() === "%PDF");
        await print.close();
        checkpoint = "share";
        await label("Share under subscription").selectOption({ index: 1 });
        await button("Create 24-hour link").click();
        const input = label("Snapshot link");
        await input.waitFor();
        const link = new URL(await input.inputValue());
        assert.equal(link.origin, base);
        const token = link.pathname.split("/").at(-1);
        const share = await db
          .from("passport_shares")
          .select("id,html,expires_at")
          .eq("token", token)
          .eq("user_id", user)
          .single();
        assert(share.data?.html.includes("115.00") && !share.data.html.includes("Manual ·"));
        assert(Date.parse(share.data.expires_at) - Date.now() <= 86410000);
        checkpoint = "guest";
        const guest = await browser.newPage();
        try {
          await guest.goto(link.href);
          await guest.locator("iframe").first().waitFor();
        } finally {
          await guest.close();
        }
        checkpoint = "revoke";
        assert.ifError(
          (
            await db
              .from("passport_shares")
              .update({ revoked: true })
              .eq("id", share.data.id)
              .eq("user_id", user)
          ).error,
        );
        const no = await db.rpc("open_passport_share", { _token: token });
        assert(!JSON.stringify(no.data).includes("115.00"));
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
        checkpoint = "export";
        await button("Download passport").first().click();
        const result = page.waitForEvent("download");
        await button("Generate report").click();
        const html = await (
          await import("node:fs/promises")
        ).readFile(await (await result).path(), "utf8");
        assert(html.includes("680.00") && html.includes("1200.00"));
        await page.keyboard.press("Escape");
        checkpoint = "secure link";
        await button("Share passport").first().click();
        await button("Create link").click();
        const token = new URL(await label("Share link").inputValue()).pathname.split("/").at(-1);
        assert(
          JSON.stringify((await db.rpc("open_passport_share", { _token: token })).data).includes(
            "680.00",
          ),
        );
        assert.ifError(
          (await db.from("passport_shares").delete().eq("user_id", user).eq("token", token)).error,
        );
      });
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
            .in("section", ["subscriptions", "renewals"])
        ).error,
      );
      assert.ifError((await db.auth.admin.deleteUser(user)).error);
      assert.ifError((await db.from("profiles").delete().eq("id", user)).error);
      await verify(audience + " cleanup", async () => {
        for (const table of [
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
