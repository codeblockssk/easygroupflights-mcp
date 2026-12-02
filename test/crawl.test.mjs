// robots.txt, sitemap.xml and llms.txt are what crawlers and answer engines
// read first; a 404 on them scored the server down in the SEO/GEO audit.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import worker from '../src/index.ts'
import { toolsFor } from '../src/tools/index.ts'

const ORIGIN = 'https://mcp.easygroupflights.com'
const env = { SITE_URL: 'https://easygroupflights.com', GROUP_MIN_PASSENGERS: '10' }
const get = (path, e = env, method = 'GET') => worker.fetch(new Request(`${ORIGIN}${path}`, { method }), e)

test('robots.txt allows the root, keeps /mcp and /health out and names the sitemap', async () => {
  const res = await get('/robots.txt')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('Content-Type'), /^text\/plain/)
  const body = await res.text()
  assert.match(body, /^User-agent: \*$/m)
  assert.match(body, /^Disallow: \/mcp$/m)
  assert.match(body, /^Disallow: \/health$/m)
  assert.match(body, new RegExp(`^Sitemap: ${ORIGIN}/sitemap.xml$`, 'm'))
})

test('sitemap.xml lists the root and nothing else', async () => {
  const res = await get('/sitemap.xml')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('Content-Type'), /^application\/xml/)
  const locs = [...(await res.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1])
  assert.deepEqual(locs, [`${ORIGIN}/`])
})

test('llms.txt names exactly the tools the server advertises', async () => {
  for (const e of [env, { ...env, PELIKAN_MCP_URL: 'https://example.test/mcp' }]) {
    const body = await (await get('/llms.txt', e)).text()
    const listed = [...body.matchAll(/^- `(egf_[a-z_]+)`/gm)].map(m => m[1])
    assert.deepEqual(listed, toolsFor(e).map(t => t.name))
    assert.ok(listed.includes('egf_search_guides'), 'the guide search is missing')
  }
})

test('llms.txt opens with a title and summary, and gives the endpoint', async () => {
  const res = await get('/llms.txt')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('Content-Type'), /^text\/plain/)
  const body = await res.text()
  assert.match(body, /^# easygroupflights MCP\n\n> /)
  assert.ok(body.includes(`${ORIGIN}/mcp`))
  assert.ok(!/%/.test(body), 'llms.txt quotes a percentage')
})

test('llms.txt points at the server card first and keeps the older manifest', async () => {
  const body = await (await get('/llms.txt')).text()
  const card = body.indexOf(`- Server card: ${ORIGIN}/.well-known/mcp/server-card.json\n`)
  const manifest = body.indexOf(`${ORIGIN}/.well-known/mcp.json\n`)
  assert.ok(card > -1, 'no server card line')
  assert.ok(manifest > card, 'the older manifest is not the line after')
})

test('HEAD answers without a body; other paths still 404', async () => {
  const head = await get('/llms.txt', env, 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  assert.equal((await get('/robots.txt', env, 'POST')).status, 404)
  assert.equal((await get('/nope.txt')).status, 404)
})
