import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {webGatewayFetch} from './private-fetch.mjs'

const origin = 'https://aws-staging.matrixkeep.com'
const config = {APP_ENV:'staging', APP_ORIGIN:origin, SUPABASE_URL:origin, MK_WEB_LOCAL_API:'web-v1'}
const local = webGatewayFetch(config)

test('reject other tasks, origins and routes before dispatch', async () => {
  for (const key of Object.keys(config)) assert.throws(() => webGatewayFetch({...config, [key]:''}))
  for (const suffix of ['.example.org/auth/v1/user','@example.org/auth/v1/user','/auth/v1/a/../../../api',
    '/auth/v1/%2e%2e','/auth/v1/%252e','/auth/v1/a%2fb','/rest/v1/a\\b','/storage/v1/file',
    '/realtime/v1/socket','/api/internal/connector-tick','/rest/v1/a#frag','/auth/v1//user']) {
    await assert.rejects(local(origin + suffix), /Unsupported/)
  }
})
test('real HTTP loopback preserves SDK semantics and rejects redirects', async t => {
  const seen = []
  const server = createServer(async (req,res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    seen.push([req.method, req.url, req.headers, body])
    if (req.url === '/auth/v1/redirect') res.writeHead(302, {location:'/auth/v1/leak'})
    else res.writeHead(401)
    res.end('{}')
  })
  await new Promise((resolve,reject) => server.once('error',reject).listen(8081,'127.0.0.1',resolve))
  t.after(() => server.close())
  const route = '/rest/v1/rpc/sample?select=id%2Cname'
  const response = await local(new Request(origin + route, {method:'POST', body:'{}',
    headers:{apikey:'fixture',authorization:'Bearer fixture',prefer:'return=representation',
      cookie:'fixture', 'x-forwarded-for':'fixture', 'x-role':'fixture'}}))
  assert.equal(response.status,401)
  await response.text()
  const [method,path,headers,body] = seen[0]
  assert.deepEqual([method,path,body],['POST',route,'{}'])
  assert.equal(headers.apikey,'fixture')
  assert.equal(headers.authorization,'Bearer fixture')
  assert.equal(headers.prefer,'return=representation')
  for (const key of ['cookie','x-forwarded-for','x-role']) assert.equal(headers[key],undefined)
  await assert.rejects(local(origin + '/auth/v1/redirect'), /fetch failed/)
  await assert.rejects(local(origin + '/auth/v1/user',{signal:AbortSignal.abort()}),{name:'AbortError'})
  assert.equal(seen.length,2)
})
