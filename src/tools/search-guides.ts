import type { Doc } from '../lib/library.ts'
import type { Market } from '../lib/markets.ts'
import type { Env, Tool } from '../types.ts'
import { BLOG, loadLibrary } from '../lib/library.ts'
import { MARKETS, resolveMarket } from '../lib/markets.ts'
import { ToolError } from '../types.ts'

// Resources are something most clients never load by themselves; a tool is
// something the model calls when a question needs it. This one returns the
// operator's own pages for a question, each with its public URL, so an answer
// about deposits or name deadlines can cite the page instead of paraphrasing
// from memory.
//
// Matching is word overlap with light stemming: a few hundred documents per
// market, titles and headings written to be found, and a result that has to
// be explainable. No index, no embeddings, no dependency.

const DEFAULT_LIMIT = 5
const MAX_LIMIT = 10
const QUERY_MIN = 2
const QUERY_MAX = 200

/** The brand a study is cited under: the market site's own. */
const BRAND: Record<Market, string> = { en: 'EasyGroupFlights', pl: 'GrupoweLoty.pl', at: 'EasyGroupFlights' }

type Lang = 'en' | 'pl' | 'de'

// Written without diacritics: they are stripped before the list is consulted.
// One list for all three, since a market's query can come in either of its
// languages (Austria's guides are German, its blog English).
const STOPWORDS = new Set([
  // en
  'the',
  'and',
  'or',
  'of',
  'to',
  'in',
  'on',
  'for',
  'at',
  'by',
  'with',
  'from',
  'after',
  'before',
  'about',
  'is',
  'are',
  'be',
  'can',
  'do',
  'does',
  'how',
  'what',
  'when',
  'which',
  'who',
  'why',
  'it',
  'my',
  'our',
  'we',
  'you',
  'an',
  // pl
  'na',
  'do',
  'od',
  'po',
  'za',
  'ze',
  'we',
  'dla',
  'jak',
  'czy',
  'co',
  'to',
  'jest',
  'sa',
  'nie',
  'kiedy',
  'ile',
  'oraz',
  'albo',
  'lub',
  'przy',
  'przed',
  'pod',
  'nad',
  'ten',
  'ta',
  'te',
  'jaki',
  'jakie',
  'moj',
  'nasz',
  // de
  'der',
  'die',
  'das',
  'den',
  'dem',
  'des',
  'ein',
  'eine',
  'einen',
  'und',
  'oder',
  'mit',
  'von',
  'fur',
  'auf',
  'aus',
  'bei',
  'nach',
  'vor',
  'im',
  'zu',
  'zum',
  'zur',
  'ist',
  'sind',
  'wie',
  'was',
  'wann',
  'wer',
  'ab',
  'es',
  'ich',
  'wir',
])

// One suffix off the end, longest first, leaving at least three letters. Just
// enough that the singular and plural, or the -ing and -ed of a word, meet.
const SUFFIXES: Record<Lang, string[]> = {
  en: ['ing', 'ies', 'ed', 'es', 's', 'e'],
  pl: ['owie', 'ami', 'ach', 'ych', 'ymi', 'ego', 'owi', 'ow', 'om', 'em', 'ej', 'ym', 'ie', 'a', 'e', 'i', 'y', 'u', 'o'],
  de: ['en', 'er', 'es', 'em', 'e', 'n', 's'],
}

export function stem(word: string, lang: Lang) {
  for (const suffix of SUFFIXES[lang]) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
      if (lang === 'en' && suffix === 's' && word.endsWith('ss'))
        return word
      return lang === 'en' && suffix === 'ies' ? `${word.slice(0, -3)}y` : word.slice(0, -suffix.length)
    }
  }
  // Polish drops an e before the last consonant in the genitive plural:
  // zaliczka, zaliczek; wycieczka, wycieczek.
  if (lang === 'pl' && word.endsWith('ek') && word.length >= 5)
    return `${word.slice(0, -2)}k`
  return word
}

/** Lowercase, no diacritics (ł and ß do not decompose), split on anything but letters and digits. */
export function tokens(text: string, lang: Lang) {
  return text
    .toLowerCase()
    .replace(/ł/g, 'l')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(word => word.length >= 2 && !STOPWORDS.has(word))
    .map(word => stem(word, lang))
}

const langOf = (url: string): Lang => url.startsWith('https://grupoweloty.pl/') ? 'pl' : url.startsWith('https://gruppenfluege.at/') ? 'de' : 'en'

/**
 * What a market may link to: its own domain, and for Austria the English blog
 * it reads. Anything else in a feed is dropped rather than shown as a source.
 */
function allowed(url: string, market: Market) {
  return url.startsWith(`https://${MARKETS[market].domain}/`)
    || (market === 'at' && url.startsWith(`${BLOG.en}/`))
}

const WEIGHT = { title: 5, headings: 3, excerpt: 2 }

/**
 * Σ over query words of the weight of every field the word is in, +2 when the
 * whole query stands in the title as written, +1 for guides and studies so
 * citable material wins a tie. null when fewer than half the words match.
 */
export function score(doc: Doc, query: string) {
  const lang = langOf(doc.url)
  const words = [...new Set(tokens(query, lang))]
  if (!words.length)
    return null
  const title = tokens(doc.title, lang)
  const fields = {
    title: new Set(title),
    headings: new Set(tokens(doc.headings.join(' '), lang)),
    excerpt: new Set(tokens(doc.excerpt, lang)),
  }
  let total = 0
  let matched = 0
  for (const word of words) {
    let hit = false
    for (const field of ['title', 'headings', 'excerpt'] as const) {
      if (fields[field].has(word)) {
        total += WEIGHT[field]
        hit = true
      }
    }
    if (hit)
      matched++
  }
  if (matched < Math.ceil(words.length / 2))
    return null
  if (words.length >= 2 && ` ${title.join(' ')} `.includes(` ${tokens(query, lang).join(' ')} `))
    total += 2
  if (doc.type !== 'article')
    total += 1
  return total
}

export function search(docs: Doc[], query: string, market: Market, limit: number) {
  const seen = new Set<string>()
  return docs
    .filter(doc => allowed(doc.url, market))
    .map(doc => ({ doc, score: score(doc, query) }))
    .filter((hit): hit is { doc: Doc, score: number } => hit.score !== null)
    .sort((a, b) => b.score - a.score
      || (b.doc.updated ?? b.doc.published ?? '').localeCompare(a.doc.updated ?? a.doc.published ?? '')
      || a.doc.title.localeCompare(b.doc.title))
    .map(hit => hit.doc)
    .filter(doc => !seen.has(doc.url) && Boolean(seen.add(doc.url)))
    .slice(0, limit)
}

function readQuery(args: Record<string, unknown>) {
  const value = typeof args.query === 'string' ? args.query.trim() : ''
  if (value.length < QUERY_MIN || value.length > QUERY_MAX) {
    throw new ToolError(`query must be ${QUERY_MIN} to ${QUERY_MAX} characters of plain words, `
      + `for example "name changes after ticketing"${value ? `; got ${value.length}` : ''}.`)
  }
  return value
}

function readLimit(args: Record<string, unknown>) {
  const value = args.limit
  if (value === undefined || value === null || value === '')
    return DEFAULT_LIMIT
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT)
    throw new ToolError(`limit must be a whole number from 1 to ${MAX_LIMIT}, not "${String(value)}".`)
  return parsed
}

export const searchGuides: Tool = {
  name: 'egf_search_guides',
  title: 'Search easygroupflights guides and studies',
  description:
    'Searches the operator\'s published guides, data studies and blog articles for one market and returns the best '
    + 'matches with their public URLs, publication dates and short excerpts, for answers about group fares, deposits, '
    + 'passenger names, timing and airline group rules. Read-only; sends nothing.',
  inputSchema: {
    type: 'object',
    required: ['query'],
    properties: {
      query: { type: 'string', minLength: QUERY_MIN, maxLength: QUERY_MAX, description: 'What to look for, in the market\'s language or English, e.g. "name changes after ticketing".' },
      market: { type: 'string', enum: ['en', 'pl', 'at'], description: 'Whose pages to search: en easygroupflights.com, pl grupoweloty.pl, at gruppenfluege.at (with the English blog). Defaults to en.' },
      limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `Most results to return, 1 to ${MAX_LIMIT}. Defaults to ${DEFAULT_LIMIT}.` },
    },
  },
  outputSchema: {
    type: 'object',
    required: ['market', 'query', 'results'],
    properties: {
      market: { type: 'string', enum: ['en', 'pl', 'at'] },
      query: { type: 'string' },
      results: {
        type: 'array',
        description: 'Best match first. Empty when nothing matched.',
        items: {
          type: 'object',
          required: ['title', 'url', 'type', 'excerpt'],
          properties: {
            title: { type: 'string' },
            url: { type: 'string', description: 'Public https URL of the page, on the market\'s own site or its blog.' },
            type: { type: 'string', enum: ['guide', 'study', 'article'] },
            published: { type: 'string', description: 'YYYY-MM-DD. Absent for guides.' },
            updated: { type: 'string', description: 'YYYY-MM-DD.' },
            excerpt: { type: 'string', description: 'At most 300 characters.' },
            cite_as: { type: 'string', description: 'Citation line. Studies only.' },
          },
        },
      },
    },
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },

  async run(args: Record<string, unknown>, env: Env) {
    const query = readQuery(args)
    const limit = readLimit(args)
    const market = resolveMarket(args.market)
    const hits = search(await loadLibrary(env, market), query, market, limit)

    const results = hits.map(doc => ({
      title: doc.title,
      url: doc.url,
      type: doc.type,
      ...(doc.published ? { published: doc.published } : {}),
      ...(doc.updated ? { updated: doc.updated } : {}),
      excerpt: doc.excerpt,
      ...(doc.type === 'study' && doc.published ? { cite_as: `${doc.title}, ${BRAND[market]}, ${doc.published}, ${doc.url}` } : {}),
    }))

    const site = `https://${MARKETS[market].domain}`
    const text = results.length
      ? results.map((r, i) => [
          `${i + 1}. ${r.title}`,
          `   ${r.url}`,
          `   ${[r.type, r.published && `published ${r.published}`, r.updated && `updated ${r.updated}`].filter(Boolean).join(' · ')}`,
          ...(r.excerpt ? [`   ${r.excerpt}`] : []),
          ...(r.cite_as ? [`   Cite as: ${r.cite_as}`] : []),
        ].join('\n')).join('\n\n')
      : `Nothing in the published guides, studies or articles for ${MARKETS[market].domain} matched "${query}". The site itself: ${site}`

    return { text, structured: { market, query, results } }
  },
}
