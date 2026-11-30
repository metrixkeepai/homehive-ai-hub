// This hermetic presentation test intercepts its synthetic account's network requests.
// Captured images are layout-test evidence and are excluded from store listings.
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join, extname, resolve } from "node:path";
import assert from "node:assert/strict";
const here = process.cwd(),
  root = resolve(here, "mobile/dist"),
  out = process.env.QA_EVIDENCE || "mobile-ui-evidence";
await mkdir(out, { recursive: true });
const server = createServer(async (req, res) => {
  try {
    const name =
        decodeURIComponent(new URL(req.url, "http://localhost").pathname).replace(/^\//, "") ||
        "index.html",
      path = resolve(root, name);
    if (!path.startsWith(root + "/")) throw Error();
    const raw = await readFile(path);
    res.writeHead(200, {
      "content-type":
        {
          ".js": "text/javascript",
          ".html": "text/html",
          ".css": "text/css",
          ".svg": "image/svg+xml",
        }[extname(path)] || "application/octet-stream",
    });
    res.end(raw);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  headless: true,
  args: ["--no-sandbox"],
});
const id = "10000000-1111-4111-8111-111111111111",
  prop = "20000000-1111-4111-8111-111111111111";
const fixture = {
  id,
  email: "mobile@example.invalid",
  aud: "authenticated",
  role: "authenticated",
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: {},
  created_at: new Date().toISOString(),
};
const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token =
  enc({ alg: "HS256", typ: "JWT" }) +
  "." +
  enc({
    sub: id,
    aud: "authenticated",
    exp: Math.floor(Date.now() / 1000) + 3600,
    role: "authenticated",
  }) +
  ".AAAAAAAAAA";
const report = [];
try {
  for (const [width, height] of [
    [320, 700],
    [390, 844],
    [820, 1180],
  ]) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
    const rows = [
      {
        id: prop,
        section: "my-home",
        title: "Sample property",
        subtitle: "Fictional workspace",
        fields: [["Rooms", "3"]],
        created_at: new Date().toISOString(),
        property_id: null,
        workspace_id: null,
      },
    ];
    await page.route("**/mobile/capabilities", (r) =>
      r.fulfill({ json: { version: 1, accounts: false, push: false } }),
    );
    await page.route("https://*.supabase.co/**", async (r) => {
      const url = new URL(r.request().url()),
        table = url.pathname.split("/").pop(),
        method = r.request().method();
      let data,
        code = 200;
      if (url.pathname === "/auth/v1/token")
        data = {
          access_token: token,
          refresh_token: "test-refresh",
          token_type: "bearer",
          expires_in: 3600,
          user: fixture,
        };
      else if (url.pathname === "/auth/v1/user") data = fixture;
      else if (table === "home_items" && method === "POST") {
        const row = r.request().postDataJSON();
        rows.push({ ...row, created_at: new Date().toISOString() });
        data = { id: row.id };
        code = 201;
      } else if (table === "home_items" && method === "PATCH") {
        const row = rows.find((x) => x.id === url.searchParams.get("id")?.slice(3));
        Object.assign(row, r.request().postDataJSON());
        data = { id: row.id };
      } else if (table === "home_items") data = rows;
      else if (table === "workspaces") data = [];
      else if (table === "profiles") data = { display_name: "QA", plan: "home" };
      else if (table === "my_ai_allowances")
        data = [{ feature: "ai_captures", enabled: true, monthly_limit: 20, used: 2 }];
      else data = [];
      await r.fulfill({ status: code, json: data });
    });
    await page.route("**/api/mobile/v1/askSera", (r) =>
      r.fulfill({
        json: {
          reply: "Your sample property is saved.",
          refs: [{ id: prop, section: "my-home", title: "Sample property" }],
        },
      }),
    );
    const heading = (n) => page.getByRole("heading", { name: n, exact: true });
    async function audit(screen) {
      await page.addScriptTag({ path: join(here, "mobile/node_modules/axe-core/axe.min.js") });
      const violations = await page.evaluate(async () =>
        (
          await window.axe.run(document, {
            runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
          })
        ).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
      );
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      );
      report.push({ width, height, screen, overflow, violations });
      assert.equal(overflow, false, screen + " horizontal overflow");
    }
    await page.goto("http://127.0.0.1:" + port);
    await heading("Open your workspace").waitFor();
    await audit("sign-in");
    await page.getByLabel("Email", { exact: true }).fill(fixture.email);
    await page.getByLabel("Password", { exact: true }).fill("test-only-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await heading("Your workspace").waitFor();
    await audit("home");
    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await nav.getByRole("button", { name: "Passports" }).click();
    await page.getByRole("button", { name: "Create a record" }).click();
    await page.getByLabel("Title", { exact: true }).fill("QA asset");
    await page.getByRole("button", { name: "Save record" }).click();
    await heading("Passports").waitFor();
    await page.getByRole("button", { name: /QA asset/ }).click();
    await heading("QA asset").waitFor();
    await audit("asset-passport");
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("Title", { exact: true }).fill("Updated asset");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await heading("Updated asset").waitFor();
    await nav.getByRole("button", { name: "Add", exact: true }).click();
    await heading("Add anything").waitFor();
    await audit("capture");
    await page.getByRole("button", { name: "Import email" }).click();
    await page.getByLabel("Order confirmation or e-receipt").fill("Fictional order receipt");
    await nav.getByRole("button", { name: "Home" }).click();
    await nav.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByLabel("Order confirmation or e-receipt").waitFor();
    assert.equal(
      await page.getByLabel("Order confirmation or e-receipt").inputValue(),
      "Fictional order receipt",
    );
    await nav.getByRole("button", { name: "Sera" }).click();
    await heading("Sera").waitFor();
    await audit("sera");
    await page.getByRole("checkbox").check();
    await page.getByLabel("Question", { exact: true }).fill("What is my property?");
    await page.getByRole("button", { name: "Ask Sera", exact: true }).click();
    await page.getByRole("button", { name: /Sample property/ }).click();
    await heading("Sample property").waitFor();
    await page.getByRole("button", { name: "Open workspace menu" }).click();
    await page.getByRole("button", { name: "Plan and usage" }).click();
    await page.getByText("AI captures", { exact: true }).waitFor();
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await audit("plan-large-type");
    await page.close();
  }
} finally {
  await writeFile(join(out, "layout-a11y.json"), JSON.stringify(report, null, 2));
  await browser.close();
  await new Promise((r) => server.close(r));
}
const bad = report.filter((x) => x.violations.length || x.overflow);
if (bad.length) throw Error(JSON.stringify(bad));
console.log(
  "Passed " +
    report.length +
    " width/screen accessibility checks and three account, create/edit/reopen, draft, assistant and navigation journeys against fixture data.",
);
