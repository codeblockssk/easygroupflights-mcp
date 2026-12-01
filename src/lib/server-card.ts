// What the server says about itself before anyone speaks MCP to it.
//
// Pure on purpose: no env, no fetch, no Worker globals. The Worker serves the
// card at /.well-known/mcp/server-card.json, and the market sites' build
// imports this same module to publish the card on their own domains, so the
// two copies cannot drift apart.
import type { Tool } from '../types.ts'

export const SERVER_INFO = { name: 'easygroupflights', version: '2.1.0' }

/** The one-liner that /.well-known/mcp.json and the server card both give. */
export const DESCRIPTION = 'Group flight quotes for parties of 10 or more, from easygroupflights.com.'

// Newest first. We answer in the client's version when we speak it, which is
// what the spec asks for, and fall back to our newest when we do not.
export const SUPPORTED_PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

/** What `initialize` announces. None of the three lists changes while the server runs. */
export const CAPABILITIES = {
  tools: { listChanged: false },
  resources: { listChanged: false },
  prompts: { listChanged: false },
}

/**
 * The MCP server card, in the shape directory scanners read: who the server
 * is, where to connect, that no credentials are needed, and the tools it
 * lists, in tools/list order. `origin` is where the server answers;
 * `homepage` the site people use.
 */
export function serverCard(
  tools: Pick<Tool, 'name' | 'title' | 'description'>[],
  { origin, homepage }: { origin: string, homepage: string },
) {
  return {
    serverInfo: { name: SERVER_INFO.name, title: 'EasyGroupFlights', version: SERVER_INFO.version },
    description: DESCRIPTION,
    homepage,
    documentation: `${origin}/`,
    transport: { type: 'streamable-http', url: `${origin}/mcp` },
    capabilities: CAPABILITIES,
    authentication: { required: false },
    protocolVersions: SUPPORTED_PROTOCOLS,
    tools: tools.map(({ name, title, description }) => ({ name, title, description })),
  }
}
