import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";
const base = "https://matrixkeep-staging-web-893477687403.europe-west2.run.app";
const env = process.env;
assert.equal(env.APP_ENV, "staging");
assert.equal(new URL(env.SUPABASE_URL).hostname, "cdfpupivjjamhvmfcvry.supabase.co");
assert.match(env.QA_RUN, /^\d+$/);
const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});
if (env.BULK_NANGO === "true") {
  try {
    const counts = await (await import("./nango/provision-staging.mjs")).provisionStaging();
    assert.ifError(
      (
        await db.from("release_qa_checks").upsert({
          run_id: "spend-" + env.QA_RUN,
          check_name: "Bulk Nango definitions",
          outcome: "PASS " + JSON.stringify(counts),
        })
      ).error,
    );
  } catch (error) {
    const detail =
      String(error.message).match(
        /^(Provision|Verify|List definitions|Load providers) [a-zA-Z0-9 -]+HTTP [0-9]{3}$/,
      )?.[0] ?? "Provisioning failed";
    await db.from("release_qa_checks").upsert({
      run_id: "spend-" + env.QA_RUN,
      check_name: "Bulk Nango definitions",
      outcome: detail,
    });
    throw error;
  }
}
const browser = await chromium.launch({ args: ["--disable-gpu", "--disable-dev-shm-usage"] });
async function saveScreenshot(page, filename) {
  const bytes = await page.screenshot({ animations: "disabled", timeout: 60000 });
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
          { run_id: "spend-" + env.QA_RUN, check_name: label, outcome: "PASS" },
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
            run_id: "spend-" + env.QA_RUN,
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
      assert.equal((await db.from("spend_qa_users").insert({ user_id: user })).error, null);
      const plan = audience === "individual" ? "home" : "business";
      assert.equal(
        (
          await db
            .from("profiles")
            .update({ account_type: audience, plan, plan_source: "admin" })
            .eq("id", user)
        ).error,
        null,
      );
      await verify(audience + " login", async () => {
        await page.goto(base + "/auth");
        await page.locator("form[data-interactive=true]").waitFor();
        await page.locator("input[type=email]").fill(qaEmail);
        await page.locator("input[type=password]").fill(password);
        await page.locator("form").getByRole("button", { name: "Sign in", exact: true }).click();
        await page.waitForURL(/\/app(?:\/|$)/);
      });
      const name = "QA recurring software";
      let passport;
      await verify(audience + " manual passport and reopen", async () => {
        await page.goto(base + "/app/subscriptions");
        checkpoint = "open editor";
        await page.getByRole("button", { name: "Add manually" }).click();
        const dialog = page.getByRole("dialog");
        for (const [k, v] of [
          ["Provider", "Example software"],
          ["Product", name],
          ["Amount", "12.50"],
          ["Currency", "GBP"],
        ]) {
          checkpoint = "enter " + k;
          await dialog.getByLabel(k, { exact: true }).fill(v);
        }
        checkpoint = "select frequency";
        await dialog.getByRole("combobox", { name: /^Frequency/i }).selectOption("monthly");
        checkpoint = "select status";
        await dialog.getByRole("combobox", { name: /^Status/i }).selectOption("active");
        checkpoint = "enter renewal";
        await dialog
          .getByLabel("Renewal date", { exact: true })
          .fill(new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10));
        checkpoint = "submit subscription";
        await dialog.getByRole("button", { name: "Save subscription" }).click();
        checkpoint = "open saved passport";
        await page.getByRole("link").filter({ hasText: name }).click();
        await page.getByRole("heading", { name, exact: true }).waitFor();
        passport = page.url();
        await page.reload();
        await page.getByRole("heading", { name, exact: true }).waitFor();
      });
      await independently(audience + " payment history", async () => {
        await page.getByRole("button", { name: "Payments", exact: true }).click();
        await page.getByLabel("date", { exact: true }).fill("2026-11-01");
        await page.getByLabel("amount", { exact: true }).fill("12.50");
        checkpoint = "record payment";
        await page.getByRole("button", { name: "Record payment" }).click();
        checkpoint = "check payment total";
        await page.getByText("Recorded spend · £12.50", { exact: true }).waitFor();
      });
      await independently(audience + " mobile passport", async () => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(passport);
        await page.getByRole("heading", { name, exact: true }).waitFor();
        const geometry = await page.evaluate(() => {
          const width = document.documentElement.clientWidth;
          const outside = [...document.querySelectorAll("main *")]
            .filter((el) => el.getBoundingClientRect().right > width + 1 && el.clientWidth > 0)
            .slice(0, 4)
            .map((el) => el.tagName + "." + [...el.classList].slice(0, 2).join("."));
          return { width, scroll: document.documentElement.scrollWidth, outside };
        });
        checkpoint =
          "viewport " + geometry.width + "/" + geometry.scroll + " " + geometry.outside.join(" ");
        assert.ok(geometry.scroll <= geometry.width + 1);
        checkpoint = "screenshot";
        await saveScreenshot(page, audience + "-mobile");
      });
      await independently(
        audience + " mobile navigation, discovery and integration search",
        async () => {
          await page.setViewportSize({ width: 390, height: 844 });
          await page.goto(base + "/app/subscriptions");
          checkpoint = "mobile drawer";
          await page.getByRole("button", { name: "Open menu" }).click();
          await page
            .locator("aside:visible")
            .getByText(audience === "business" ? "Spend & software" : "Spend & commitments", {
              exact: true,
            })
            .waitFor();
          await page.getByRole("button", { name: "Close menu" }).click();
          checkpoint = "subscription search";
          await page.getByLabel("Search subscriptions").fill(name);
          await page.getByRole("link").filter({ hasText: name }).waitFor();
          await page.getByRole("button", { name: "Find subscriptions", exact: true }).click();
          await page
            .getByRole("heading", { name: "Subscriptions you may be paying for" })
            .waitFor();
          checkpoint = "integration search";
          await page.goto(base + "/app/integrations");
          await page.getByLabel("Search integrations").fill("GitHub");
          await page.getByRole("heading", { name: "GitHub (User OAuth)", exact: true }).click();
          await page
            .getByRole("heading", { name: "GitHub (User OAuth)", exact: true, level: 1 })
            .waitFor();
          assert.ok(
            await page.evaluate(
              () =>
                document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
            ),
          );
        },
      );
      await independently(audience + " dashboard and linked renewal", async () => {
        await page.setViewportSize({ width: 1280, height: 850 });
        checkpoint = "dashboard total";
        await page.goto(base + "/app");
        await page.getByText("£12.50", { exact: true }).first().waitFor();
        await page
          .getByText("Track recurring spend, renewals and connected services.", { exact: true })
          .waitFor();
        await page
          .getByRole("heading", {
            name: audience === "individual" ? "Recurring commitments" : "SaaS & recurring spend",
            exact: true,
          })
          .waitFor();
        await page.getByText("Annualised spend", { exact: true }).waitFor();
        await page
          .locator('a[href="' + new URL(passport).pathname + '"]')
          .filter({ hasText: "View record" })
          .first()
          .waitFor();
        checkpoint = "published usage";
        await page.goto(base + "/app/billing");
        const usage = page.getByRole("heading", { name: /^Usage in / }).locator("..");
        const limits = await db.rpc("account_entitlements", { _user: user });
        assert.ifError(limits.error);
        for (const [label, used, limit] of [
          [
            audience === "business" ? "Subscriptions / SaaS records" : "Subscriptions",
            1,
            limits.data.subscriptions.limit,
          ],
          ["Connected apps", 0, limits.data.connected_apps.limit],
        ]) {
          await usage
            .getByText(label, { exact: true })
            .locator("..")
            .getByText(used + " / " + limit, { exact: true })
            .waitFor();
        }
        checkpoint = "renewal list";
        await page.goto(base + "/app/renewals");
        await page.getByText(name, { exact: true }).first().waitFor();
      });
      await independently(audience + " Sera monthly spend and passport reference", async () => {
        await page.goto(base + "/app");
        await page.getByRole("button", { name: "Ask Sera" }).click();
        await page
          .getByPlaceholder("Where's the receipt for the TV?")
          .fill("How much am I paying each month?");
        await page.getByRole("button", { name: "Send", exact: true }).click();
        const answer = page
          .locator("p")
          .filter({ hasText: "£12.50 per month across confirmed commitments." });
        const reference = answer.getByRole("link", { name, exact: true });
        await reference.click();
        assert.equal(page.url(), passport);
        await page.getByRole("heading", { name, exact: true }).waitFor();
      });
      await independently(
        audience + " document discovery, review, deduplication and relationship",
        async () => {
          const saved = await db
            .from("home_items")
            .select("workspace_id")
            .eq("id", new URL(passport).pathname.split("/").pop())
            .eq("user_id", user)
            .single();
          assert.ifError(saved.error);
          const product = "QA monthly storage",
            docTitle = "QA recurring invoice",
            workspace = saved.data.workspace_id;
          const doc = await db
            .from("home_items")
            .insert({
              user_id: user,
              workspace_id: workspace,
              section: "documents",
              title: docTitle,
              subtitle: "QA subscription evidence",
              fields: [
                ["Provider", "QA Storage"],
                ["Product", product],
                ["Billing interval", "monthly"],
                ["Recurring amount", "GBP 3.50"],
              ],
            })
            .select("id")
            .single();
          assert.ifError(doc.error);
          await page.setViewportSize({ width: 1280, height: 850 });
          await page.goto(base + "/app/subscriptions");
          await page.getByRole("button", { name: "Find subscriptions", exact: true }).click();
          const refresh = page.getByRole("button", { name: "Refresh discoveries", exact: true });
          await refresh.click();
          const card = page.locator("article").filter({ hasText: product });
          await card.getByRole("button", { name: "Review details" }).waitFor();
          const before = await db
            .from("home_items")
            .select("id", { head: true, count: "exact" })
            .eq("user_id", user)
            .eq("section", "subscriptions")
            .eq("title", product);
          assert.ifError(before.error);
          assert.equal(before.count, 0);
          await refresh.click();
          await card.getByRole("button", { name: "Review details" }).click();
          const dialog = page.getByRole("dialog");
          checkpoint = "select status";
          await dialog.getByRole("combobox", { name: /^Status/i }).selectOption("active");
          await dialog.getByRole("combobox", { name: /^Link to/i }).selectOption(doc.data.id);
          if (audience === "business") {
            for (const [label, val] of [
              ["Owner", "QA account"],
              ["Department", "QA Operations"],
              ["Cost centre", "QA-01"],
              ["Licences", "3"],
              ["Active licences", "2"],
            ]) {
              await dialog.getByLabel(label, { exact: true }).fill(val);
            }
          }
          checkpoint = "submit subscription";
          await dialog.getByRole("button", { name: "Save subscription" }).click();
          await page.getByRole("link").filter({ hasText: product }).click();
          await page.getByRole("heading", { name: product, exact: true }).waitFor();
          await page.reload();
          await page.getByRole("button", { name: "Related", exact: true }).click();
          await page.getByText(docTitle, { exact: true }).waitFor();
          const candidates = await db
            .from("spend_candidates")
            .select("state,passport_id")
            .eq("user_id", user)
            .eq("source", "documents")
            .eq("evidence_key", doc.data.id + ":0");
          assert.ifError(candidates.error);
          assert.equal(candidates.data.length, 1);
          assert.equal(candidates.data[0].state, "confirmed");
          assert.ok(candidates.data[0].passport_id);
        },
      );
      if (audience === "individual")
        for (const width of [390, 768, 1440]) {
          await independently(
            "Integration catalogue and provider tabs at " + width + "px",
            async () => {
              await page.setViewportSize({ width, height: 900 });
              await page.goto(base + "/app/integrations");
              const button = (name) => page.getByRole("button", { name, exact: true });
              checkpoint = "catalogue size";
              const total = page.getByText(/^[0-9,]+ catalogue results$/);
              await total.waitFor();
              assert.ok(parseInt((await total.innerText()).replaceAll(",", ""), 10) > 1000);
              await saveScreenshot(page, "integration-hub-" + width);
              const marks =
                "gmail drive gcal outlook onedrive aws github hubspot notion openai quickbooks stripe slack salesforce xero shopify jira linear zendesk zoom".split(
                  " ",
                );
              await page.evaluate(async (names) => {
                for (const provider of names) {
                  const img = new Image();
                  img.src =
                    "/images/providers/" +
                    (provider === "outlook" ? "catalogue/" : "") +
                    provider +
                    ".svg";
                  await img.decode();
                  if (!img.naturalWidth || !img.naturalHeight)
                    throw Error("Missing mark for " + provider);
                }
              }, marks);
              checkpoint = "pagination";
              await button("Next").click();
              await button("Previous").click();
              checkpoint = "category and substring";
              await button("CRM").click();
              const search = page.getByLabel("Search integrations");
              await search.fill("hub");
              const card = page
                .getByRole("link")
                .filter({ has: page.getByRole("heading", { name: "HubSpot", exact: true }) });
              await card.waitFor();
              assert.ok(
                await card.locator("img").evaluate(async (img) => {
                  await img.decode();
                  return img.naturalWidth > 0;
                }),
              );
              await card.click();
              await page.getByRole("heading", { level: 1, name: "HubSpot" }).waitFor();
              await saveScreenshot(page, "hubspot-overview-" + width);
              for (const label of ["Overview", "Evidence", "Related", "Activity", "AI insight"]) {
                await button(label).click();
              }
              await button("Evidence").click();
              await page.getByText("No evidence imported yet.").waitFor();
              const { data: hubspot, error } = await db
                .from("spend_providers")
                .select("config_key,capabilities")
                .eq("key", "hubspot")
                .single();
              assert.ifError(error);
              if (!hubspot.config_key || !hubspot.capabilities.includes("AUTH"))
                assert.equal(await button("Connect").count(), 0);
              assert.ok(
                await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
              );
              checkpoint = "recommendations and account connections";
              await page.goto(base + "/app/integrations");
              await button("Recommended").click();
              await page
                .getByRole("heading", { name: "GitHub (User OAuth)", exact: true })
                .waitFor();
              await button("Connected").click();
              await page.getByText("0 catalogue results", { exact: true }).waitFor();
              await button("All").click();
              await search.fill("Amazon Web Services");
              await page.getByRole("heading", { name: "AWS", exact: true }).waitFor();
              await search.fill("accounting");
              await page.getByText(/^[1-9][0-9,]* catalogue results$/).waitFor();
              checkpoint = "native detail";
              await page.goto(base + "/app/integrations/gmail");
              for (const label of ["Overview", "Evidence", "Related", "Activity", "AI insight"])
                await button(label).waitFor();
            },
          );
        }
      await independently(audience + " Add Anything capture menu", async () => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(base + "/app");
        await page.getByRole("button", { name: "Add anything", exact: true }).click();
        await page.getByRole("heading", { name: "Add anything", exact: true }).waitFor();
        for (const name of [
          "Take photo",
          "Scan room",
          "Scan receipt",
          "Upload document",
          "Speak",
          "Import email",
        ]) {
          await page.getByRole("button", { name: new RegExp("^" + name, "i") }).waitFor();
        }
        await page.getByRole("button", { name: "Close", exact: true }).click();
      });
      await independently(audience + " native integration detail", async () => {
        for (const [key, title] of Object.entries({
          gmail: "Gmail",
          outlook: "Outlook",
          drive: "Google Drive",
          onedrive: "OneDrive",
          gcal: "Google Calendar",
        })) {
          await page.goto(base + "/app/integrations/" + key);
          await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
          assert.ok(
            !(await page.getByText("We couldn’t find that record", { exact: true }).count()),
          );
        }
      });
      await independently(audience + " linked property or location and asset totals", async () => {
        const saved = await db
          .from("home_items")
          .select("workspace_id")
          .eq("user_id", user)
          .eq("id", new URL(passport).pathname.split("/").pop())
          .single();
        assert.ifError(saved.error);
        for (const section of [audience === "business" ? "locations" : "my-home", "assets"]) {
          checkpoint = section + " fixture";
          const linked = await db
            .from("home_items")
            .insert({
              user_id: user,
              workspace_id: saved.data.workspace_id,
              section,
              title: "QA " + section,
              fields: [],
            })
            .select("id")
            .single();
          assert.ifError(linked.error);
          checkpoint = section + " edit";
          await page.goto(passport);
          await page.getByRole("button", { name: "Actions", exact: true }).click();
          await page.getByRole("button", { name: "Edit subscription" }).click();
          const dialog = page.getByRole("dialog");
          await dialog.getByRole("combobox", { name: /^Link to/i }).selectOption(linked.data.id);
          await dialog.getByRole("button", { name: "Save subscription" }).click();
          await dialog.waitFor({ state: "hidden" });
          checkpoint = section + " linked totals";
          await page.goto(base + "/app/" + section + "/" + linked.data.id);
          await page
            .getByRole("heading", {
              name:
                section === "locations"
                  ? "Recurring operating commitments"
                  : "Recurring commitments",
              exact: true,
            })
            .waitFor();
          await page.getByText("£12.50 per month", { exact: true }).waitFor();
          if (section !== "assets") {
            for (const [format, include] of [
              ["PDF", true],
              ["Word", true],
              ["HTML", true],
              ["HTML", false],
            ]) {
              checkpoint = section + " " + format + " export " + include;
              await page.getByRole("button", { name: "Download passport", exact: true }).click();
              const modal = page.getByRole("dialog");
              await modal
                .getByRole("button")
                .filter({ has: page.getByText(format, { exact: true }) })
                .click();
              await modal.getByRole("checkbox", { name: /^Subscriptions &/ }).setChecked(include);
              await modal.getByRole("button", { name: "Generate " + format + " Passport" }).click();
              const download = modal.getByRole("button", {
                name: "Download " + format,
                exact: true,
              });
              checkpoint = section + " " + format + " download " + include;
              if (format === "PDF") {
                const [popup] = await Promise.all([page.waitForEvent("popup"), download.click()]);
                await popup.getByText(name, { exact: true }).first().waitFor();
                assert.ok((await popup.pdf()).subarray(0, 4).equals(Buffer.from("%PDF")));
                await popup.close();
              } else {
                const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
                const chunks = [];
                for await (const chunk of await file.createReadStream()) chunks.push(chunk);
                assert.equal(Buffer.concat(chunks).toString("utf8").includes(name), include);
              }
              const evidence = await db.from("release_qa_checks").upsert({
                run_id: "spend-" + env.QA_RUN,
                check_name:
                  audience + " " + format + " subscriptions " + (include ? "included" : "omitted"),
                outcome: "PASS",
              });
              assert.ifError(evidence.error);
              await page.keyboard.press("Escape");
              await modal.waitFor({ state: "hidden" });
            }
            checkpoint = section + " secure share";
            await page.getByRole("button", { name: "Share passport", exact: true }).click();
            const share = page.getByRole("dialog");
            await share.getByRole("checkbox", { name: /^Subscriptions &/ }).check();
            const create = share.getByRole("button", { name: "Create secure link" });
            if (await create.isVisible()) {
              await create.click();
              await share.getByRole("heading", { name: "Your secure link is ready" }).waitFor();
              const snapshot = await db
                .from("passport_shares")
                .select("id,html")
                .eq("item_id", linked.data.id)
                .eq("revoked", false)
                .single();
              assert.ifError(snapshot.error);
              assert.ok(snapshot.data.html.includes(name));
              assert.ok(!snapshot.data.html.includes("Payment method hint"));
              assert.ifError(
                (
                  await db
                    .from("passport_shares")
                    .update({ revoked: true })
                    .eq("id", snapshot.data.id)
                ).error,
              );
            }
            const shareEvidence = await db.from("release_qa_checks").upsert({
              run_id: "spend-" + env.QA_RUN,
              check_name: audience + " secure share",
              outcome: (await share
                .getByText("Your secure link is ready", { exact: true })
                .isVisible())
                ? "PASS"
                : "EXPECTED ENTITLEMENT BLOCK",
            });
            assert.ifError(shareEvidence.error);
            await page.keyboard.press("Escape");
            await share.waitFor({ state: "hidden" });
          }
          await page.getByRole("link").filter({ hasText: name }).first().click();
          await page.getByRole("heading", { name, exact: true }).waitFor();
        }
      });
      await independently(
        audience + " Gmail and Outlook candidate fixtures require review",
        async () => {
          const lookup = await db
            .from("home_items")
            .select("workspace_id")
            .eq("user_id", user)
            .eq("id", new URL(passport).pathname.split("/").pop())
            .single();
          assert.ifError(lookup.error);
          const mailbox = ["google_mail", "outlook"];
          const rows = mailbox.map((provider) => ({
            user_id: user,
            workspace_id: lookup.data.workspace_id,
            provider,
            external_key: "spend-staging-qa",
            title: "QA monthly invoice",
            source: { fixture: true },
            proposals: [
              {
                title: "QA " + provider + " membership",
                fields: [
                  ["Provider", "QA " + provider],
                  ["Billing interval", "monthly"],
                ],
              },
            ],
          }));
          assert.ifError((await db.from("connector_reviews").insert(rows)).error);
          await page.goto(base + "/app/subscriptions");
          await page.getByRole("button", { name: "Find subscriptions", exact: true }).click();
          await page.getByRole("button", { name: "Refresh discoveries", exact: true }).click();
          for (const provider of mailbox) {
            const card = page
              .locator("article")
              .filter({ hasText: "QA " + provider + " membership" });
            await card.getByRole("button", { name: "Review details" }).waitFor();
            await card.getByRole("button", { name: "Not a subscription" }).click();
            await card.waitFor({ state: "hidden" });
          }
          await page.getByRole("button", { name: "ignored", exact: true }).click();
          for (const provider of mailbox) {
            await page
              .locator("article")
              .filter({ hasText: "QA " + provider + " membership" })
              .waitFor();
          }
        },
      );
      await independently(audience + " existing application routes", async () => {
        const sections = [
          "rooms",
          "assets",
          "vehicles",
          "documents",
          "warranties",
          "renewals",
          "insurance",
          "maintenance",
          "tasks",
          "services",
          "plans",
          "billing",
          "profile",
          "notifications",
        ];
        if (audience === "individual") sections.push("family");
        for (const section of sections) {
          checkpoint = section;
          const response = await page.goto(base + "/app/" + section);
          assert.ok(response?.ok());
          const heading = page.getByRole("heading", { level: 1 }).first();
          await heading.waitFor();
          assert.doesNotMatch(
            await heading.innerText(),
            /not found|doesn.t exist|something went wrong|sign in/i,
          );
          assert.equal(new URL(page.url()).pathname, "/app/" + section);
        }
      });
      await independently(audience + " Free entitlement and published quota", async () => {
        const freePlan = audience === "business" ? "business_free" : "free";
        assert.ifError(
          (
            await db
              .from("profiles")
              .update({ plan: freePlan, plan_source: "admin" })
              .eq("id", user)
          ).error,
        );
        await page.goto(base + "/app/subscriptions");
        await page.getByRole("button", { name: "Add manually" }).waitFor();
        const resolved = await db.rpc("account_entitlements", { _user: user });
        assert.ifError(resolved.error);
        assert.equal(resolved.data.subscriptions.limit, audience === "business" ? 20 : 10);
        assert.equal(resolved.data.connected_apps.limit, audience === "business" ? 2 : 1);
        const allowed = resolved.data.subscription_email_discovery?.on === true;
        const discovery = page.getByRole("button", { name: "Find subscriptions", exact: true });
        assert.equal(await discovery.isVisible(), allowed);
      });
    } catch (error) {
      process.exitCode = 1;
      await db
        .from("release_qa_checks")
        .upsert(
          { run_id: "spend-" + env.QA_RUN, check_name: phase, outcome: "FAIL" },
          { onConflict: "run_id,check_name" },
        );
      const operation = String(error?.message).match(
        /^(?:locator|page)\.[a-zA-Z]+|ERR_ASSERTION|strict mode violation/i,
      )?.[0];
      if (operation) checkpoint += " · " + operation;
    } finally {
      if (QApage && !checks.includes(phase)) {
        const safe = await page
          .locator("h1,[role=alert],[data-sonner-toast]")
          .allTextContents()
          .catch(() => []);
        const known = [
          "Passport unavailable",
          "Plan capacity or workspace access prevents saving",
          "Subscription could not be saved",
          "Workspace unavailable",
          "Subscription intelligence is unavailable",
          "Your plan does not include",
          "Subscription saved",
          "Subscriptions",
          "Sign in",
          "Subscription Intelligence",
          "Amount unknown",
          "QA recurring software",
        ].filter((k) => safe.some((t) => t.toLowerCase().includes(k.toLowerCase())));
        await db.from("release_qa_checks").upsert(
          {
            run_id: "spend-" + env.QA_RUN,
            check_name: "Diagnostic " + phase,
            outcome: [checkpoint, ...known].join(" · ") || "No recognised page status",
          },
          { onConflict: "run_id,check_name" },
        );
      }
      QApage = undefined;
      await page.close();
      await db.auth.admin.deleteUser(user);
    }
  }
  await verify("Super Admin catalogue, health, usage and plan controls", async () => {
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
      checkpoint = "catalogue search control";
      await page.getByLabel("Search provider catalogue").fill("GitHub");
      checkpoint = "GitHub search result";
      await page
        .getByRole("combobox", { name: "Status for GitHub (User OAuth)", exact: true })
        .waitFor();
      if (env.CONFIGURE_GITHUB_DEV === "true") {
        checkpoint = "verify Nango dev GitHub mapping via Super Admin";
        const tier = page.getByRole("combobox", {
          name: "Status for GitHub (User OAuth)",
          exact: true,
        });
        const row = tier.locator("..");
        await row.getByLabel("Provider config key").fill("matrixkeep-github-staging");
        await tier.selectOption("Beta");
        await row.getByLabel("Visible", { exact: true }).check();
        await row.getByLabel("Featured", { exact: true }).check();
        await row.getByRole("button", { name: "Save", exact: true }).click();
        const verified = await page
          .waitForFunction(
            () => {
              const alert = document.querySelector("[data-sonner-toast]")?.textContent ?? "";
              return /Provider request failed|different provider|configuration required|Catalogue update failed/.test(
                alert,
              )
                ? alert
                : false;
            },
            undefined,
            { timeout: 4000 },
          )
          .catch(() => null);
        if (verified) {
          const status = String(await verified.jsonValue()).match(
            /Provider request failed \(\d+\)|different provider|configuration required|Catalogue update failed/,
          )?.[0];
          checkpoint += " " + (status ?? "failed");
          throw Error("Provider verification failed");
        }
        const record = await db
          .from("spend_providers")
          .select("tier,config_key,capabilities,visible,featured")
          .eq("key", "github")
          .single();
        assert.ifError(record.error);
        assert.equal(record.data.config_key, "matrixkeep-github-staging");
        assert.equal(record.data.tier, "Beta");
        assert.ok(
          record.data.visible && record.data.featured && record.data.capabilities.includes("AUTH"),
        );
      }
      for (const [tab, metric] of [
        ["Connected", "Active application connections"],
        ["Health", "Connections needing attention"],
        ["Usage", "Successful application syncs this month"],
      ]) {
        await page.getByRole("button", { name: tab, exact: true }).click();
        checkpoint = tab + " count";
        await page.getByText(new RegExp(metric + " · [0-9]+")).waitFor();
      }
      checkpoint = "published plan controls";
      await page.goto(base + "/super-admin/plans/business_free");
      const group = page
        .locator("details")
        .filter({ has: page.locator("summary").filter({ hasText: "Spend & commitments" }) });
      await group.locator("summary").click();
      for (const [label, limit] of [
        ["Subscriptions", "20"],
        ["Connected apps", "2"],
      ]) {
        const card = group
          .locator("div.rounded-md")
          .filter({ has: page.getByText(label, { exact: true }) });
        checkpoint = "Business Free " + label;
        assert.equal(await card.getByRole("spinbutton").inputValue(), limit);
      }
    } finally {
      try {
        if (added)
          assert.ifError((await db.from("spend_qa_users").delete().eq("user_id", added)).error);
      } finally {
        await page.close();
      }
    }
  });
} catch {
  await db
    .from("release_qa_checks")
    .upsert(
      { run_id: "spend-" + env.QA_RUN, check_name: phase, outcome: "FAIL " + checkpoint },
      { onConflict: "run_id,check_name" },
    );
  console.error("Staging Spend QA failed during", phase);
  process.exitCode = 1;
} finally {
  await browser.close();
  console.log(JSON.stringify({ checks, run: env.QA_RUN }));
}
