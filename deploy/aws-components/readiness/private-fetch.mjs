// Server-only Supabase SDK transport for the web task's co-located gateway.
// Never install as a global fetch replacement.
const origin = 'https://aws-staging.matrixkeep.com'
export function webGatewayFetch(env) {
  if (env.APP_ENV !== 'staging' || env.APP_ORIGIN !== origin ||
      env.SUPABASE_URL !== origin || env.MK_WEB_LOCAL_API !== 'web-v1') {
    throw new Error('Invalid web task API configuration')
  }
  return async function localApi(input, init) {
    const raw = input instanceof Request ? input.url : String(input)
    const path = raw.split('?')[0]
    if (!path.startsWith(origin + '/') || raw.includes('#') ||
        /[\x00-\x20\x7f]/.test(raw) ||
        !/^\/(auth|rest)\/v1\/[A-Za-z0-9_$.~-]+(?:\/[A-Za-z0-9_$.~-]+)*\/?$/.test(path.slice(origin.length)) ||
        path.split('/').some(s => s === '.' || s === '..')) {
      throw new Error('Unsupported web task API route')
    }
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.origin !== origin || path !== origin + url.pathname) throw new Error('Unexpected API origin')
    const headers = new Headers(request.headers)
    for (const key of [...headers.keys()]) {
      if (/^(x-forwarded-|x-real-|x-user-|x-role$|forwarded$|host$|cookie|proxy-|connection$|upgrade$|transfer-encoding$|content-length$|keep-alive$|te$|trailer$)/i.test(key)) headers.delete(key)
    }
    return fetch('http://127.0.0.1:8081' + url.pathname + url.search, {
      method: request.method, headers, signal: request.signal, body: request.body,
      duplex: 'half', credentials: 'omit', redirect: 'error'
    })
  }
}
