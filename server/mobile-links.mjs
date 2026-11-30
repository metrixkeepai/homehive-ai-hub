const providers = new Set(["google", "microsoft"]);
export function linkResponse(url, env) {
  const stage = env.APP_ENV === "staging",
    id = stage ? "com.matrixkeep.app.staging" : "com.matrixkeep.app";
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  if (url.pathname === "/mobile/capabilities")
    return json({
      version: 1,
      accounts: env.MOBILE_ACCOUNT_LIFECYCLE_READY === "true",
      push: env.MOBILE_PUSH_DELIVERY_READY === "true",
    });
  if (url.pathname === "/.well-known/apple-app-site-association") {
    const team = env.MOBILE_APPLE_TEAM_ID;
    if (!/^[A-Z0-9]{10}$/.test(team ?? ""))
      return json({ error: "Association is not configured" }, 503);
    return json({
      applinks: {
        details: [
          {
            appIDs: [team + "." + id],
            components: [
              { "/": "/mobile/oauth/*" },
              { "/": "/mobile/auth/*" },
              { "/": "/app/*/*" },
            ],
          },
        ],
      },
    });
  }
  if (url.pathname === "/.well-known/assetlinks.json") {
    const prints = (env.MOBILE_ANDROID_CERT_SHA256 ?? "")
      .split(",")
      .filter((p) => /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/i.test(p));
    if (!prints.length) return json({ error: "Association is not configured" }, 503);
    return json([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: { namespace: "android_app", package_name: id, sha256_cert_fingerprints: prints },
      },
    ]);
  }
  if (/^\/mobile\/auth\/(reset|verify|signin)$/.test(url.pathname)) {
    const codes = url.searchParams.getAll("code");
    if (codes.length !== 1 || !codes[0] || codes[0].length > 2000)
      return json({ error: "Invalid sign-in response" }, 400);
    return landing(
      id +
        "://auth/" +
        url.pathname.split("/").pop() +
        "?" +
        new URLSearchParams({ code: codes[0] }),
    );
  }
  const provider = url.pathname.slice("/mobile/oauth/".length);
  if (!url.pathname.startsWith("/mobile/oauth/") || !providers.has(provider)) return null;
  const state = url.searchParams.getAll("state"),
    codes = url.searchParams.getAll("code"),
    errors = url.searchParams.getAll("error");
  if (
    state.length !== 1 ||
    !/^[A-Za-z0-9_-]{32,100}$/.test(state[0]) ||
    codes.length > 1 ||
    errors.length > 1 ||
    Boolean(codes.length) === Boolean(errors.length) ||
    (codes.length && (!codes[0] || codes[0].length > 2000))
  )
    return json({ error: "Invalid consent response" }, 400);
  const params = new URLSearchParams({
    state: state[0],
    ...(codes.length ? { code: codes[0] } : { error: "denied" }),
  });
  const href = id + "://oauth/" + provider + "?" + params.toString().replaceAll("&", "&amp;");
  return landing(href);
}
function landing(href) {
  return new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Return to MatrixKeep</title><main><h1>Return to MatrixKeep</h1><p>Continue in the app on this device.</p><a href="' +
      href +
      '">Open MatrixKeep</a></main></html>',
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  );
}
