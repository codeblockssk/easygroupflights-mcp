import type { Env } from '../types.ts'
import type { Market } from './markets.ts'
import { MARKETS } from './markets.ts'

/**
 * Everything citable for one market, as one list: the market site's guide
 * pages and every published post of the blog that serves it. The resources
 * and the search tool read the same sources through the helpers here, so a
 * page an agent can read is a page it can find, and the other way round.
 *
 * Every source is fetched on demand and cached for an hour at the edge, so a
 * new guide or a new post reaches agents without a redeploy here.
 */
export interface Doc {
  title: string
  /** The public canonical URL: what a reader follows and what gets cited. */
  url: string
  type: 'guide' | 'study' | 'article'
  /** YYYY-MM-DD. Guides have none: their pages carry no publication date. */
  published?: string
  /** YYYY-MM-DD: the blog's updated_at, or the guide's sitemap lastmod. */
  updated?: string
  excerpt: string
  headings: string[]
  body?: string
}

export interface Guide { uri: string, title: string, description: string, markdown: string }

export const BLOG = { en: 'https://easygroupflights.com/blog', pl: 'https://grupoweloty.pl/blog' } as const
export type Blog = keyof typeof BLOG

/**
 * The tag that makes a post a study. Publishing a post with this tag is all it
 * takes to list it as a study resource and type it `study` in search — there
 * is no slug list here to keep in step.
 */
export const STUDY_TAG: Record<Blog, string> = { en: 'data-desk', pl: 'dane-i-badania' }

/** Austria has no blog yet, so it reads the English one, as its resources always have. */
export function blogFor(market: Market): Blog {
  return market === 'pl' ? 'pl' : 'en'
}

// The timeout is renewed per request: AbortSignal.timeout starts when it is
// made. Built as a plain record and cast once, because `cf` exists only in the
// Workers' RequestInit and the market sites' build typechecks this module
// against Node's.
const CACHE = { cf: { cacheTtl: 3600, cacheEverything: true } }
export const cached = (): RequestInit => ({ ...CACHE, signal: AbortSignal.timeout(8_000) }) as RequestInit

export function contentKey(env: Env, blog: Blog) {
  return blog === 'pl' ? env.GHOST_CONTENT_KEY_PL : env.GHOST_CONTENT_KEY_EN
}

export async function guides(domain: string): Promise<Guide[]> {
  const res = await fetch(`https://${domain}/mcp-resources.json`, cached())
  return res.ok ? res.json() as Promise<Guide[]> : []
}

/** Guide URL → its sitemap lastmod. The guides' own JSON carries no dates. */
async function lastModified(domain: string): Promise<Map<string, string>> {
  const res = await fetch(`https://${domain}/sitemap.xml`, cached())
  const dates = new Map<string, string>()
  if (!res.ok)
    return dates
  for (const [entry] of (await res.text()).matchAll(/<url>[\s\S]*?<\/url>/g)) {
    const loc = entry.match(/<loc>\s*([^<\s]+)\s*<\/loc>/)?.[1]
    const lastmod = entry.match(/<lastmod>\s*(\d{4}-\d{2}-\d{2})/)?.[1]
    if (loc && lastmod)
      dates.set(loc, lastmod)
  }
  return dates
}

interface Post {
  slug: string
  title: string
  url: string
  custom_excerpt: string | null
  excerpt?: string | null
  published_at?: string | null
  updated_at?: string | null
  html?: string | null
  tags?: { slug: string, name: string }[]
}

// Ghost caps `limit=all` on some installs, so the posts are paged instead. The
// page cap only stops a feed whose `next` never ends from looping forever.
const PAGE_SIZE = 100
const MAX_PAGES = 20

/**
 * Every published post of one blog (the Content API never returns scheduled
 * ones). A page that fails ends the walk with the pages already read: a
 * hundred posts are more use than none.
 */
async function allPosts(env: Env, blog: Blog): Promise<Post[]> {
  const key = contentKey(env, blog)
  if (!key)
    return []
  const posts: Post[] = []
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetch(`${BLOG[blog]}/ghost/api/content/posts/?key=${key}&limit=${PAGE_SIZE}&page=${page}`
      + '&formats=html&include=tags&fields=slug,title,url,custom_excerpt,excerpt,published_at,updated_at,html', cached())
    if (!res.ok)
      break
    const body = await res.json() as { posts?: Post[], meta?: { pagination?: { next?: number | null } } }
    posts.push(...(body.posts ?? []))
    if (!body.meta?.pagination?.next)
      break
  }
  return posts
}

/** The posts carrying the blog's study tag, the list the study resources are made of. */
export async function studyPosts(env: Env, blog: Blog): Promise<Pick<Post, 'slug' | 'title' | 'custom_excerpt' | 'url'>[]> {
  const key = contentKey(env, blog)
  if (!key)
    return []
  const filter = `tag:${STUDY_TAG[blog]}`
  const res = await fetch(`${BLOG[blog]}/ghost/api/content/posts/?key=${key}&filter=${encodeURIComponent(filter)}&fields=slug,title,custom_excerpt,url&limit=all`, cached())
  if (!res.ok)
    return []
  return ((await res.json() as { posts?: Post[] }).posts ?? [])
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' }

export function decodeEntities(text: string) {
  return text.replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (_, name: string) => name === '#39' ? '\'' : ENTITIES[name])
}

/** The text of every h2 and h3, in order. */
export function htmlHeadings(html: string) {
  return [...html.matchAll(/<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/gi)]
    .map(([, inner]) => decodeEntities(inner.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

/** The `#` lines of a guide's markdown, without the hashes. */
function markdownHeadings(markdown: string) {
  return [...markdown.matchAll(/^#{1,6}[ \t]+(\S.*)$/gm)].map(([, text]) => text.trim()).filter(Boolean)
}

const EXCERPT_MAX = 300

/** At most 300 characters, cut on a word boundary and marked with an ellipsis. */
export function clip(text: string, max = EXCERPT_MAX) {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= max)
    return flat
  const cut = flat.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return `${(space > 0 ? cut.slice(0, space) : cut.slice(0, max - 1)).replace(/[\s,;:.–—-]+$/, '')}…`
}

const day = (iso?: string | null) => iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : undefined

/** A source that errors answers with nothing, so the other sources still do. */
async function soft<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await work()
  }
  catch {
    return fallback
  }
}

export async function loadLibrary(env: Env, market: Market): Promise<Doc[]> {
  const { domain } = MARKETS[market]
  const blog = blogFor(market)
  const [pages, dates, posts] = await Promise.all([
    soft(() => guides(domain), []),
    soft(() => lastModified(domain), new Map<string, string>()),
    soft(() => allPosts(env, blog), []),
  ])

  const guideDocs: Doc[] = pages.map(g => ({
    title: g.title,
    url: g.uri,
    type: 'guide',
    updated: dates.get(g.uri),
    excerpt: clip(g.description ?? ''),
    headings: markdownHeadings(g.markdown ?? ''),
  }))

  const postDocs: Doc[] = posts.map(p => ({
    title: p.title,
    url: p.url,
    type: p.tags?.some(t => t.slug === STUDY_TAG[blog]) ? 'study' : 'article',
    published: day(p.published_at),
    updated: day(p.updated_at),
    excerpt: clip(p.custom_excerpt ?? p.excerpt ?? ''),
    headings: htmlHeadings(p.html ?? ''),
  }))

  return [...guideDocs, ...postDocs]
}
