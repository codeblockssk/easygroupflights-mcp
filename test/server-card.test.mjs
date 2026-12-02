// The server card is what directory scanners read at
// /.well-known/mcp/server-card.json. It must agree with what the server says
// over MCP itself, and the older /.well-known/mcp.json must not move.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import worker from '../src/index.ts'
import { handleRpc } from '../src/lib/protocol.ts'
import { toolsFor } from '../src/tools/index.ts'

const ORIGIN = 'https://mcp.easygroupflights.com'
const env = { SITE_URL: 'https://easygroupflights.com', GROUP_MIN_PASSENGERS: '10' }
const withFares = { ...env, PELIKAN_MCP_URL: 'https://example.test/mcp' }
const get = (path, e = env, method = 'GET') => worker.fetch(new Request(`${ORIGIN}${path}`, { method }), e)
const card = async (e = env) => (await get('/.well-known/mcp/server-card.json', e)).json()

test('the card answers 200 JSON, cached and open to any origin', async () => {
  const res = await get('/.well-known/mcp/server-card.json')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('Content-Type'), 'application/json')
  assert.equal(res.headers.get('Cache-Control'), 'public, max-age=300')
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*')
  assert.equal(typeof (await res.json()).serverInfo, 'object')
})

test('HEAD answers without a body; other methods 404', async () => {
  const head = await get('/.well-known/mcp/server-card.json', env, 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('Content-Type'), 'application/json')
  assert.equal(await head.text(), '')
  assert.equal((await get('/.well-known/mcp/server-card.json', env, 'POST')).status, 404)
})

test('serverInfo, capabilities and protocol versions match what initialize returns', async () => {
  const { result } = (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }, toolsFor(env), env)).payload
  const { serverInfo, capabilities, protocolVersions } = await card()
  assert.equal(serverInfo.name, result.serverInfo.name)
  assert.equal(serverInfo.version, result.serverInfo.version)
  assert.equal(serverInfo.title, 'EasyGroupFlights')
  assert.deepEqual(capabilities, result.capabilities)
  assert.equal(protocolVersions[0], result.protocolVersion)
})

test('tools are the advertised tools, in tools/list order, with and without the fare service', async () => {
  for (const e of [env, withFares]) {
    const { tools } = await card(e)
    assert.deepEqual(tools.map(t => t.name), toolsFor(e).map(t => t.name))
    for (const tool of tools)
      assert.deepEqual(Object.keys(tool), ['name', 'title', 'description'], tool.name)
  }
  assert.ok((await card(withFares)).tools.length > (await card(env)).tools.length)
})

test('the guide search is on the card with or without the fare service, right after service info', async () => {
  for (const e of [env, withFares]) {
    const names = (await card(e)).tools.map(t => t.name)
    assert.equal(names[names.indexOf('egf_get_service_info') + 1], 'egf_search_guides')
  }
})

test('transport is streamable HTTP at /mcp, with no credentials required', async () => {
  const { transport, authentication, homepage, documentation } = await card()
  assert.deepEqual(transport, { type: 'streamable-http', url: `${ORIGIN}/mcp` })
  assert.ok(transport.url.endsWith('/mcp'))
  assert.deepEqual(authentication, { required: false })
  assert.equal(homepage, env.SITE_URL)
  assert.equal(documentation, `${ORIGIN}/`)
})

test('the card module stays pure, so the website build can import it', () => {
  const source = readFileSync(new URL('../src/lib/server-card.ts', import.meta.url), 'utf8')
  const imports = [...source.matchAll(/^import .*$/gm)].map(m => m[0])
  assert.ok(imports.every(line => line.startsWith('import type ')), imports.join('\n'))
  assert.ok(!/\b(?:env|fetch|caches|crypto)\b/.test(source.replace(/^\/\/.*$|^\s*\*.*$/gm, '')))
})

test('/.well-known/mcp.json is unchanged', async () => {
  const titles = {
    egf_get_service_info: 'About easygroupflights',
    egf_search_guides: 'Search easygroupflights guides and studies',
    egf_prepare_group_quote: 'Prepare a group flight quote request',
    egf_request_group_quote: 'Send a group flight quote request',
    egf_search_flights: 'Search flights for a small party',
    egf_get_offer: 'Get one flight offer',
  }
  for (const [e, names] of [
    [env, ['egf_get_service_info', 'egf_search_guides', 'egf_prepare_group_quote', 'egf_request_group_quote']],
    [withFares, Object.keys(titles)],
  ]) {
    const res = await get('/.well-known/mcp.json', e)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('Content-Type'), 'application/json')
    assert.equal(res.headers.get('Cache-Control'), null)
    assert.equal(await res.text(), JSON.stringify({
      name: 'easygroupflights',
      version: '2.2.0',
      description: 'Group flight quotes for parties of 10 or more, from easygroupflights.com.',
      homepage: 'https://easygroupflights.com',
      endpoint: `${ORIGIN}/mcp`,
      transport: 'streamable-http',
      protocolVersions: ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'],
      tools: names.map(name => ({ name, title: titles[name] })),
    }))
  }
})
