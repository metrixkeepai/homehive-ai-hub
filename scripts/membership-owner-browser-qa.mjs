import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chromium } from "playwright";

assert.equal(process.env.GITHUB_REF, "refs/heads/staging/membership-compatibility");
const origin = process.env.MEMBERSHIP_CANDIDATE ?? "https://matrixkeep-staging-web-893477687403.europe-west2.run.app";
assert.ok(["https://membership-46654165115-1---matrixkeep-staging-web-msp44mt5hq-nw.a.run.app","https://matrixkeep-staging-web-893477687403.europe-west2.run.app"].includes(origin));
assert.match(process.env.GITHUB_RUN_ID ?? "", /^\d+$/);
const browser = await chromium.launch();
const failures = [];
try {
  for (const audience of (process.env.MEMBERSHIP_CANDIDATE ? ["individual"] : ["individual", "business"])) {
    const recipient = `metrixkeepai+membership-${audience}-${process.env.GITHUB_RUN_ID}@gmail.com`;
    const context = await browser.newContext();
    let step = "owner sign-in";
    try {
      const page = await context.newPage();
      const email =
        audience === "business"
          ? "zaineluvathingal@gmail.com"
          : "zaineluvathingal+matrixkeep-public-individual@gmail.com";
      const password = process.env[audience.toUpperCase() + "_PASSWORD"];
      assert.ok(password, "Protected staging " + audience + " QA credential unavailable");
      await page.goto(origin + "/auth");
      const form = page.locator('form[data-interactive="true"]');
      await form.locator('input[type="email"]').fill(email);
      await form.locator('input[type="password"]').fill(password);
      await form.getByRole("button", { name: "Sign in", exact: true }).click();
      const signedIn = await Promise.race([
        page
          .waitForURL((url) => url.origin === origin && url.pathname.startsWith("/app"))
          .then(() => true),
        page
          .getByText("Invalid login credentials", { exact: true })
          .first()
          .waitFor()
          .then(() => false),
      ]);
      if (!signedIn) {
        failures.push(audience + ": staging Auth rejected the designated owner credentials");
        continue;
      }
      step = "membership page and KPIs";
      await page.goto(origin + (audience === "individual" ? "/app/family" : "/app/team"));
      const invite = page.getByRole("button", { name: "Invite member" });
      await invite.waitFor();
      await page.getByText("Total members", { exact: true }).waitFor();
      await page.getByText("Active", { exact: true }).first().waitFor();
      const existing = page.getByRole("link").filter({ hasText: recipient });
      if (await existing.count()) {
        await existing.click();
        await page.getByRole("button", { name: /resend/i }).click();
        await page.getByText("Invitation queued for delivery.").waitFor();
        console.log(audience + " owner resend passed");
      } else {
        step = "seat availability";
        const text = await page
          .getByText(/seats · Owner, active members and pending invitations/)
          .innerText();
        step = "invitation form";
        await invite.click();
        if (/1\s*\/\s*1 seats/.test(text)) {
          await page.getByRole("dialog").waitFor();
          assert.equal(await page.getByRole("button", { name: "Send invitation" }).count(), 0);
          throw Error("The designated workspace needs one available seat for new-user acceptance.");
        } else {
          const dialog = page.getByRole("dialog");
          await dialog.getByLabel("Name", { exact: true }).fill("Membership QA");
          await dialog.getByLabel("Email", { exact: true }).fill(recipient);
          const temporary = dialog.getByLabel("Temporary password", { exact: true });
          if (audience === "individual") {
            await dialog.getByRole("button", { name: "Generate temporary password" }).click();
            assert.ok((await temporary.inputValue()).length >= 16, "Generated credential missing");
          } else {
            await temporary.fill(randomBytes(18).toString("base64url"));
          }
          step = "invitation submission";
          const validity = () => dialog.locator("form").evaluate(f=>Array.from(f.elements).filter(x=>x.willValidate&&!x.validity.valid).map(x=>({field:x.name,missing:x.validity.valueMissing,type:x.validity.typeMismatch,short:x.validity.tooShort})));
          console.log("Before submit validation",JSON.stringify(await validity()));
          const diagnoses=["Invitation could not be created.","Account provisioning could not complete. Retry the invitation.","Invitation delivery could not be released. Retry the invitation.","Your plan’s member limit has been reached.","This person already has a seat.","Invitation configuration unavailable.","Authentication required."];
          page.on("response",r=>{if(r.request().method()==="POST")console.log("Membership form HTTP",r.status(),r.headers()["x-request-id"]??"");});
          const monitor=setInterval(async()=>{try{if(await dialog.isVisible()){const valid=await dialog.locator("form").evaluate(f=>f.checkValidity());if(!valid)step="client validation "+JSON.stringify(await validity());}for(const label of diagnoses){if(await page.getByText(label,{exact:true}).first().isVisible())step=label;}}catch{}},500);
          monitor.unref();
          await dialog.getByRole("button", { name: "Send invitation" }).click();
          await page.getByText("Invitation queued for delivery.").waitFor();
          step = "pending invitation row";
          await page.getByText(recipient, { exact: true }).first().waitFor();
          console.log(audience + " owner issued a pending invitation");
        }
      }
    } catch (error) {
      failures.push(
        !process.env[audience.toUpperCase() + "_PASSWORD"]
          ? audience + ": protected owner credential unavailable"
          : audience +
              " " +
              step +
              ": " +
              (error.name === "TimeoutError"
                ? "browser acceptance timed out"
                : "browser acceptance failed"),
      );
    } finally {
      await context.close();
    }
  }
  assert.equal(failures.length, 0, failures.join(" | "));
} finally {
  await browser.close();
}
