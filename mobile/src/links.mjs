export function callback(raw, origin, appId) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.username || u.password || u.port || u.hash) return null;
  const native = u.protocol === appId + ":" && u.hostname === "oauth";
  const web = u.origin === origin;
  const provider = native
    ? u.pathname.slice(1)
    : web && u.pathname.startsWith("/mobile/oauth/")
      ? u.pathname.slice(14)
      : "";
  if (!["google", "microsoft"].includes(provider)) return null;
  const state = u.searchParams.getAll("state"),
    code = u.searchParams.getAll("code"),
    error = u.searchParams.getAll("error");
  if (
    state.length !== 1 ||
    !/^[A-Za-z0-9_-]{32,100}$/.test(state[0]) ||
    code.length > 1 ||
    error.length > 1 ||
    Boolean(code.length) === Boolean(error.length)
  )
    return null;
  if (code.length && (!code[0] || code[0].length > 2000)) return null;
  return { provider, state: state[0], code: code[0] ?? null };
}
