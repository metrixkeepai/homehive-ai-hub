import { createServer } from "node:http";
import { linkResponse } from "./mobile-links.mjs";
import { validateEnvironment } from "./environment.mjs";
import { createReadinessClient } from "./readiness-client.mjs";
validateEnvironment(process.env);
if (
  process.env.APP_ENV !== "staging" ||
  process.env.EXPECTED_SUPABASE_REF !== "cdfpupivjjamhvmfcvry" ||
  process.env.MOBILE_API_ENABLED !== "true"
)
  throw Error("Mobile staging API requires the staging project");
const { middleware } = await import("../.output/server/index.mjs");
const db = createReadinessClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const app = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, process.env.APP_ORIGIN);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "GET" && ["/health/live", "/health/ready"].includes(url.pathname)) {
      const healthy =
        url.pathname.endsWith("/live") || (await db.rpc("production_readiness")).data === true;
      res.writeHead(healthy ? 200 : 503, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({
          status: healthy ? "ok" : "unavailable",
          source: process.env.MOBILE_SOURCE_SHA,
        }),
      );
    }
    if (req.method === "GET") {
      const page = linkResponse(url, process.env);
      if (page) {
        res.writeHead(page.status, Object.fromEntries(page.headers));
        return res.end(await page.text());
      }
    }
    if (req.method !== "POST" || !/^\/api\/mobile\/v1\/[A-Za-z]+$/.test(url.pathname)) {
      res.writeHead(404);
      return res.end();
    }
    if (Number(req.headers["content-length"] ?? 0) > 15_000_000) {
      res.writeHead(413);
      return res.end();
    }
    await middleware(req, res);
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
app.requestTimeout = 120000;
app.listen(Number(process.env.PORT ?? 8080), "0.0.0.0");
