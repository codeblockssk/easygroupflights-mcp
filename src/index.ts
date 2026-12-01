import type { CallContext, Env } from './types.ts'
import { llmsTxt, robotsTxt, sitemapXml } from './lib/crawl.ts'
import { homepage } from './lib/homepage.ts'
import { handleRpc } from './lib/protocol.ts'
import { DESCRIPTION, SERVER_INFO, serverCard, SUPPORTED_PROTOCOLS } from './lib/server-card.ts'
import { toolsFor } from './tools/index.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Max-Age': '86400',
}

function json(body: unknown, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  })
}

/**
 * The gateway's calls carry its service token. Anything else — a wrong token
 * included — is served as a direct caller: the server is public, so the token
 * marks the gateway rather than gating everyone else.
 */
async function callerOf(request: Request, env: Env): Promise<CallContext> {
  const presented = request.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1] ?? ''
  if (!env.GATEWAY_TOKEN || !presented)
    return { gateway: false }
  // Compared as digests, so the comparison takes the same time whatever matches.
  const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  const [a, b] = await Promise.all([digest(presented), digest(env.GATEWAY_TOKEN)])
  return { gateway: (crypto.subtle as unknown as { timingSafeEqual: (x: Uint8Array, y: Uint8Array) => boolean }).timingSafeEqual(a, b) }
}

/**
 * One gateway caller stands for many travellers, so it gets its own, larger
 * budget; a direct caller gets one per address. An unbound limit is no limit,
 * which keeps local development and the tests unthrottled.
 */
async function withinLimit(request: Request, env: Env, context: CallContext) {
  const limiter = context.gateway ? env.GATEWAY_LIMIT : env.DIRECT_LIMIT
  if (!limiter)
    return true
  const key = context.gateway ? 'gateway' : (request.headers.get('CF-Connecting-IP') ?? 'unknown')
  return (await limiter.limit({ key })).success
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (request.method === 'OPTIONS')
      return new Response(null, { status: 204, headers: CORS })

    if (url.pathname === '/mcp') {
      // We never open a server-initiated stream, so there is nothing to GET.
      // The transport allows saying so with 405.
      if (request.method !== 'POST')
        return json({ error: 'Use POST for MCP messages.' }, 405)

      let body: unknown
      try {
        body = await request.json()
      }
      catch {
        return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400)
      }

      const context = await callerOf(request, env)
      if (!await withinLimit(request, env, context)) {
        const tooMany = json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Too many requests. Wait a minute and try again.' } }, 429)
        tooMany.headers.set('Retry-After', '60')
        return tooMany
      }

      const { status, payload } = await handleRpc(body, toolsFor(env), env, context)
      return json(payload, status)
    }

    // Lets a directory or a client confirm what this is without speaking MCP.
    if (url.pathname === '/.well-known/mcp.json') {
      return json({
        ...SERVER_INFO,
        description: DESCRIPTION,
        homepage: env.SITE_URL,
        endpoint: `${url.origin}/mcp`,
        transport: 'streamable-http',
        protocolVersions: SUPPORTED_PROTOCOLS,
        tools: toolsFor(env).map(t => ({ name: t.name, title: t.title })),
      })
    }

    // The card directory scanners look for. Built from the same tool list as
    // tools/list, so it names only what the server advertises right now.
    if (url.pathname === '/.well-known/mcp/server-card.json' && (request.method === 'GET' || request.method === 'HEAD')) {
      const card = json(request.method === 'HEAD' ? null : serverCard(toolsFor(env), { origin: url.origin, homepage: env.SITE_URL }))
      card.headers.set('Cache-Control', 'public, max-age=300')
      return card
    }

    // Reports which back ends are wired up. Group quoting fails closed when the
    // intake is unconfigured, which is safe but silent — this makes it visible
    // without submitting an enquiry to find out.
    if (url.pathname === '/health') {
      return json({
        ok: true,
        tools: toolsFor(env).length,
        groupQuote: Boolean(env.AUTOPILOT_URL && env.AUTOPILOT_API_KEY),
        fareSearch: Boolean(env.PELIKAN_MCP_URL),
      })
    }

    if (url.pathname === '/') {
      return new Response(homepage(env, url.origin), {
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
      })
    }

    // What crawlers and answer engines fetch first. Plain text and XML, cached
    // like the root, since they change only with a deploy.
    const crawl: Record<string, [string, () => string]> = {
      '/robots.txt': ['text/plain; charset=utf-8', () => robotsTxt(url.origin)],
      '/sitemap.xml': ['application/xml; charset=utf-8', () => sitemapXml(url.origin)],
      '/llms.txt': ['text/plain; charset=utf-8', () => llmsTxt(env, url.origin)],
    }
    if (crawl[url.pathname] && (request.method === 'GET' || request.method === 'HEAD')) {
      const [type, body] = crawl[url.pathname]
      return new Response(request.method === 'HEAD' ? null : body(), {
        headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' },
      })
    }

    return json({ error: 'Not found' }, 404)
  },
}
