import type { Env } from '../types.ts'
import { listPrompts } from '../prompts.ts'
import { toolsFor } from '../tools/index.ts'
import { SERVER_INFO } from './server-card.ts'

/**
 * The files a crawler or an answer engine asks for before it reads a site.
 * The root is the only page a person reads here; /mcp answers POST only and
 * /health is for us, so neither belongs in an index. llms.txt lists the tools
 * the server actually advertises, from the same list as tools/list, the
 * server card and /.well-known/mcp.json, so they can never disagree.
 */
export function robotsTxt(origin: string) {
  return `User-agent: *
Allow: /
Disallow: /mcp
Disallow: /health

Sitemap: ${origin}/sitemap.xml
`
}

export function sitemapXml(origin: string) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${origin}/</loc></url>
</urlset>
`
}

export function llmsTxt(env: Env, origin: string) {
  const endpoint = `${origin}/mcp`
  const tools = toolsFor(env).map(t => `- \`${t.name}\` (${t.title}): ${t.description}`).join('\n')
  const prompts = listPrompts().map(p => `- \`${p.name}\` (${p.title}): ${p.description}`).join('\n')
  return `# easygroupflights MCP

> Remote Model Context Protocol server (version ${SERVER_INFO.version}) for group flight quotes: ten or more travellers, answered by the group desk of an IATA-accredited agent (Poland) behind easygroupflights.com, grupoweloty.pl and gruppenfluege.at. Free, no account, no API key.

The server does not invent group fares. For ten or more travellers it sends one complete enquiry, which the traveller confirms first, and a specialist replies by email with a written quote. For nine or fewer it can search live, bookable fares.

## Connect

- Endpoint: ${endpoint} (streamable HTTP, stateless)
- Claude Code: \`claude mcp add --transport http easygroupflights ${endpoint}\`
- Claude Desktop or claude.ai: Settings → Connectors → Add custom connector, then paste the endpoint.
- Server card: ${origin}/.well-known/mcp/server-card.json
- Server manifest (earlier format): ${origin}/.well-known/mcp.json
- MCP registry name: com.easygroupflights/easygroupflights

## Tools

${tools}

## Prompts

${prompts}

## Links

- [Server home and setup](${origin}/)
- [Group quote form for people](${env.SITE_URL}/)
- [Privacy notice](${env.SITE_URL}/mcp-privacy/)
- [Source code (MIT)](https://github.com/codeblockssk/easygroupflights-mcp)
`
}
