import type { Blog } from './lib/library.ts'
import type { Env } from './types.ts'
import { BLOG, cached, contentKey, guides, studyPosts } from './lib/library.ts'
import { htmlToMarkdown } from './lib/markdown.ts'
import { MARKETS } from './lib/markets.ts'

/**
 * Citable material for agents: each market's guide pages and the published
 * studies, served as MCP resources so an agent can quote them instead of
 * paraphrasing from memory. The URI of every resource is the page's public
 * URL, so a resource that gets cited is already a link a reader can follow.
 *
 * Guides come from the /mcp-resources.json the website build emits for each
 * market — the same markdown as its llms-full.txt. Studies are every post
 * carrying the blog's study tag (STUDY_TAG in lib/library.ts), read from its
 * Ghost Content API; Austria has no blog yet, so it lists the English studies.
 * Both are fetched on demand and cached for an hour at the edge, so a new page
 * or a newly tagged study reaches agents without a redeploy here.
 */
async function studyIndex(env: Env, blog: Blog) {
  return (await studyPosts(env, blog)).map(p => ({
    slug: p.slug,
    uri: `${BLOG[blog]}/${p.slug}/`,
    title: p.title,
    description: p.custom_excerpt ?? '',
  }))
}

export async function listResources(env: Env) {
  const lists = await Promise.all([
    ...Object.entries(MARKETS).map(async ([, m]) => (await guides(m.domain)).map(g => ({
      uri: g.uri,
      name: g.uri.replace(/^https:\/\//, '').replace(/\/$/, ''),
      title: g.title,
      description: `${g.description} (${m.language}, ${m.domain})`,
      mimeType: 'text/markdown',
    }))),
    ...(['en', 'pl'] as const).map(async blog => (await studyIndex(env, blog)).map(s => ({
      uri: s.uri,
      name: s.uri.replace(/^https:\/\//, '').replace(/\/$/, ''),
      title: `Study: ${s.title}`,
      description: s.description,
      mimeType: 'text/markdown',
    }))),
  ])
  return lists.flat()
}

export async function readResource(uri: string, env: Env) {
  for (const [blog, base] of Object.entries(BLOG) as [Blog, string][]) {
    const slug = uri.startsWith(`${base}/`) ? uri.slice(base.length + 1).replace(/\/$/, '') : ''
    // A study is whatever carries the tag now, checked against the same
    // cached list resources/list is built from.
    if (slug && (await studyIndex(env, blog)).some(s => s.slug === slug)) {
      const key = contentKey(env, blog)
      const res = await fetch(`${base}/ghost/api/content/posts/slug/${slug}/?key=${key}&formats=html&fields=title,html,url,published_at`, cached())
      if (!res.ok)
        return null
      const { posts: [post] } = await res.json() as { posts: { title: string, html: string, published_at: string }[] }
      return `# ${post.title}\n\n${uri}\n\nPublished ${post.published_at.slice(0, 10)} by the EGF Data Desk.\n\n${htmlToMarkdown(post.html)}`
    }
  }
  const market = Object.values(MARKETS).find(m => uri.startsWith(`https://${m.domain}/`))
  if (!market)
    return null
  const guide = (await guides(market.domain)).find(g => g.uri === uri)
  return guide ? guide.markdown : null
}
