export function authReturn(raw, origin, appId) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.hash || url.username || url.password || url.port) return null;
  const kind =
    url.origin === origin && url.pathname.startsWith("/mobile/auth/")
      ? url.pathname.slice("/mobile/auth/".length)
      : url.protocol === appId + ":" && url.host === "auth"
        ? url.pathname.slice(1)
        : "";
  const codes = url.searchParams.getAll("code");
  if (
    !["reset", "signin", "verify"].includes(kind) ||
    codes.length !== 1 ||
    !codes[0] ||
    codes[0].length > 2000
  )
    return null;
  return { kind, code: codes[0] };
}
